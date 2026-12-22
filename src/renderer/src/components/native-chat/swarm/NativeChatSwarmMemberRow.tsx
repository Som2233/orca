// Member row & inspectability/i18n label rendering for the Antigravity in-chat Swarm panel.

import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type {
  SwarmAttentionItem,
  SwarmAttentionKind,
  SwarmMember
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { Translate } from '@/i18n/use-translate'

/** Only non-coordinator workers with an inspectable subagent record distinct from root IDs may open the subagent sheet. */
export function isSwarmMemberInspectable(
  member: Pick<SwarmMember, 'role' | 'conversationId'>,
  rootIds: ReadonlySet<string>,
  subagentRoster: StructuredAgentSubagentRoster | undefined
): boolean {
  if (
    member.role === 'coordinator' ||
    !member.conversationId ||
    rootIds.has(member.conversationId)
  ) {
    return false
  }
  return subagentRoster?.has(member.conversationId) === true
}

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

function localizedAttentionTooltip(attention: SwarmAttentionItem, t: Translate): string {
  if (attention.detail) {
    return attention.detail
  }
  if (attention.reasonCode === 'model_error') {
    return t('components.native-chat.swarm.attention.modelError', 'Model error')
  }
  if (attention.reasonCode === 'step_failed') {
    return t('components.native-chat.swarm.attention.stepFailed', 'Step failed')
  }
  return localizedAttentionLabel(attention.kind, t)
}

export function NativeChatSwarmMemberRow({
  member,
  variant,
  inspectable,
  attention,
  onSelect,
  t
}: {
  member: SwarmMember
  variant: 'working' | 'sleeping' | 'inactive'
  inspectable: boolean
  attention: SwarmAttentionItem | undefined
  onSelect: (conversationId: string) => void
  t: Translate
}): React.JSX.Element {
  const roleLabel = localizedRoleLabel(member.role, t)
  const wakeReason = variant === 'sleeping' ? localizedWakeReason(member.wakeMode, t) : null
  const inactiveStatus =
    variant === 'inactive'
      ? member.status === 'killed'
        ? t('components.native-chat.swarm.status.killed', 'Killed')
        : t('components.native-chat.swarm.status.stopped', 'Stopped')
      : null
  const hasTrailing = Boolean(wakeReason || inactiveStatus || attention)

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
      {hasTrailing ? (
        <span className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5">
          {wakeReason ? (
            <span className="truncate text-2xs text-muted-foreground">{wakeReason}</span>
          ) : null}
          {inactiveStatus ? (
            <span className="shrink-0 text-2xs text-muted-foreground">{inactiveStatus}</span>
          ) : null}
          {attention ? (
            <span
              className={
                attention.kind === 'error' || attention.kind === 'quota'
                  ? 'shrink-0 rounded border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-3xs text-destructive'
                  : 'shrink-0 rounded border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-3xs text-status-warning-text'
              }
              title={localizedAttentionTooltip(attention, t)}
            >
              {localizedAttentionLabel(attention.kind, t)}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  )

  if (!inspectable) {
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
