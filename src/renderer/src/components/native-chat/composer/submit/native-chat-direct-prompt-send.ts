import type { RefObject } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isStructuredAgentSessionHostCommand,
  structuredAgentSessionCommandChangesConversation
} from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import { parseAgentSessionInteractionCommand } from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { promptHasInteractionModeSkill } from '../editor/native-chat-prompt-document'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { resolveNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import {
  classifyNativeChatStructuredSubmission,
  dispatchNativeChatStructuredComposerText,
  nativeChatStructuredSendFailureNotice
} from './native-chat-structured-composer-dispatch'
import { completeNativeChatStructuredUserAction } from './native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import type { NativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths
} from '../../drafts/native-chat-draft-attachment-staging'
import type { NativeChatComposerImageAttachment } from '../../attachments/chips/native-chat-image-attachment'

export function maybeCaptureStructuredStagedInput(
  draftScopeKey: string,
  hostCommand: boolean,
  structuredTransport: NativeChatStructuredComposerTransport,
  text: string,
  attachments: readonly NativeChatComposerImageAttachment[]
) {
  if (hostCommand || structuredTransport.attachmentStagingScope) {
    return undefined
  }
  const hasStaged =
    hasNativeChatStagedFiles(draftScopeKey) ||
    (structuredTransport.runtimeEnvironmentId !== null &&
      hasRestoredNativeChatDraftPaths(draftScopeKey))
  return hasStaged ? captureNativeChatStagedInput(draftScopeKey, { text, attachments }) : undefined
}

export function isNativeChatComposerMessageDelivery(args: {
  agent?: AgentType
  active: boolean
  orcaCommand: boolean
  draft: string
  draftScopeKey: string
  structuredTransport?: NativeChatStructuredComposerTransport
}): boolean {
  const { agent, active, orcaCommand, draft, draftScopeKey, structuredTransport } = args
  const threadGoal = structuredTransport?.threadGoal
  const commandText = structuredTransport
    ? resolveNativeChatPastedText(draftScopeKey, draft)
    : draft
  return (
    !(active && threadGoal !== undefined) &&
    !orcaCommand &&
    !(
      structuredTransport &&
      !promptHasInteractionModeSkill(
        agent ?? '',
        commandText,
        readNativeChatComposerDraft(draftScopeKey).document
      ) &&
      isStructuredAgentSessionHostCommand(
        commandText,
        threadGoal !== undefined,
        agent,
        structuredTransport.optionSnapshot,
        structuredTransport.mcpPanel !== undefined,
        structuredTransport
      )
    )
  )
}

export function settleStructuredComposerDispatch(
  promise: ReturnType<typeof dispatchNativeChatStructuredComposerText>,
  args: {
    agent: AgentType
    hostCommand: boolean
    structuredTransport: NativeChatStructuredComposerTransport
    isCurrent: () => boolean
    revealAdmitted: (() => void) | undefined
    onAccepted: () => void
    onRefused: () => void
    onFinally: () => void
  }
): Promise<boolean> {
  return promise
    .then(({ accepted, error, refusedWhile, revealsTranscript }) => {
      if (!args.hostCommand || args.isCurrent()) {
        args.structuredTransport.onError(error, refusedWhile ? { refusedWhile } : undefined)
      }
      if (!accepted) {
        args.onRefused()
        return false
      }
      completeNativeChatStructuredUserAction(
        args.agent,
        args.structuredTransport,
        revealsTranscript && (!args.hostCommand || args.isCurrent())
          ? args.revealAdmitted
          : undefined
      )
      args.onAccepted()
      return true
    })
    .catch((error) => {
      args.onRefused()
      if (args.hostCommand && !args.isCurrent()) {
        return false
      }
      const notice = nativeChatStructuredSendFailureNotice(args.agent, args.hostCommand, error)
      args.structuredTransport.onError(notice.text, { errorText: notice.errorText })
      return false
    })
    .finally(() => {
      args.onFinally()
    })
}

export type NativeChatDirectPtySend = (retry?: {
  text: string
  imagePaths?: string[]
  directPrompt?: boolean
}) => boolean | void

export function dispatchDirectComposerPrompt(args: {
  text: string
  disabled: boolean
  held: boolean
  heldReason?: string
  structuredTransport?: NativeChatStructuredComposerTransport
  reportedMentionHold: RefObject<boolean>
  sendPty: NativeChatDirectPtySend
  sendStructured: NativeChatStructuredComposerSend
}): boolean | Promise<boolean> {
  if (args.disabled || args.text.trim() === '') {
    return false
  }
  if (args.held) {
    if (args.heldReason) {
      args.reportedMentionHold.current = true
      args.structuredTransport?.onError(args.heldReason, { refusedWhile: 'mentionHold' })
    }
    return false
  }
  if (!args.structuredTransport) {
    return args.sendPty({ text: args.text, imagePaths: [], directPrompt: true }) !== false
  }
  return args.sendStructured(args.text, [], { preserveDraft: true })
}

export function dispatchDirectStructuredPrompt(args: {
  agent: AgentType
  draftScopeKey: string
  structuredTransport: NativeChatStructuredComposerTransport
  text: string
  attachments: readonly NativeChatComposerImageAttachment[]
  alternate?: true
  pendingModeScopeRef: RefObject<string | null>
}): Promise<boolean> {
  const { agent, draftScopeKey, structuredTransport, attachments, alternate, pendingModeScopeRef } =
    args
  let text = args.text
  const { hostCommand, interactionPrefix } = classifyNativeChatStructuredSubmission(
    agent,
    text,
    false,
    structuredTransport
  )
  if (interactionPrefix && pendingModeScopeRef.current === draftScopeKey) {
    return Promise.resolve(false)
  }
  if (
    structuredTransport.sendBlockedReason !== undefined &&
    (!hostCommand || structuredAgentSessionCommandChangesConversation(text, agent))
  ) {
    structuredTransport.onError(structuredTransport.sendBlockedReason)
    return Promise.resolve(false)
  }
  if (hostCommand && structuredAgentSessionCommandChangesConversation(text, agent)) {
    structuredTransport.onSubmitted?.()
  }
  const isCurrent = structuredTransport.capturePresentation()
  const revealAdmitted =
    structuredTransport.captureAdmittedReveal?.() ?? structuredTransport.onSubmitted
  if (interactionPrefix) {
    text = parseAgentSessionInteractionCommand(agent, text)?.prompt ?? interactionPrefix.prompt
    pendingModeScopeRef.current = draftScopeKey
  }
  const targetSelection = structuredTransport.harnessSwitch?.targetSelection
  return settleStructuredComposerDispatch(
    dispatchNativeChatStructuredComposerText(
      structuredTransport,
      text,
      attachments,
      [],
      {
        ...(alternate !== undefined ? { alternate } : {}),
        ...(interactionPrefix ? { interactionModeCommand: interactionPrefix.token } : {}),
        ...(targetSelection ? { targetSelection } : {})
      },
      () => {}
    ),
    {
      agent,
      hostCommand,
      structuredTransport,
      isCurrent,
      revealAdmitted,
      onAccepted: () => {},
      onRefused: () => {},
      onFinally: () => {
        if (interactionPrefix && pendingModeScopeRef.current === draftScopeKey) {
          pendingModeScopeRef.current = null
        }
      }
    }
  )
}
