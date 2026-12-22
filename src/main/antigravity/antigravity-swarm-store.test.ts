import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openContainedFileInBrain } from './antigravity-swarm-contained-io'
import { locateSwarmInBrainDirs } from './antigravity-swarm-locator'
import { isValidSwarmConversationId } from './antigravity-swarm-paths'
import { AntigravitySwarmStore } from './antigravity-swarm-store'
import { AntigravitySwarmWatcher } from './antigravity-swarm-watcher'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('AntigravitySwarmStore, locator, containment, and watcher', () => {
  it('validates flat UUID and nested v1/ conversation IDs while rejecting traversal', () => {
    expect(isValidSwarmConversationId('11111111-2222-4333-8444-555555555555')).toBe(true)
    expect(isValidSwarmConversationId('v1/local/agent@host/leaf-123')).toBe(true)
    expect(isValidSwarmConversationId('../escape')).toBe(false)
    expect(isValidSwarmConversationId('v1/local/../leaf')).toBe(false)
    expect(isValidSwarmConversationId('bad%2fconv')).toBe(false)
  })

  it('locates swarms by direct coord dir, nested v1/ leaf, and worker membership', async () => {
    const root = makeTempDir('orca-swarm-loc-')
    const brainDir = join(root, 'brain')
    const nestedRoot = 'v1/local/coord/abc12345'
    const workerId = '22222222-3333-4444-8555-666666666666'
    const swarmDir = join(brainDir, ...nestedRoot.split('/'), '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Nested Swarm',
        members: {
          coordinator: { conversation_id: nestedRoot, wake_mode: '' },
          workerA: { conversation_id: workerId, wake_mode: 'mentions' }
        }
      })
    )

    const byNested = await locateSwarmInBrainDirs([brainDir], nestedRoot)
    expect(byNested?.swarmRootConvId).toBe(nestedRoot)

    const byLeaf = await locateSwarmInBrainDirs([brainDir], 'abc12345')
    expect(byLeaf?.swarmRootConvId).toBe(nestedRoot)

    const byWorker = await locateSwarmInBrainDirs([brainDir], workerId)
    expect(byWorker?.swarmRootConvId).toBe(nestedRoot)
  })

  it('rejects files escaping brainDir via symlink or traversal', async () => {
    const root = makeTempDir('orca-swarm-sec-')
    const brainDir = join(root, 'brain')
    const outsideFile = join(root, 'secret.txt')
    mkdirSync(brainDir, { recursive: true })
    writeFileSync(outsideFile, 'secret')

    const directOutside = await openContainedFileInBrain(brainDir, outsideFile)
    expect(directOutside.ok).toBe(false)
    if (!directOutside.ok) {
      expect(directOutside.error).toBe('forbidden')
    }

    if (process.platform !== 'win32') {
      const linkPath = join(brainDir, 'escape.json')
      symlinkSync(outsideFile, linkPath)
      const viaLink = await openContainedFileInBrain(brainDir, linkPath)
      expect(viaLink.ok).toBe(false)
    }
  })

  it('reads snapshot, applies SUBAGENT_STATE_KILLED override, retains last-good view.json, and short-circuits ETag', async () => {
    const root = makeTempDir('orca-swarm-store-')
    const brainDir = join(root, 'brain')
    const coordId = 'aaaa1111-2222-4333-8444-555555555555'
    const workerWorkingId = 'bbbb1111-2222-4333-8444-555555555555'
    const workerKilledId = 'cccc1111-2222-4333-8444-555555555555'
    const swarmDir = join(brainDir, coordId, '.system_generated', 'swarm')
    const subagentsDir = join(brainDir, coordId, '.system_generated', 'subagents')
    const workingLogDir = join(brainDir, workerWorkingId, '.system_generated', 'logs')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subagentsDir, { recursive: true })
    mkdirSync(workingLogDir, { recursive: true })

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Build Feature',
        members: {
          coordinator: { conversation_id: coordId, model: 'gemini-pro', wake_mode: 'mentions' },
          coder: { conversation_id: workerWorkingId, model: 'gemini-flash', wake_mode: '' },
          retired: { conversation_id: workerKilledId, model: 'gemini-flash', wake_mode: 'mentions' }
        }
      })
    )
    writeFileSync(
      join(swarmDir, 'view.json'),
      JSON.stringify({
        goal: { title: 'Ship Thin Lego', line: 'In-chat strip' },
        workstreams: [
          { title: 'Engine', state: 'done' },
          { title: 'UI', state: 'active' }
        ]
      })
    )
    writeFileSync(
      join(subagentsDir, `${workerKilledId}.json`),
      JSON.stringify({ state: 'SUBAGENT_STATE_KILLED' })
    )
    writeFileSync(
      join(workingLogDir, 'transcript.jsonl'),
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file' }] })}\n`
    )

    const located = await locateSwarmInBrainDirs([brainDir], coordId)
    expect(located).not.toBeNull()

    const store = new AntigravitySwarmStore()
    const first = await store.readSwarm(located!)
    expect(first.ok && first.status === 'snapshot').toBe(true)
    if (!first.ok || first.status !== 'snapshot') {
      return
    }
    expect(first.snapshot.title).toBe('Build Feature')
    expect(first.snapshot.view?.workstreams).toHaveLength(2)
    expect(first.snapshot.members.find((m) => m.name === 'coder')?.status).toBe('working')
    expect(first.snapshot.members.find((m) => m.name === 'coordinator')?.status).toBe('waiting')
    expect(first.snapshot.members.find((m) => m.name === 'retired')?.status).toBe('killed')

    const unchanged = await store.readSwarm(located!, { etag: first.etag })
    expect(unchanged).toEqual({ ok: true, status: 'unchanged', etag: first.etag })

    // Corrupt view.json retains last-good sanitized view while flagging viewError.
    writeFileSync(join(swarmDir, 'view.json'), '{broken json')
    const afterCorrupt = await store.readSwarm(located!)
    expect(afterCorrupt.ok && afterCorrupt.status === 'snapshot').toBe(true)
    if (afterCorrupt.ok && afterCorrupt.status === 'snapshot') {
      expect(afterCorrupt.snapshot.viewError).toBe('invalid')
      expect(afterCorrupt.snapshot.view?.workstreams).toHaveLength(2)
    }
  })

  it('tears down ref-counted watcher channel immediately when subscribers drop to 0', async () => {
    const store = new AntigravitySwarmStore()
    const watcher = new AntigravitySwarmWatcher(store)
    const events: string[] = []
    const unsub = watcher.subscribe('session:s-empty', async () => ({ ok: true, located: null }), {
      emit: (ev) => events.push(ev.type)
    })
    expect(watcher.getActiveChannelCount()).toBe(1)
    unsub()
    expect(watcher.getActiveChannelCount()).toBe(0)
  })
})
