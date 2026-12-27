// In-place 4D BotCapabilityBundle audit & pending Owner approval section for BotCapabilitiesPanel (SRC-37).
import { useState } from 'react'
import { Check, ShieldAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import type {
  BotCapabilityBundle,
  BotCapabilityBundleRecord
} from '#shared/bot-capabilities/bot-capabilities-types'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  submitSecurityApprovalDecision,
  type SecurityApprovalCardItem
} from '../../native-chat/bot-items/decision-card/security-approval-client'
import { CollapsibleCapabilitySection } from './CapabilityCard'

function TagList({ items, emptyLabel }: { items: readonly string[]; emptyLabel: string }) {
  if (items.length === 0) {
    return <span className="text-2xs text-muted-foreground">{emptyLabel}</span>
  }
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((item) => (
        <span
          key={item}
          className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground"
        >
          {item}
        </span>
      ))}
    </div>
  )
}

function BundleDetailsGrid({ bundle }: { bundle: BotCapabilityBundle }): React.JSX.Element {
  const t = useTranslate()
  const noneLabel = t('botCapabilities.bundle4d.none', 'None')

  return (
    <div className="space-y-2.5 text-xs">
      {/* Dimension 1: Routing Card */}
      <div className="space-y-1 rounded-lg border border-border/70 bg-card/60 p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-foreground">
            {t('botCapabilities.bundle4d.routingCardTitle', '1. Routing Card')}
          </span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
            {bundle.routingCard.slaTier}
          </span>
        </div>
        {bundle.routingCard.summary ? (
          <p className="text-2xs text-muted-foreground">{bundle.routingCard.summary}</p>
        ) : null}
        <div className="space-y-1 pt-0.5">
          <p className="text-2xs text-muted-foreground">
            {t('botCapabilities.bundle4d.accepts', 'Accepts')}
          </p>
          <TagList items={bundle.routingCard.accepts} emptyLabel={noneLabel} />
          <p className="text-2xs text-muted-foreground">
            {t('botCapabilities.bundle4d.excludes', 'Excludes')}
          </p>
          <TagList items={bundle.routingCard.excludes} emptyLabel={noneLabel} />
        </div>
      </div>

      {/* Dimension 2: Toolkit & CLI Mode */}
      <div className="space-y-1 rounded-lg border border-border/70 bg-card/60 p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-foreground">
            {t('botCapabilities.bundle4d.toolkitTitle', '2. Toolkit & CLI Mode')}
          </span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground">
            {bundle.toolkit.cliMode}
          </span>
        </div>
      </div>

      {/* Dimension 3: Mounts & Exclusive Resource Locks */}
      <div className="space-y-1.5 rounded-lg border border-border/70 bg-card/60 p-2">
        <span className="block font-medium text-foreground">
          {t('botCapabilities.bundle4d.mountsAndLocksTitle', '3. Mounts & Exclusive Locks')}
        </span>
        <div className="space-y-1">
          <p className="text-2xs text-muted-foreground">
            {t('botCapabilities.bundle4d.readOnlyPaths', 'Read-only paths')}
          </p>
          <TagList items={bundle.mountsAndLocks.readOnlyPaths} emptyLabel={noneLabel} />
          <p className="text-2xs text-muted-foreground">
            {t('botCapabilities.bundle4d.writablePaths', 'Writable paths')}
          </p>
          <TagList items={bundle.mountsAndLocks.writablePaths} emptyLabel={noneLabel} />
          <p className="text-2xs text-muted-foreground">
            {t('botCapabilities.bundle4d.worktreeRepos', 'Worktree repos')}
          </p>
          <TagList items={bundle.mountsAndLocks.worktreeRepos} emptyLabel={noneLabel} />
          <p className="text-2xs text-muted-foreground">
            {t('botCapabilities.bundle4d.exclusiveResources', 'Exclusive resources')}
          </p>
          <TagList items={bundle.mountsAndLocks.exclusiveResources} emptyLabel={noneLabel} />
          {bundle.mountsAndLocks.orcaBrowserProfiles &&
          bundle.mountsAndLocks.orcaBrowserProfiles.length > 0 ? (
            <>
              <p className="text-2xs text-muted-foreground">
                {t('botCapabilities.bundle4d.browserProfiles', 'Orca browser profiles')}
              </p>
              <TagList items={bundle.mountsAndLocks.orcaBrowserProfiles} emptyLabel={noneLabel} />
            </>
          ) : null}
        </div>
      </div>

      {/* Dimension 4: Mandate & Composable Verification Probes */}
      <div className="space-y-1.5 rounded-lg border border-border/70 bg-card/60 p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-foreground">
            {t('botCapabilities.bundle4d.policyAndProbesTitle', '4. Mandate & Verification Probes')}
          </span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground">
            {bundle.policyAndProbes.maxMandateTier}
          </span>
        </div>
        <TagList items={bundle.policyAndProbes.verificationProbes} emptyLabel={noneLabel} />
      </div>
    </div>
  )
}

export function BotCapabilityBundle4DSection({
  record,
  pendingApproval,
  externalCliCount,
  open,
  onToggle,
  readOnly,
  offline,
  onApprovalDecided
}: {
  record: BotCapabilityBundleRecord | null
  pendingApproval: SecurityApprovalCardItem | null
  externalCliCount: number
  open: boolean
  onToggle: () => void
  readOnly: boolean
  offline: boolean
  onApprovalDecided: () => Promise<void>
}): React.JSX.Element | null {
  const t = useTranslate()
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null)

  if (!record && !pendingApproval) {
    return null
  }

  const displayBundle = record?.draftBundle ?? record?.activeBundle ?? null
  const isPending = record?.approvalStatus === 'pending_owner_approval' || pendingApproval !== null

  const handleDecision = async (decision: 'approve' | 'reject'): Promise<void> => {
    if (!pendingApproval || submitting) {
      return
    }
    setSubmitting(decision)
    try {
      await submitSecurityApprovalDecision({
        approvalId: pendingApproval.approvalId,
        decision,
        payloadDigest: pendingApproval.payloadDigest
      })
      toast.success(
        decision === 'approve'
          ? t('botCapabilities.bundle4d.approvedToast', 'Capability bundle approved and activated.')
          : t('botCapabilities.bundle4d.rejectedToast', 'Capability bundle proposal rejected.')
      )
      await onApprovalDecided()
      setSubmitting(null)
    } catch (error) {
      setSubmitting(null)
      toast.error(
        error instanceof Error
          ? error.message
          : t('botCapabilities.bundle4d.decisionFailed', 'Failed to decide capability proposal.')
      )
    }
  }

  return (
    <CollapsibleCapabilitySection
      title={t('botCapabilities.bundle4d.sectionTitle', '4D Capability Bundle')}
      count={displayBundle ? 4 : 0}
      open={open}
      onToggle={onToggle}
    >
      <div data-bot-capability-4d="" className="space-y-2 px-0.5">
        {isPending ? (
          <div
            data-bot-capability-pending-approval=""
            className="space-y-2 rounded-lg border border-agent-question/40 bg-agent-question/8 p-2.5 text-xs"
          >
            <div className="flex items-center gap-1.5 font-medium text-agent-question-text">
              <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
              <span>
                {t('botCapabilities.bundle4d.pendingApprovalTitle', 'Pending Owner Approval')}
              </span>
            </div>
            <p className="text-2xs text-muted-foreground">
              {t(
                'botCapabilities.bundle4d.pendingApprovalDescription',
                'Review the proposed 4D capability bundle below and approve or reject directly on desktop.'
              )}
            </p>
            {pendingApproval && !readOnly ? (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  disabled={offline || submitting !== null}
                  onClick={() => void handleDecision('approve')}
                >
                  <Check className="mr-1 size-3" aria-hidden />
                  {t('botCapabilities.bundle4d.approveProposal', 'Approve Proposal')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={offline || submitting !== null}
                  onClick={() => void handleDecision('reject')}
                >
                  <X className="mr-1 size-3" aria-hidden />
                  {t('botCapabilities.bundle4d.rejectProposal', 'Reject')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {externalCliCount > 0 ? (
          <p className="rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-2xs text-muted-foreground">
            {t(
              'botCapabilities.bundle4d.externalTaintNotice',
              '{{count}} authorized CLI tool(s) touch external content (sessions auto-stamped external trust).',
              { count: externalCliCount }
            )}
          </p>
        ) : null}

        {displayBundle ? <BundleDetailsGrid bundle={displayBundle} /> : null}
      </div>
    </CollapsibleCapabilitySection>
  )
}
