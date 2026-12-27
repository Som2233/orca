// Scheduled 02:00 & manual multi-domain Dreamer coordinator helper for BotTidyUpRunner (SRC-33).
import type { BotTidyUpSlots } from './bot-tidy-up-slots'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  isUnifiedDreamerEngineEnabled,
  runMultiDomainDreamer,
  type RunMultiDomainDreamerOptions,
  type RunMultiDomainDreamerResult
} from '../memory/multi-domain-dreamer'

export type UnifiedDreamerDomainKind = 'bot' | 'domain_scope' | 'shared'

const DOMAIN_DREAMER_WINDOW_HOUR = 2
const DOMAIN_DREAMER_MIN_INTERVAL_MS = 20 * 60 * 60 * 1000

export class DomainDreamerScheduler {
  private lastTickAt = 0

  constructor(private readonly slots: BotTidyUpSlots) {}

  runNow(
    options: Omit<RunMultiDomainDreamerOptions, 'slots'> = {}
  ): Promise<RunMultiDomainDreamerResult> {
    return runMultiDomainDreamer({ ...options, slots: this.slots })
  }

  maybeStartScheduled(
    now: number,
    deps: {
      domainDreamerEnabled?: boolean
      getOrchestrationDb?: () => OrchestrationDb
      power: { settled: () => boolean }
    }
  ): void {
    if (
      !deps.domainDreamerEnabled ||
      !deps.power.settled() ||
      !isUnifiedDreamerEngineEnabled() ||
      this.slots.holds('domain-dreamer')
    ) {
      return
    }
    if (
      new Date(now).getHours() !== DOMAIN_DREAMER_WINDOW_HOUR ||
      now - this.lastTickAt < DOMAIN_DREAMER_MIN_INTERVAL_MS
    ) {
      return
    }
    this.lastTickAt = now
    const db = deps.getOrchestrationDb ? deps.getOrchestrationDb() : null
    void this.runNow({ now: () => now, force: false, db }).catch((error: unknown) => {
      console.warn('[bots] multi-domain dreamer run failed', error)
    })
  }
}
