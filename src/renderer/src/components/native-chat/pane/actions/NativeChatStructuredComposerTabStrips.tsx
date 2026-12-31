import { NativeChatThreadGoalBanner } from '../../session/goals/NativeChatThreadGoalBanner'
import type { StructuredAgentSessionThreadGoal } from '../../session/goals/use-structured-agent-session-thread-goal'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { NativeChatMcpTray } from '../../mcp/NativeChatMcpTray'
import { NativeChatComposerTrayStack } from '../../composer/tray/NativeChatComposerTrayStack'
import { NativeChatComposingHint } from '../../composer/tray/NativeChatComposingHint'
import { NativeChatQueuedMessageList } from '../../queue/NativeChatQueuedMessageList'
import { NativeChatAntigravitySwarmStrip } from '../../swarm/NativeChatSwarmStrip'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'

type QueuedMessagesProps = Parameters<typeof NativeChatQueuedMessageList>[0]

/** The structured chat's unified composer tray stack: Swarm strip (Antigravity-only), Tasks slot, Goal, MCP, and Queue. */
export function NativeChatStructuredComposerTrayStack(props: {
  hideTabStrips: boolean
  runtimeContext: NativeChatImageRuntimeContext
  controller: Pick<
    Parameters<typeof NativeChatStructuredComposerTabStrips>[0],
    'threadGoal' | 'sendsWait' | 'turnId' | 'workingStartedAt'
  > & { subagentRoster?: StructuredAgentSubagentRoster }
  pane: Pick<
    Parameters<typeof NativeChatStructuredComposerTabStrips>[0],
    'isVisible' | 'target'
  > & {
    agent?: string
  }
  paneKey?: string
  transport: NativeChatStructuredComposerTransport
  focusComposer: () => void
  queue: QueuedMessagesProps
}): React.JSX.Element {
  return (
    <NativeChatComposerTrayStack>
      <NativeChatComposingHint />
      {props.hideTabStrips ? null : (
        <NativeChatStructuredComposerTabStrips
          runtimeContext={props.runtimeContext}
          threadGoal={props.controller.threadGoal}
          transport={props.transport}
          sendsWait={props.controller.sendsWait}
          isVisible={props.pane.isVisible}
          turnId={props.controller.turnId}
          workingStartedAt={props.controller.workingStartedAt}
          target={props.pane.target}
          agent={props.pane.agent}
          paneKey={props.paneKey}
          subagentRoster={props.controller.subagentRoster}
          focusComposer={props.focusComposer}
        />
      )}
      <NativeChatQueuedMessageList {...props.queue} />
    </NativeChatComposerTrayStack>
  )
}

/** The strips on the composer's top edge: Antigravity Swarm strip, thread goal, then `/mcp`'s tray. */
export function NativeChatStructuredComposerTabStrips(props: {
  target: RuntimeClientTarget
  agent?: string
  paneKey?: string
  subagentRoster?: StructuredAgentSubagentRoster
  focusComposer: () => void
  runtimeContext: NativeChatImageRuntimeContext
  threadGoal: StructuredAgentSessionThreadGoal | null | undefined
  transport: NativeChatStructuredComposerTransport
  sendsWait: boolean
  isVisible: boolean
  turnId: string | null
  workingStartedAt: number | null | undefined
}): React.JSX.Element {
  const mcpPanel = props.transport.mcpPanel
  return (
    <>
      {props.agent === 'antigravity' && props.paneKey ? (
        <NativeChatAntigravitySwarmStrip
          sessionId={props.transport.sessionId}
          runtimeTarget={props.target}
          paneKey={props.paneKey}
          swarmSubmittedSeq={props.transport.swarmSubmittedSeq ?? 0}
          subagentRoster={props.subagentRoster}
        />
      ) : null}
      <NativeChatStructuredGoalStrip {...props} sessionId={props.transport.sessionId} />
      {mcpPanel?.isOpen && !props.transport.sessionPending ? (
        <NativeChatMcpTray
          sessionId={props.transport.sessionId}
          target={props.target}
          agent={mcpPanel.agent}
          agentLabel={mcpPanel.agentLabel}
          opens={mcpPanel.opens}
          onClose={() => {
            mcpPanel.close()
            props.focusComposer()
          }}
        />
      ) : null}
    </>
  )
}

function NativeChatStructuredGoalStrip(props: {
  sessionId: string
  runtimeContext: NativeChatImageRuntimeContext
  threadGoal: StructuredAgentSessionThreadGoal | null | undefined
  transport: NativeChatStructuredComposerTransport
  sendsWait: boolean
  isVisible: boolean
  turnId: string | null
  workingStartedAt: number | null | undefined
}): React.JSX.Element | null {
  const { threadGoal, transport } = props
  if (!threadGoal?.goal) {
    return null
  }
  // A host held for its permission mode takes no turn, and resuming or clearing a goal starts one.
  const startsHeld = transport.sendBlockedReason !== undefined
  return (
    <NativeChatThreadGoalBanner
      key={props.sessionId}
      goal={threadGoal.goal}
      objectiveContent={
        <NativeChatTextAttachments
          content={threadGoal.goal.objective}
          structured
          runtimeContext={props.runtimeContext}
          renderText={(text) => text}
        />
      }
      pending={threadGoal.pending}
      hostChanges={threadGoal.hostChanges}
      agentResumes={threadGoal.agentResumes}
      sendUnavailable={transport.sendOut === true || props.sendsWait}
      startsHeld={startsHeld}
      isVisible={props.isVisible}
      runningTurn={props.turnId === null ? null : { startedAt: props.workingStartedAt ?? null }}
      onChange={(change) => {
        const startsTurn =
          change.kind === 'set' ||
          (change.kind === 'status' && change.status === 'active') ||
          (change.kind === 'clear' && !threadGoal.hostChanges)
        if (startsHeld && startsTurn) {
          return
        }
        if (!threadGoal.hostChanges) {
          transport.onSubmitted?.()
        }
        void threadGoal.change(change)
      }}
    />
  )
}
