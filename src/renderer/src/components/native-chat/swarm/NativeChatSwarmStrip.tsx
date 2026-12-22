// Compact in-chat Swarm progress strip + inline expandable Working/Sleeping member panel.
// Mounted strictly for Antigravity chats and returns null (0px) when no Swarm exists.

import { useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, Users } from 'lucide-react'
import { computeSwarmProgress } from '../../../../../shared/antigravity-swarm/antigravity-swarm-parsers'
import type {
  SwarmAttentionItem,
  SwarmAttentionKind,
  SwarmMember,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'
import { openNativeChatSubagent } from '../subagents/native-chat-open-subagent'
import { groupSwarmMembers, useAntigravitySwarmStrip } from './use-antigravity-swarm-strip'

function localizedRoleLabel(role: string, t: Translate): string {
  switch (role) {
    case 'coordinator':
      return t('components.native-chat.swarm.role.coordinator', 'Coordinator')
    case 'monitor':
      return t('components.native-chat.swarm.role.monitor', 'Monitor')
    case 'narrator':
      return t('components.native-chat.swarm.role.narrator', 'Narrator')
    default:
      return t('components.native-chat.swarm.role.worker', 'Member')
  }
}

function localizedWakeReason(wakeMode: string, t: Translate): string {
  switch (wakeMode.toLowerCase()) {
    case 'mentions':
      return t('components.native-chat.swarm.wake.mentions', 'Waiting for @mention')
    case 'all':
    case 'any':
    case 'anything':
      return t('components.native-chat.swarm.wake.board', 'Waiting for board message')
    default:
      return t('components.native-chat.swarm.wake.sleeping', 'Sleeping')
  }
}

function localizedAttentionLabel(kind: SwarmAttentionKind, t: Translate): string {
  switch (kind) {
    case 'quota':
      return t('components.native-chat.swarm.attention.quota', 'Quota')
    case 'approval':
      return t('components.native-chat.swarm.attention.approval', 'Approval')
    case 'stuck':
      return t('components.native-chat.swarm.attention.stuck', 'Stuck')
    case 'error':
      return t('components.native-chat.swarm.attention.error', 'Error')
  }
}

function SwarmMemberRow({
  member,
  variant,
  attention,
  onSelect,
  t
}: {
  member: SwarmMember
  variant: 'working' | 'sleeping' | 'inactive'
  attention: SwarmAttentionItem | undefined
  onSelect: (conversationId: string) => void
  t: Translate
}): React.JSX.Element {
  const clickable = member.conversationId.length > 0
  const roleLabel = localizedRoleLabel(member.role, t)
  const wakeReason = variant === 'sleeping' ? localizedWakeReason(member.wakeMode, t) : null
  const inactiveStatus =
    variant === 'inactive'
      ? member.status === 'killed'
        ? t('components.native-chat.swarm.status.killed', 'Killed')
        : t('components.native-chat.swarm.status.stopped', 'Stopped')
      : null

  const dotClass =
    variant === 'working'
      ? 'size-2 shrink-0 rounded-full bg-status-success animate-pulse motion-reduce:animate-none'
      : variant === 'sleeping'
        ? 'size-2 shrink-0 rounded-full bg-muted-foreground/50'
        : 'size-1.5 shrink-0 rounded-full bg-muted-foreground/30'

  const content = (
    <>
      <span className={dotClass} aria-hidden />
      <span className="min-w-0 truncate font-medium text-foreground">{member.name}</span>
      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
        {roleLabel}
      </span>
      {member.model ? (
        <span className="max-w-36 truncate font-mono text-3xs text-muted-foreground">
          {member.model}
        </span>
      ) : null}
      {wakeReason ? (
        <span className="ml-auto truncate text-2xs text-muted-foreground">{wakeReason}</span>
      ) : null}
      {inactiveStatus ? (
        <span className="ml-auto shrink-0 text-2xs text-muted-foreground">{inactiveStatus}</span>
      ) : null}
      {attention ? (
        <span
          className={
            attention.kind === 'error' || attention.kind === 'quota'
              ? 'ml-auto shrink-0 rounded border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-3xs text-destructive'
              : 'ml-auto shrink-0 rounded border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-3xs text-status-warning-text'
          }
          title={attention.detail || localizedAttentionLabel(attention.kind, t)}
        >
          {localizedAttentionLabel(attention.kind, t)}
        </span>
      ) : null}
    </>
  )

  if (!clickable) {
    return (
      <div
        data-swarm-member={member.name}
        className="flex items-center gap-1.5 rounded px-2 py-1 text-xs"
      >
        {content}
      </div>
    )
  }
  return (
    <button
      type="button"
      data-swarm-member={member.name}
      onClick={() => onSelect(member.conversationId)}
      title={t('components.native-chat.swarm.inspectMember', 'Inspect {{name}}', {
        name: member.name
      })}
      className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {content}
    </button>
  )
}

/** Presentational Swarm progress strip + inline expandable Working/Sleeping member panel. */
export function NativeChatSwarmStripView({
  snapshot,
  paneKey
}: {
  snapshot: SwarmSnapshot
  paneKey: string
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const [showInactive, setShowInactive] = useState(false)

  const { working, sleeping, inactive } = groupSwarmMembers(snapshot.members)
  const progress = computeSwarmProgress(snapshot)
  const attentionByMember = new Map<string, SwarmAttentionItem>()
  for (const item of snapshot.systemAttention) {
    if (!attentionByMember.has(item.member)) {
      attentionByMember.set(item.member, item)
    }
  }
  const hasSevereAttention = snapshot.systemAttention.some(
    (item) => item.kind === 'error' || item.kind === 'quota'
  )

  const title =
    snapshot.title ||
    snapshot.view?.goal?.title ||
    snapshot.plan?.goal?.title ||
    t('components.native-chat.swarm.untitled', 'Swarm')
  const goalLine = snapshot.view?.goal?.line || snapshot.plan?.goal?.line || snapshot.view?.headline

  const handleSelectMember = (conversationId: string): void => {
    openNativeChatSubagent(paneKey, conversationId)
  }

  return (
    <NativeChatComposerTabStrip layout="stack" data-native-chat-swarm-strip="">
      <button
        type="button"
        aria-expanded={expanded}
        data-swarm-strip-toggle=""
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Users className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
        {!snapshot.sourceAnchor.isLocal ? (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
            {t('components.native-chat.swarm.remoteBadge', 'Remote board')}
          </span>
        ) : null}
        {progress ? (
          <span
            className="flex shrink-0 items-center gap-1.5"
            aria-label={t('components.native-chat.swarm.progressLabel', '{{done}} of {{total}}', {
              done: progress.done,
              total: progress.total
            })}
          >
            <span className="h-1.5 w-14 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span
                className="block h-full rounded-full bg-status-success transition-all duration-200"
                style={{ width: `${progress.percent}%` }}
              />
            </span>
            <span className="tabular-nums text-2xs text-muted-foreground">
              {progress.done}/{progress.total}
            </span>
          </span>
        ) : null}
        <span
          data-swarm-working-count={working.length}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-status-success-border bg-status-success-background px-1.5 py-0.5 text-2xs text-status-success"
        >
          <span className="size-1.5 rounded-full bg-status-success" aria-hidden />
          {t('components.native-chat.swarm.counts.working', 'Working {{count}}', {
            count: working.length
          })}
        </span>
        <span
          data-swarm-sleeping-count={sleeping.length}
          className="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground"
        >
          <span className="size-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
          {t('components.native-chat.swarm.counts.sleeping', 'Sleeping {{count}}', {
            count: sleeping.length
          })}
        </span>
        {snapshot.systemAttention.length > 0 ? (
          <span
            data-swarm-attention-count={snapshot.systemAttention.length}
            title={t(
              'components.native-chat.swarm.attention.heading',
              'Needs attention ({{count}})',
              {
                count: snapshot.systemAttention.length
              }
            )}
            className={
              hasSevereAttention
                ? 'inline-flex shrink-0 items-center gap-0.5 text-destructive'
                : 'inline-flex shrink-0 items-center gap-0.5 text-status-warning-text'
            }
          >
            <AlertTriangle className="size-3.5" aria-hidden />
            <span className="tabular-nums text-2xs">{snapshot.systemAttention.length}</span>
          </span>
        ) : null}
        {expanded ? (
          <ChevronUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        )}
      </button>

      {expanded ? (
        <div
          data-swarm-member-panel=""
          className="scrollbar-sleek max-h-64 space-y-2 overflow-y-auto border-t border-border/60 px-2 py-2"
        >
          {goalLine && goalLine !== title ? (
            <p className="truncate px-2 text-2xs text-muted-foreground" title={goalLine}>
              {goalLine}
            </p>
          ) : null}

          {working.length > 0 ? (
            <section data-swarm-group="working" className="space-y-0.5">
              <div className="flex items-center gap-1.5 px-2 text-2xs font-medium text-muted-foreground">
                <span className="size-1.5 rounded-full bg-status-success" aria-hidden />
                <span>
                  {t('components.native-chat.swarm.groups.working', 'Working')} ({working.length})
                </span>
              </div>
              <div className="space-y-0.5">
                {working.map((member) => (
                  <SwarmMemberRow
                    key={member.name}
                    member={member}
                    variant="working"
                    attention={attentionByMember.get(member.name)}
                    onSelect={handleSelectMember}
                    t={t}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {sleeping.length > 0 ? (
            <section data-swarm-group="sleeping" className="space-y-0.5">
              <div className="flex items-center gap-1.5 px-2 text-2xs font-medium text-muted-foreground">
                <span className="size-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
                <span>
                  {t('components.native-chat.swarm.groups.sleeping', 'Sleeping / Waiting')} (
                  {sleeping.length})
                </span>
              </div>
              <div className="space-y-0.5">
                {sleeping.map((member) => (
                  <SwarmMemberRow
                    key={member.name}
                    member={member}
                    variant="sleeping"
                    attention={attentionByMember.get(member.name)}
                    onSelect={handleSelectMember}
                    t={t}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {working.length === 0 && sleeping.length === 0 && inactive.length === 0 ? (
            <p className="px-2 py-1 text-2xs text-muted-foreground">
              {t('components.native-chat.swarm.noActiveMembers', 'No active members yet.')}
            </p>
          ) : null}

          {inactive.length > 0 ? (
            <div data-swarm-group="inactive" className="border-t border-border/50 pt-1">
              <button
                type="button"
                aria-expanded={showInactive}
                onClick={() => setShowInactive((prev) => !prev)}
                className="flex w-full items-center gap-1 px-2 py-0.5 text-left text-2xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {showInactive ? (
                  <ChevronDown className="size-3 shrink-0" aria-hidden />
                ) : (
                  <ChevronRight className="size-3 shrink-0" aria-hidden />
                )}
                <span>
                  {t(
                    'components.native-chat.swarm.groups.inactiveFooter',
                    'Stopped / finished · {{count}}',
                    { count: inactive.length }
                  )}
                </span>
              </button>
              {showInactive ? (
                <div className="mt-0.5 space-y-0.5">
                  {inactive.map((member) => (
                    <SwarmMemberRow
                      key={member.name}
                      member={member}
                      variant="inactive"
                      attention={attentionByMember.get(member.name)}
                      onSelect={handleSelectMember}
                      t={t}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </NativeChatComposerTabStrip>
  )
}

/** Antigravity-only container: returns null (0px) whenever no active Swarm exists on disk. */
export function NativeChatAntigravitySwarmStrip(props: {
  sessionId: string
  runtimeTarget: RuntimeClientTarget
  paneKey: string
  swarmSubmittedSeq: number
  subagentCount: number
}): React.JSX.Element | null {
  const snapshot = useAntigravitySwarmStrip(props)
  if (!snapshot) {
    return null
  }
  return <NativeChatSwarmStripView snapshot={snapshot} paneKey={props.paneKey} />
}
