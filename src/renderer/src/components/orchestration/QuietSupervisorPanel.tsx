// 0px Three-Question Silent Supervisor Strip aligned with Scheme A security approvals (SRC-35).
import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  FolderArchive,
  ShieldAlert
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { appStoreActions } from '@/store/actions'
import { NativeChatDecisionActionForm } from '../native-chat/bot-items/decision-card/NativeChatDecisionActionForm'
import {
  buildSecurityApprovalDecisions,
  securityApprovalCardSummary,
  submitSecurityApprovalDecision,
  subscribeSecurityApprovalsChanged,
  useSecurityApprovalKindLabels,
  type SecurityApprovalCardItem,
  type SecurityApprovalKindLabels
} from '../native-chat/bot-items/decision-card/security-approval-client'
import {
  EMPTY_SUPERVISOR_SNAPSHOT,
  fetchQuietSupervisorSnapshot,
  hasSupervisorAttentionItems,
  jumpToApprovalOriginSession,
  type QuietSupervisorSnapshotView
} from './quiet-supervisor-client'

const POLL_INTERVAL_MS = 15_000

function isQuietSupervisorEnabled(): boolean {
  if (typeof window !== 'undefined') {
    const disabled = window.localStorage?.getItem('ORCA_QUIET_SUPERVISOR_UI') === 'false'
    if (disabled) {
      return false
    }
  }
  return true
}

function ChatlessApprovalInlineRow({
  approval,
  kindLabels,
  onDecided
}: {
  approval: SecurityApprovalCardItem
  kindLabels: SecurityApprovalKindLabels
  onDecided: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const summary = securityApprovalCardSummary(approval, kindLabels)
  const approveLabel = t('components.native-chat.decisionCard.securityApprove', 'Approve')
  const rejectLabel = t('components.native-chat.decisionCard.securityReject', 'Reject')
  const scriptCode =
    typeof approval.decisionCard.checkScriptContent === 'string'
      ? approval.decisionCard.checkScriptContent
      : null
  const decisions = buildSecurityApprovalDecisions({
    question: t(
      'components.native-chat.decisionCard.securityApprovalQuestion',
      'Approve this security-gated action?'
    ),
    approveLabel,
    approveDetail: t(
      'components.native-chat.decisionCard.securityApproveDetail',
      'Verify payload digest and activate this security approval.'
    ),
    rejectLabel,
    rejectDetail: t(
      'components.native-chat.decisionCard.securityRejectDetail',
      'Deny this request without applying changes.'
    )
  })

  return (
    <div
      data-supervisor-chatless-approval={approval.approvalId}
      className="rounded-lg border border-agent-question/35 bg-card/85 px-2.5 py-2"
    >
      <div className="flex items-center gap-2">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
        <span className="shrink-0 rounded bg-agent-question/12 px-1.5 py-0.5 text-2xs font-medium text-agent-question-text">
          {t('orchestration.supervisor.systemProposalBadge', 'System proposal')}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {summary}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded
            ? t('orchestration.supervisor.hideReview', 'Hide')
            : t('orchestration.supervisor.reviewInline', 'Review')}
        </Button>
      </div>
      {expanded ? (
        <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
          {scriptCode ? (
            <pre className="scrollbar-sleek max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-2xs text-foreground">
              {scriptCode}
            </pre>
          ) : null}
          <NativeChatDecisionActionForm
            bot={null}
            itemUid={approval.approvalId}
            questionId={approval.approvalId}
            decisions={decisions}
            draftKey={`supervisor-approval:${approval.approvalId}`}
            keyboardShortcutActive={false}
            securityApproveLabel={approveLabel}
            onSubmitSecurityApproval={async ({ decision, note }) => {
              await submitSecurityApprovalDecision({
                approvalId: approval.approvalId,
                decision,
                payloadDigest: approval.payloadDigest,
                note
              })
              onDecided()
            }}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * QuietSupervisorPanel: 0px height when healthy (`null`).
 * Renders Q1 Needs-You (Scheme A chat jump + chatless inline approval),
 * Q2 Active Leases & Memory Watermarks, and Q3 Coalesced Briefings + `/library` jump.
 */
export function QuietSupervisorPanel(): React.JSX.Element | null {
  const t = useTranslate()
  const kindLabels = useSecurityApprovalKindLabels()
  const [snapshot, setSnapshot] = useState<QuietSupervisorSnapshotView>(EMPTY_SUPERVISOR_SNAPSHOT)
  const [detailsOpen, setDetailsOpen] = useState(false)

  const refresh = useCallback(async () => {
    const next = await fetchQuietSupervisorSnapshot()
    setSnapshot(next)
  }, [])

  useEffect(() => {
    if (!isQuietSupervisorEnabled()) {
      return
    }
    let active = true
    const run = (): void => {
      void fetchQuietSupervisorSnapshot().then((next) => {
        if (active) {
          setSnapshot(next)
        }
      })
    }
    const stopSub = subscribeSecurityApprovalsChanged(run)
    const stopInterval = installWindowVisibilityInterval({
      run,
      intervalMs: POLL_INTERVAL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      active = false
      stopSub()
      stopInterval()
    }
  }, [])

  if (!isQuietSupervisorEnabled() || !hasSupervisorAttentionItems(snapshot)) {
    return null
  }

  const pendingCount = snapshot.pendingApprovals.length
  const activeLeaseCount = snapshot.activeLeases.length
  const briefingCount = snapshot.coalescedBriefings.length

  return (
    <section
      data-quiet-supervisor-panel=""
      aria-label={t('orchestration.supervisor.ariaLabel', 'Quiet supervisor status')}
      className="shrink-0 border-b border-border/70 bg-muted/25 px-3 py-1.5"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {pendingCount > 0 ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-agent-question-text">
            <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
            {t('orchestration.supervisor.needsYouCount', 'Needs you: {{count}}', {
              count: pendingCount
            })}
          </span>
        ) : null}
        {activeLeaseCount > 0 ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Activity className="size-3.5 shrink-0" aria-hidden />
            {t('orchestration.supervisor.activeLoadCount', 'Active leases: {{count}}', {
              count: activeLeaseCount
            })}
          </span>
        ) : null}
        <span className="text-muted-foreground">
          {t('orchestration.supervisor.sharedWatermark', 'Shared memory: {{lines}}/{{max}} lines', {
            lines: snapshot.memoryWatermarks.sharedIndexLines,
            max: snapshot.memoryWatermarks.maxSharedIndexLines
          })}
        </span>
        {briefingCount > 0 ? (
          <span className="text-muted-foreground">
            {t('orchestration.supervisor.briefingsCount', 'Briefings: {{count}}', {
              count: briefingCount
            })}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => appStoreActions.openArtifactsPage()}
          >
            <FolderArchive className="mr-1 size-3" aria-hidden />
            {t('orchestration.supervisor.openLibrary', 'Deliverables ({{count}})', {
              count: snapshot.casDeliverableCount
            })}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((prev) => !prev)}
          >
            {detailsOpen ? (
              <ChevronUp className="size-3.5" aria-hidden />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden />
            )}
            <span className="ml-1">
              {detailsOpen
                ? t('orchestration.supervisor.collapse', 'Hide details')
                : t('orchestration.supervisor.expand', 'Details')}
            </span>
          </Button>
        </div>
      </div>

      {/* Q1: Pending Needs-You Security Approvals (always top priority when present) */}
      {pendingCount > 0 ? (
        <div data-supervisor-q1="" className="mt-1.5 flex flex-col gap-1.5">
          {snapshot.pendingApprovals.map((approval) => {
            if (approval.originSessionId) {
              const summary = securityApprovalCardSummary(approval, kindLabels)
              return (
                <button
                  key={approval.approvalId}
                  type="button"
                  data-supervisor-chat-jump={approval.approvalId}
                  onClick={() => {
                    jumpToApprovalOriginSession(approval)
                  }}
                  className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-agent-question/30 bg-card/85 px-2.5 py-1.5 text-left text-xs transition-colors hover:border-agent-question/50 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {summary}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium text-agent-question-text">
                    {t('orchestration.supervisor.jumpToChat', 'Jump to chat')}
                    <ArrowRight className="size-3" aria-hidden />
                  </span>
                </button>
              )
            }
            return (
              <ChatlessApprovalInlineRow
                key={approval.approvalId}
                approval={approval}
                kindLabels={kindLabels}
                onDecided={() => void refresh()}
              />
            )
          })}
        </div>
      ) : null}

      {/* Q2 & Q3 expandable details */}
      {detailsOpen ? (
        <div
          data-supervisor-details=""
          className="mt-2 grid gap-2 border-t border-border/60 pt-2 text-xs md:grid-cols-2"
        >
          <div className="space-y-1">
            <p className="text-2xs font-medium text-muted-foreground">
              {t('orchestration.supervisor.q2Title', 'Active load & memory watermarks')}
            </p>
            {snapshot.activeLeases.map((lease) => (
              <div
                key={lease.askId}
                className="flex items-center justify-between gap-2 rounded border border-border/60 bg-card/60 px-2 py-1"
              >
                <span className="truncate font-medium text-foreground">{lease.targetBot}</span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {lease.surfaceLockKey ?? lease.primarySurfaceKind} · {lease.state}
                </span>
              </div>
            ))}
            {snapshot.memoryWatermarks.scopes.map((wm) => (
              <div
                key={wm.scope}
                className="flex items-center justify-between gap-2 rounded border border-border/60 bg-card/60 px-2 py-1"
              >
                <span className="truncate text-foreground">{wm.scope}</span>
                <span className="shrink-0 tabular-nums text-2xs text-muted-foreground">
                  {t(
                    'orchestration.supervisor.scopeWatermarkValue',
                    'SCOPE {{lines}}/{{maxLines}} · Wiki {{pages}}/{{maxPages}}',
                    {
                      lines: wm.indexLines,
                      maxLines: wm.maxIndexLines,
                      pages: wm.wikiPages,
                      maxPages: wm.maxWikiPages
                    }
                  )}
                </span>
              </div>
            ))}
          </div>

          <div className="space-y-1">
            <p className="text-2xs font-medium text-muted-foreground">
              {t('orchestration.supervisor.q3Title', 'Coalesced briefings')}
            </p>
            {snapshot.coalescedBriefings.length === 0 ? (
              <p className="text-2xs text-muted-foreground">
                {t('orchestration.supervisor.noBriefings', 'No coalesced briefings.')}
              </p>
            ) : (
              snapshot.coalescedBriefings.map((briefing) => (
                <div
                  key={briefing.intentId}
                  className="rounded border border-border/60 bg-card/60 px-2 py-1"
                >
                  <p className="line-clamp-2 text-xs text-foreground">{briefing.renderedBody}</p>
                  <p className="mt-0.5 text-2xs text-muted-foreground">
                    {briefing.targetChannelAnchor} · {briefing.severity}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </section>
  )
}
