// Ref-counted async watcher (fs.watch + adaptive 1s active / 3s idle poll) pushing Swarm updates.
// Tears down fs.watch and timers immediately at 0 subscribers or on terminal errors.

import { watch, type FSWatcher } from 'node:fs'
import type {
  AntigravitySwarmReadError,
  AntigravitySwarmStreamEvent,
  SwarmSnapshot
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import type { LocatedSwarm } from './antigravity-swarm-locator'
import {
  antigravitySwarmStore,
  SWARM_DEFAULT_REPLY_BUDGET_BYTES,
  type AntigravitySwarmStore
} from './antigravity-swarm-store'

const ACTIVE_POLL_MS = 1_000
const IDLE_POLL_MS = 3_000
const IDLE_THRESHOLD_MS = 10_000
const WATCH_DEBOUNCE_MS = 120

export type SwarmWatcherTargetResolver = () => Promise<
  { ok: true; located: LocatedSwarm | null } | { ok: false; reason: AntigravitySwarmReadError }
>

export function isTerminalSwarmError(reason: AntigravitySwarmReadError): boolean {
  return reason === 'unsupported_location' || reason === 'session_not_found'
}

type WatcherSubscriber = {
  maxEventBytes: number
  lastEtag: string | null
  hasEmittedNone: boolean
  emit: (event: AntigravitySwarmStreamEvent) => void
  onOversize?: () => void
}

type WatchChannel = {
  key: string
  resolver: SwarmWatcherTargetResolver
  subscribers: Set<WatcherSubscriber>
  fsWatcher: FSWatcher | null
  watchedDir: string | null
  pollTimer: ReturnType<typeof setTimeout> | null
  debounceTimer: ReturnType<typeof setTimeout> | null
  lastActivityAt: number
  isWorking: boolean
  tickInFlight: boolean
  pendingTick: boolean
  terminalError: AntigravitySwarmReadError | null
  disposed: boolean
}

function closeChannelFsWatcher(channel: WatchChannel): void {
  if (!channel.fsWatcher) {
    return
  }
  try {
    channel.fsWatcher.close()
  } catch {
    // ignore close errors
  }
  channel.fsWatcher = null
  channel.watchedDir = null
}

function clearChannelTimers(channel: WatchChannel): void {
  if (channel.pollTimer) {
    clearTimeout(channel.pollTimer)
    channel.pollTimer = null
  }
  if (channel.debounceTimer) {
    clearTimeout(channel.debounceTimer)
    channel.debounceTimer = null
  }
}

function emitBounded(sub: WatcherSubscriber, event: AntigravitySwarmStreamEvent): void {
  if (Buffer.byteLength(JSON.stringify(event), 'utf8') > sub.maxEventBytes) {
    sub.onOversize?.()
    return
  }
  try {
    sub.emit(event)
  } catch {
    // ignore downstream stream close errors
  }
}

export class AntigravitySwarmWatcher {
  private readonly channels = new Map<string, WatchChannel>()
  private readonly store: AntigravitySwarmStore

  constructor(store: AntigravitySwarmStore = antigravitySwarmStore) {
    this.store = store
  }

  getActiveChannelCount(): number {
    return this.channels.size
  }

  hasActivePollTimer(key: string): boolean {
    const channel = this.channels.get(key)
    return Boolean(channel?.pollTimer || channel?.debounceTimer)
  }

  subscribe(
    key: string,
    resolver: SwarmWatcherTargetResolver,
    options: {
      maxEventBytes?: number
      emit: (event: AntigravitySwarmStreamEvent) => void
      onOversize?: () => void
    }
  ): () => void {
    let channel = this.channels.get(key)
    if (!channel) {
      channel = {
        key,
        resolver,
        subscribers: new Set(),
        fsWatcher: null,
        watchedDir: null,
        pollTimer: null,
        debounceTimer: null,
        lastActivityAt: Date.now(),
        isWorking: true,
        tickInFlight: false,
        pendingTick: false,
        terminalError: null,
        disposed: false
      }
      this.channels.set(key, channel)
    }

    const sub: WatcherSubscriber = {
      maxEventBytes: options.maxEventBytes ?? SWARM_DEFAULT_REPLY_BUDGET_BYTES,
      lastEtag: null,
      hasEmittedNone: false,
      emit: options.emit,
      onOversize: options.onOversize
    }
    channel.subscribers.add(sub)
    if (channel.terminalError) {
      emitBounded(sub, { type: 'error', reason: channel.terminalError })
    } else {
      this.triggerTick(channel)
      this.scheduleNextPoll(channel)
    }

    let unsubscribed = false
    return () => {
      if (unsubscribed) {
        return
      }
      unsubscribed = true
      channel.subscribers.delete(sub)
      if (channel.subscribers.size === 0) {
        this.disposeChannel(channel)
      }
    }
  }

  private haltForTerminalError(channel: WatchChannel, reason: AntigravitySwarmReadError): void {
    channel.terminalError = reason
    channel.pendingTick = false
    clearChannelTimers(channel)
    closeChannelFsWatcher(channel)
    for (const sub of channel.subscribers) {
      emitBounded(sub, { type: 'error', reason })
    }
  }

  private disposeChannel(channel: WatchChannel): void {
    channel.disposed = true
    clearChannelTimers(channel)
    closeChannelFsWatcher(channel)
    this.channels.delete(channel.key)
  }

  private ensureFsWatch(channel: WatchChannel, swarmDir: string): void {
    if (channel.disposed || channel.terminalError || channel.watchedDir === swarmDir) {
      return
    }
    closeChannelFsWatcher(channel)
    try {
      channel.fsWatcher = watch(swarmDir, () => {
        if (channel.disposed || channel.terminalError) {
          return
        }
        channel.lastActivityAt = Date.now()
        if (channel.debounceTimer) {
          return
        }
        channel.debounceTimer = setTimeout(() => {
          channel.debounceTimer = null
          this.triggerTick(channel)
        }, WATCH_DEBOUNCE_MS)
        channel.debounceTimer.unref?.()
      })
      channel.fsWatcher.on('error', () => closeChannelFsWatcher(channel))
      channel.watchedDir = swarmDir
    } catch {
      closeChannelFsWatcher(channel)
    }
  }

  private scheduleNextPoll(channel: WatchChannel): void {
    if (channel.disposed || channel.terminalError || channel.pollTimer) {
      return
    }
    const idle = !channel.isWorking && Date.now() - channel.lastActivityAt > IDLE_THRESHOLD_MS
    const delay = idle ? IDLE_POLL_MS : ACTIVE_POLL_MS
    channel.pollTimer = setTimeout(() => {
      channel.pollTimer = null
      if (channel.disposed || channel.terminalError) {
        return
      }
      this.triggerTick(channel)
      this.scheduleNextPoll(channel)
    }, delay)
    channel.pollTimer.unref?.()
  }

  private triggerTick(channel: WatchChannel): void {
    if (channel.disposed || channel.terminalError) {
      return
    }
    if (channel.tickInFlight) {
      channel.pendingTick = true
      return
    }
    channel.tickInFlight = true
    void this.runTick(channel).finally(() => {
      channel.tickInFlight = false
      if (channel.pendingTick && !channel.disposed && !channel.terminalError) {
        channel.pendingTick = false
        this.triggerTick(channel)
      }
    })
  }

  private deliverSnapshot(channel: WatchChannel, snapshot: SwarmSnapshot): void {
    channel.isWorking = snapshot.members.some((m) => m.status === 'working')
    for (const sub of channel.subscribers) {
      if (sub.lastEtag === snapshot.etag) {
        continue
      }
      sub.lastEtag = snapshot.etag
      sub.hasEmittedNone = false
      channel.lastActivityAt = Date.now()
      emitBounded(sub, { type: 'snapshot', etag: snapshot.etag, snapshot })
    }
  }

  private deliverNone(channel: WatchChannel): void {
    channel.isWorking = false
    for (const sub of channel.subscribers) {
      if (sub.hasEmittedNone) {
        continue
      }
      sub.lastEtag = null
      sub.hasEmittedNone = true
      emitBounded(sub, { type: 'none' })
    }
  }

  private async runTick(channel: WatchChannel): Promise<void> {
    if (channel.disposed || channel.terminalError || channel.subscribers.size === 0) {
      return
    }
    const resolved = await channel.resolver()
    if (channel.disposed || channel.terminalError) {
      return
    }
    if (!resolved.ok) {
      if (isTerminalSwarmError(resolved.reason)) {
        this.haltForTerminalError(channel, resolved.reason)
      } else {
        closeChannelFsWatcher(channel)
        for (const sub of channel.subscribers) {
          emitBounded(sub, { type: 'error', reason: resolved.reason })
        }
      }
      return
    }
    if (!resolved.located) {
      closeChannelFsWatcher(channel)
      this.deliverNone(channel)
      return
    }
    this.ensureFsWatch(channel, resolved.located.swarmDir)
    const read = await this.store.readSwarm(resolved.located)
    if (channel.disposed || channel.terminalError) {
      return
    }
    if (!read.ok) {
      if (isTerminalSwarmError(read.error)) {
        this.haltForTerminalError(channel, read.error)
      } else {
        for (const sub of channel.subscribers) {
          emitBounded(sub, { type: 'error', reason: read.error })
        }
      }
      return
    }
    if (read.status === 'none') {
      this.deliverNone(channel)
      return
    }
    if (read.status === 'snapshot') {
      this.deliverSnapshot(channel, read.snapshot)
    }
  }
}

export const antigravitySwarmWatcher = new AntigravitySwarmWatcher()
