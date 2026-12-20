import { useEffect, useRef } from 'react'
import { botThreadOpenRevision } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { readBotsEnabled } from '@/lib/bot-catalog'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { openBotHomeTab } from '@/lib/bot-home-open'
import { isBotHostDown } from '@/lib/bot-host-views'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreFields } from '@/store/use-app-store-keys'
import { normalizePrimaryBotId, resolvePrimaryBot } from '../../../../shared/bots/bot-primary'
import { isManagedAuthBlocked } from '../../../../shared/orca-profiles/orca-managed-auth-gate'

const STARTUP_YIELD_MS = 100
const CATALOG_WAIT_TIMEOUT_MS = 5000
const READINESS_FIELDS = [
  'persistedUIReady',
  'workspaceSessionReady',
  'hydrationSucceeded'
] as const
const PREEMPTION_WATCH_KEYS = [
  'activeView',
  'activeModal',
  'activeWorktreeId',
  'activeWorkspaceKey',
  'primaryBotId',
  'floatingWorkspacePanelOpen',
  'orcaProfileAuthStatus'
] as const

type LandingSnapshot = {
  primaryBotId: string
  initialWorktreeId: string | null
  initialWorkspaceKey: string | null
  initialBotThreadRev: number
}

function isBlockingModalOpen(activeModal: string | null | undefined): boolean {
  return Boolean(activeModal && activeModal !== 'none')
}

function isOnboardingActive(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  return (
    document.body?.hasAttribute('data-onboarding-overlay-open') ||
    document.body?.hasAttribute('data-modal-overlay-open') ||
    document.querySelector('[data-onboarding-overlay], [data-onboarding-modal]') !== null
  )
}

function canAttemptPrimaryLanding(snapshot?: LandingSnapshot): string | null {
  if (!isMainWindow() || !readBotsEnabled()) {
    return null
  }
  const state = useAppStore.getState()
  const primaryBotId = normalizePrimaryBotId(state.primaryBotId)
  if (primaryBotId === null) {
    return null
  }
  if (
    state.activeView !== 'terminal' ||
    isBlockingModalOpen(state.activeModal) ||
    state.floatingWorkspacePanelOpen ||
    isManagedAuthBlocked(state.orcaProfileAuthStatus) ||
    isOnboardingActive()
  ) {
    return null
  }
  if (snapshot) {
    if (
      primaryBotId !== snapshot.primaryBotId ||
      state.activeWorktreeId !== snapshot.initialWorktreeId ||
      state.activeWorkspaceKey !== snapshot.initialWorkspaceKey ||
      botThreadOpenRevision() !== snapshot.initialBotThreadRev
    ) {
      return null
    }
  }
  return primaryBotId
}

function schedulePrimaryBotStartupLanding(
  snapshot: LandingSnapshot,
  onDecisionComplete: () => void
): () => void {
  let settled = false
  let yieldTimer: ReturnType<typeof setTimeout> | null = null
  let waitTimer: ReturnType<typeof setTimeout> | null = null
  let unsubscribeBots: (() => void) | null = null
  let unsubscribeStore: (() => void) | null = null

  const cleanup = (): void => {
    settled = true
    if (yieldTimer !== null) {
      clearTimeout(yieldTimer)
      yieldTimer = null
    }
    if (waitTimer !== null) {
      clearTimeout(waitTimer)
      waitTimer = null
    }
    unsubscribeBots?.()
    unsubscribeBots = null
    unsubscribeStore?.()
    unsubscribeStore = null
  }

  const completeDecision = (): void => {
    cleanup()
    onDecisionComplete()
  }

  const tryOpen = (): boolean => {
    if (settled) {
      return true
    }
    const primaryBotId = canAttemptPrimaryLanding(snapshot)
    if (!primaryBotId) {
      completeDecision()
      return true
    }
    const ownBots = readBots().filter((candidate) => sharedBotHostOf(candidate.hostId) === null)
    const bot = resolvePrimaryBot(ownBots, primaryBotId)
    if (!bot) {
      return false
    }
    completeDecision()
    if (!isBotHostDown(bot.hostId)) {
      void openBotHomeTab(bot)
    }
    return true
  }

  // Watch for user/view/modal preemption throughout both the 100ms yield window and catalog wait.
  unsubscribeStore = subscribeAppStoreKeys(PREEMPTION_WATCH_KEYS, () => {
    if (!settled && !canAttemptPrimaryLanding(snapshot)) {
      completeDecision()
    }
  })

  // Yield briefly so pending cold-start deep links or OS document opens can claim navigation first.
  yieldTimer = setTimeout(() => {
    yieldTimer = null
    if (tryOpen()) {
      return
    }
    unsubscribeBots = subscribeToBotChanges(() => {
      tryOpen()
    })
    waitTimer = setTimeout(completeDecision, CATALOG_WAIT_TIMEOUT_MS)
  }, STARTUP_YIELD_MS)

  return cleanup
}

/** Opens the configured primary bot's Home Chat once on cold start unless preempted by another surface or intent. */
export function usePrimaryBotStartupLanding(): void {
  const attemptedRef = useRef(false)
  const ready = useAppStoreFields(
    READINESS_FIELDS,
    (state) => state.persistedUIReady && state.workspaceSessionReady && state.hydrationSucceeded
  )

  useEffect(() => {
    if (!ready || attemptedRef.current) {
      return
    }
    const initialPrimaryBotId = canAttemptPrimaryLanding()
    if (!initialPrimaryBotId) {
      attemptedRef.current = true
      return
    }
    const initialState = useAppStore.getState()
    return schedulePrimaryBotStartupLanding(
      {
        primaryBotId: initialPrimaryBotId,
        initialWorktreeId: initialState.activeWorktreeId,
        initialWorkspaceKey: initialState.activeWorkspaceKey,
        initialBotThreadRev: botThreadOpenRevision()
      },
      () => {
        attemptedRef.current = true
      }
    )
  }, [ready])
}
