// Inbox row renderers for Harness security approvals, outbox confirms/interceptions, and silent background records (Module 2).
import { useState } from 'react'
import { ArrowRight, CheckCircle2, Lock, Send, ShieldAlert, Sparkles } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  securityApprovalCardSummary,
  useSecurityApprovalKindLabels,
  type SecurityApprovalCardItem
} from '@/components/native-chat/bot-items/decision-card/security-approval-client'
import { ActivityInboxRow } from './ActivityInboxRow'
import { ActivityInboxHarnessDetailPopover } from './ActivityInboxHarnessDetailPopover'
import type {
  HarnessInboxSnapshotView,
  InboxBackgroundRecordView,
  InboxOutboxItemView
} from './harness-inbox-client'

export type HarnessActivityInboxEntry =
  | {
      kind: 'security_approval'
      key: string
      at: number
      approval: SecurityApprovalCardItem
      todo: true
      read: boolean
      gone?: true
      openedOnly?: true
    }
  | {
      kind: 'outbox_intent'
      key: string
      at: number
      item: InboxOutboxItemView
      todo: true
      read: boolean
      gone?: true
      openedOnly?: true
    }
  | {
      kind: 'background_record'
      key: string
      at: number
      record: InboxBackgroundRecordView
      read: boolean
      todo?: true
      gone?: true
      openedOnly?: true
    }

export function buildHarnessInboxEntries(
  snapshot: HarnessInboxSnapshotView
): HarnessActivityInboxEntry[] {
  const out: HarnessActivityInboxEntry[] = []
  for (const approval of snapshot.approvals) {
    out.push({
      kind: 'security_approval',
      key: `security_approval:${approval.approvalId}`,
      at: approval.createdAt,
      approval,
      todo: true,
      read: false
    })
  }
  for (const item of snapshot.outboxItems) {
    out.push({
      kind: 'outbox_intent',
      key: `outbox_intent:${item.intentId}`,
      at: item.createdAt,
      item,
      todo: true,
      read: false
    })
  }
  for (const record of snapshot.backgroundRecords) {
    out.push({
      kind: 'background_record',
      key: `background_record:${record.recordId}`,
      at: record.createdAt,
      record,
      read: true
    })
  }
  return out
}

export function isSameHarnessInboxEntry(
  a: HarnessActivityInboxEntry,
  b: HarnessActivityInboxEntry
): boolean {
  if (a.kind === 'security_approval' && b.kind === 'security_approval') {
    return a.approval === b.approval
  }
  if (a.kind === 'outbox_intent' && b.kind === 'outbox_intent') {
    return a.item === b.item
  }
  if (a.kind === 'background_record' && b.kind === 'background_record') {
    return a.record === b.record
  }
  return false
}

export function renderHarnessInboxEntryRow(props: {
  entry: HarnessActivityInboxEntry
  isFirst?: boolean
  selected: boolean
  onOpened: () => void
}): React.JSX.Element {
  const { entry, isFirst, selected, onOpened } = props
  switch (entry.kind) {
    case 'security_approval':
      return (
        <SecurityApprovalInboxRow
          rowKey={entry.key}
          approval={entry.approval}
          isFirst={isFirst}
          selected={selected}
          onOpened={onOpened}
        />
      )
    case 'outbox_intent':
      return (
        <OutboxIntentInboxRow
          rowKey={entry.key}
          item={entry.item}
          isFirst={isFirst}
          selected={selected}
          onOpened={onOpened}
        />
      )
    case 'background_record':
      return (
        <BackgroundRecordInboxRow
          rowKey={entry.key}
          record={entry.record}
          isFirst={isFirst}
          selected={selected}
          onOpened={onOpened}
        />
      )
  }
}

export function SecurityApprovalInboxRow({
  rowKey,
  approval,
  isFirst,
  selected,
  onOpened
}: {
  rowKey: string
  approval: SecurityApprovalCardItem
  isFirst?: boolean
  selected: boolean
  onOpened: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const kindLabels = useSecurityApprovalKindLabels()
  const [popoverOpen, setPopoverOpen] = useState(false)
  const isChatOriginated = Boolean(approval.originSessionId)
  const summary = securityApprovalCardSummary(approval, kindLabels)
  const scopeTag = isChatOriginated
    ? t('activityInbox.harness.badge.dualCard', 'Inbox + Chat synced')
    : t('activityInbox.harness.badge.inboxOnly', 'Inbox only · Does not interrupt chat')

  return (
    <ActivityInboxHarnessDetailPopover
      payload={{ kind: 'security_approval', approval }}
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
      renderAnchor={() => (
        <div data-inbox-harness-row={approval.approvalId}>
          <ActivityInboxRow
            rowKey={rowKey}
            isFirst={isFirst}
            avatar={
              <span className="flex size-4 items-center justify-center rounded-full bg-agent-question/15 text-agent-question-text">
                {isChatOriginated ? (
                  <Lock className="size-2.5" aria-hidden />
                ) : (
                  <Sparkles className="size-2.5" aria-hidden />
                )}
              </span>
            }
            title={
              isChatOriginated
                ? t('activityInbox.harness.header.chatApproval', 'Confirmation needed')
                : t('activityInbox.harness.header.systemProposal', 'Background suggestion')
            }
            timestamp={approval.createdAt}
            line={summary}
            contextIcon={<Lock className="size-3 text-muted-foreground" aria-hidden />}
            context={`${scopeTag} · ${t('activityInbox.harness.badge.localOnly', 'Local device confirmation only')}`}
            contextEnd={
              isChatOriginated ? (
                <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium text-agent-question-text">
                  {t('activityInbox.harness.goToChatConfirm', 'View & confirm in chat')}
                  <ArrowRight className="size-2.5" aria-hidden />
                </span>
              ) : undefined
            }
            badge={t('activityInbox.toDo', 'To do')}
            selected={selected}
            onOpen={() => {
              onOpened()
              setPopoverOpen(true)
            }}
          />
        </div>
      )}
    />
  )
}

export function OutboxIntentInboxRow({
  rowKey,
  item,
  isFirst,
  selected,
  onOpened
}: {
  rowKey: string
  item: InboxOutboxItemView
  isFirst?: boolean
  selected: boolean
  onOpened: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [popoverOpen, setPopoverOpen] = useState(false)
  const isInterception = item.kind === 'security_interception'

  return (
    <ActivityInboxHarnessDetailPopover
      payload={{ kind: 'outbox_intent', item }}
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
      renderAnchor={() => (
        <div data-inbox-harness-row={item.intentId}>
          <ActivityInboxRow
            rowKey={rowKey}
            isFirst={isFirst}
            avatar={
              <span
                className={
                  isInterception
                    ? 'flex size-4 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400'
                    : 'flex size-4 items-center justify-center rounded-full bg-agent-question/15 text-agent-question-text'
                }
              >
                {isInterception ? (
                  <ShieldAlert className="size-2.5" aria-hidden />
                ) : (
                  <Send className="size-2.5" aria-hidden />
                )}
              </span>
            }
            title={
              isInterception
                ? t('activityInbox.harness.badge.securityInterception', 'Security interception')
                : t('activityInbox.harness.header.outboundConfirm', 'Outbound message confirmation')
            }
            timestamp={item.createdAt}
            line={`${item.targetChannelAnchor} · ${item.previewBody}`}
            contextIcon={<Lock className="size-3 text-muted-foreground" aria-hidden />}
            context={`${t('activityInbox.harness.badge.dualCard', 'Inbox + Chat synced')} · ${
              isInterception
                ? t('activityInbox.harness.badge.securityInterception', 'Security interception')
                : t('activityInbox.harness.badge.localOnly', 'Local device confirmation only')
            }`}
            contextEnd={
              <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium text-agent-question-text">
                {t('activityInbox.harness.goToChatConfirm', 'View & confirm in chat')}
                <ArrowRight className="size-2.5" aria-hidden />
              </span>
            }
            badge={
              isInterception
                ? t('activityInbox.harness.badge.securityInterception', 'Security interception')
                : t('activityInbox.toDo', 'To do')
            }
            selected={selected}
            onOpen={() => {
              onOpened()
              setPopoverOpen(true)
            }}
          />
        </div>
      )}
    />
  )
}

export function BackgroundRecordInboxRow({
  rowKey,
  record,
  isFirst,
  selected,
  onOpened
}: {
  rowKey: string
  record: InboxBackgroundRecordView
  isFirst?: boolean
  selected: boolean
  onOpened: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [popoverOpen, setPopoverOpen] = useState(false)

  return (
    <ActivityInboxHarnessDetailPopover
      payload={{ kind: 'background_record', record }}
      open={popoverOpen}
      onOpenChange={setPopoverOpen}
      renderAnchor={() => (
        <div data-inbox-background-record={record.recordId}>
          <ActivityInboxRow
            rowKey={rowKey}
            isFirst={isFirst}
            avatar={
              <span className="flex size-4 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="size-2.5" aria-hidden />
              </span>
            }
            title={t(
              'activityInbox.harness.header.backgroundRecord',
              'Background completion record'
            )}
            timestamp={record.createdAt}
            line={record.summary}
            contextIcon={<CheckCircle2 className="size-3 text-emerald-500" aria-hidden />}
            context={t('activityInbox.harness.badge.silentArchive', 'Silent archive · Inbox only')}
            selected={selected}
            onOpen={() => {
              onOpened()
              setPopoverOpen(true)
            }}
          />
        </div>
      )}
    />
  )
}
