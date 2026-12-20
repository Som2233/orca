import type { StructuredAgentSessionSendRequest } from '../../session/structured/delivery/structured-agent-session-send-slot'

/** How one send goes: `alternate` does the other thing than the follow-up setting; `preserveDraft` dispatches exact text without reading or clearing the composer draft. */
export type NativeChatComposerSendIntent = Pick<StructuredAgentSessionSendRequest, 'alternate'> & {
  preserveDraft?: boolean
}
