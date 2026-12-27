// Isolated read-only live blind verifier session runner (SRC-15/B-01).
import { randomUUID } from 'node:crypto'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { OWNER_ACTS_FOR } from '../../../../../shared/bots/bot-acts-for'
import type { Bot } from '../../../../../shared/bot-types'
import type { ReadOnlySessionMode } from '../../../../bots/bot-look-around-policy'
import type { BotRunSend, BotTurnWatch } from '../../../../bots/bot-run-turn-watch'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import type {
  BlindEvidenceBundle,
  VerifierReadOnlyPlan,
  VerifierVerdict
} from './composable-verification-gate'
import {
  parseBlindVerifierVerdict,
  type LiveBlindVerifierRunner
} from './reply-verification-inputs'

const DEFAULT_VERIFIER_TIMEOUT_MS = 5 * 60 * 1000

const activeVerifierReadOnlySessions = new Map<string, ReadOnlySessionMode>()

export function registerActiveVerifierReadOnlySession(
  sessionId: string,
  mode: ReadOnlySessionMode
): void {
  activeVerifierReadOnlySessions.set(sessionId, mode)
}

export function unregisterActiveVerifierReadOnlySession(sessionId: string): void {
  activeVerifierReadOnlySessions.delete(sessionId)
}

export function getActiveVerifierReadOnlyMode(sessionId: string): ReadOnlySessionMode | null {
  return activeVerifierReadOnlySessions.get(sessionId) ?? null
}

/** Resolves the configured verifier bot without filtering any configured Orca Agent brand. */
export function findConfiguredVerifierBot(bots: readonly Bot[]): Bot | null {
  return (
    bots.find((candidate) => candidate.harnessRole === 'verifier') ??
    bots.find(
      (candidate) => candidate.id === 'verifier' || candidate.name.toLowerCase() === 'verifier'
    ) ??
    null
  )
}

/** Wraps the clean blind evidence bundle with strict PASS/REJECT output instructions. */
export function buildBlindVerifierTurnPrompt(
  bundle: BlindEvidenceBundle,
  readOnlyPlan: VerifierReadOnlyPlan
): string {
  return [
    'You are executing an isolated read-only blind verification turn.',
    `Read-only mode: ${readOnlyPlan.readOnlyMode}. Do not mutate files or run write actions.`,
    'Evaluate the objective evidence below strictly against the verbatim request and scope redlines.',
    'Respond with JSON: {"verdict":"PASS","reasons":[]} or {"verdict":"REJECT","reasons":["..."]}.',
    '',
    bundle.prompt
  ].join('\n')
}

export type LiveBlindVerifierRuntimeDeps = {
  bots: () => readonly Bot[]
  startConversation: (
    bot: Bot,
    input: {
      sessionId: string
      title: string
      text: string
      readOnlyPlan: VerifierReadOnlyPlan
    }
  ) => Promise<BotRunSend>
  watchTurns: () => Promise<BotTurnWatch>
  stopTurn: (sessionId: string) => Promise<unknown>
  releaseSession: (sessionId: string) => Promise<void>
  timeoutMs?: number
}

function withVerifierTimeout<T>(promise: Promise<T>, ms: number): Promise<T | 'timed_out'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<'timed_out'>((resolve) => {
    timer = setTimeout(() => resolve('timed_out'), ms)
  })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

/**
 * Runs an isolated read-only turn on the configured `verifier` bot's default Orca Agent
 * and parses its verdict via `parseBlindVerifierVerdict`. Fails closed on any setup/runtime error.
 */
export function createLiveBlindVerifierRunner(
  deps: LiveBlindVerifierRuntimeDeps
): LiveBlindVerifierRunner {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_VERIFIER_TIMEOUT_MS
  return async ({ bundle, readOnlyPlan }): Promise<VerifierVerdict> => {
    if (!readOnlyPlan.readOnlyEvidenceDirOnly) {
      return {
        verdict: 'REJECT',
        reasons: ['Verifier must execute under ReadOnlySessionMode.']
      }
    }
    if (!bundle.prompt.trim()) {
      return {
        verdict: 'REJECT',
        reasons: ['Blind evidence bundle is empty.']
      }
    }
    const verifierBot = findConfiguredVerifierBot(deps.bots())
    if (!verifierBot) {
      throw new OrchestrationError(
        'verifier_unavailable',
        'No configured verifier bot is available for M2+ blind verification.',
        { effectsApplied: false }
      )
    }

    const sessionId = randomUUID()
    const prompt = buildBlindVerifierTurnPrompt(bundle, readOnlyPlan)
    registerActiveVerifierReadOnlySession(sessionId, readOnlyPlan.readOnlyMode)
    let watch: BotTurnWatch | null = null
    let started = false
    try {
      watch = await deps.watchTurns()
      const send = await deps.startConversation(verifierBot, {
        sessionId,
        title: 'Blind verification',
        text: prompt,
        readOnlyPlan
      })
      started = true
      const ended = await withVerifierTimeout(watch.next(send), timeoutMs)
      if (ended === 'timed_out') {
        await deps.stopTurn(sessionId).catch(() => undefined)
        throw new OrchestrationError(
          'verifier_unavailable',
          'Blind verifier turn timed out before returning a verdict.',
          { effectsApplied: false }
        )
      }
      if ('unavailable' in ended) {
        throw new OrchestrationError(
          'verifier_unavailable',
          `Blind verifier turn result was unavailable (${ended.unavailable}).`,
          { effectsApplied: false }
        )
      }
      if (ended.outcome !== 'success') {
        throw new OrchestrationError(
          'verifier_unavailable',
          `Blind verifier turn failed (${ended.error ?? ended.outcome}).`,
          { effectsApplied: false }
        )
      }
      return parseBlindVerifierVerdict(ended.message)
    } catch (error) {
      if (
        started &&
        !(error instanceof OrchestrationError && error.code === 'verifier_unavailable')
      ) {
        await deps.stopTurn(sessionId).catch(() => undefined)
      }
      if (error instanceof OrchestrationError) {
        throw error
      }
      throw new OrchestrationError(
        'verifier_unavailable',
        `Blind verifier execution failed: ${errorMessage(error)}`,
        { effectsApplied: false }
      )
    } finally {
      watch?.dispose()
      await deps.releaseSession(sessionId).catch(() => undefined)
      unregisterActiveVerifierReadOnlySession(sessionId)
    }
  }
}

/** Wires the live OrcaRuntimeService into an isolated read-only blind verifier runner. */
export function createRuntimeLiveBlindVerifierRunner(
  runtime: OrcaRuntimeService,
  listBots: () => readonly Bot[] = () => runtime.bots.list()
): LiveBlindVerifierRunner {
  return createLiveBlindVerifierRunner({
    bots: listBots,
    startConversation: async (bot, { sessionId, title, text }) => {
      const { runtimeBotAutomationSessions } =
        await import('../../../../bots/bot-automation-sessions')
      return runtimeBotAutomationSessions(runtime, {
        refuseDuringShutdown: true
      }).startConversation(bot, {
        sessionId,
        title,
        text,
        run: { quoted: [[0, text.length]] },
        actsFor: { actsFor: [...OWNER_ACTS_FOR] }
      })
    },
    watchTurns: async () => {
      const [{ requireStructuredHost }, { watchBotTurnEnds }] = await Promise.all([
        import('../../../../bots/bot-chat-session'),
        import('../../../../bots/bot-run-turn-watch')
      ])
      return watchBotTurnEnds(await requireStructuredHost(runtime))
    },
    stopTurn: async (sessionId) => {
      const { botTurns } = await import('../../../../bots/bot-automation-sessions')
      await botTurns.stop(sessionId)
    },
    releaseSession: async (sessionId) => {
      const { runtimeBotAutomationSessions } =
        await import('../../../../bots/bot-automation-sessions')
      await runtimeBotAutomationSessions(runtime, {
        refuseDuringShutdown: true
      }).release(sessionId)
    }
  })
}
