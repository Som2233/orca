// Compact in-chat Swarm progress strip + inline expandable Working/Sleeping member panel.
// Mounted strictly for Antigravity chats and returns null (0px) when no Swarm exists.

import { useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, Users } from 'lucide-react'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import { computeSwarmProgress } from '../../../../../shared/antigravity-swarm/antigravity-swarm-parsers'
import type {
  SwarmAttentionItem,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'
import { openNativeChatSubagent } from '../subagents/native-chat-open-subagent'
import { isSwarmMemberInspectable, NativeChatSwarmMemberRow } from './NativeChatSwarmMemberRow'
import { groupSwarmMembers, useAntigravitySwarmStrip } from './use-antigravity-swarm-strip'

export { isSwarmMemberInspectable }

/** Presentational Swarm progress strip + inline expandable Working/Sleeping member panel. */
export function NativeChatSwarmStripView({
  snapshot,
  sessionId,
  paneKey,
  subagentRoster
}: {
  snapshot: SwarmSnapshot
  sessionId: string
  paneKey: string
  subagentRoster?: StructuredAgentSubagentRoster
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const [showInactive, setShowInactive] = useState(false)

  const { working, sleeping, inactive } = groupSwarmMembers(snapshot.members)
  const progress = computeSwarmProgress(snapshot)
  const rootIds = new Set<string>([sessionId, snapshot.id].filter(Boolean))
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
              { count: snapshot.systemAttention.length }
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
                  <NativeChatSwarmMemberRow
                    key={member.name}
                    member={member}
                    variant="working"
                    inspectable={isSwarmMemberInspectable(member, rootIds, subagentRoster)}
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
                  <NativeChatSwarmMemberRow
                    key={member.name}
                    member={member}
                    variant="sleeping"
                    inspectable={isSwarmMemberInspectable(member, rootIds, subagentRoster)}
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
                    <NativeChatSwarmMemberRow
                      key={member.name}
                      member={member}
                      variant="inactive"
                      inspectable={isSwarmMemberInspectable(member, rootIds, subagentRoster)}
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
  subagentRoster?: StructuredAgentSubagentRoster
  discoveryTimeoutMs?: number
}): React.JSX.Element | null {
  const snapshot = useAntigravitySwarmStrip({
    sessionId: props.sessionId,
    runtimeTarget: props.runtimeTarget,
    swarmSubmittedSeq: props.swarmSubmittedSeq,
    subagentCount: props.subagentRoster?.size ?? 0,
    discoveryTimeoutMs: props.discoveryTimeoutMs
  })
  if (!snapshot) {
    return null
  }
  return (
    <NativeChatSwarmStripView
      snapshot={snapshot}
      sessionId={props.sessionId}
      paneKey={props.paneKey}
      subagentRoster={props.subagentRoster}
    />
  )
}
