import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isBotPrimary } from '../../../../../../shared/bots/bot-primary'
import { nativeChatCompactionSizes } from '../../../../../../shared/native-chat/native-chat-context-usage-summary'
import { NativeChatCompactionRow } from './NativeChatCompactionRow'
import { NativeChatOrganizedDivider } from './NativeChatOrganizedDivider'
import { sayAgentSessionFailureTranslated } from './agent-session-failure-words-text'
import { agentSessionFailureDetailText } from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import { agentSessionFailureSentence } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  NATIVE_CHAT_NOTICE_COPY,
  type NativeChatNoticeLook
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import type { AgentSessionCompactionTokens } from '../../../../../../shared/agent-session/conversation-context/agent-session-compaction'
import { useBotForWorkspace } from '../../../bots/bot-workspace'
import { usePrimaryConsoleSnapshot } from '../../../bots/primary-console-client'
import { useNativeChatVisualOwner } from '../../media/visuals/native-chat-visual-owner'

// Literal keys with literal fallbacks: a dynamic key registers no catalog reference.
function compactionSizesText(
  tokens: AgentSessionCompactionTokens,
  t: Translate
): string | undefined {
  const sizes = nativeChatCompactionSizes(tokens)
  switch (sizes?.copy) {
    case 'tokens':
      return t(
        'components.native-chat.notices.compactionTokens',
        '{{before}} → {{after}} tokens',
        sizes.values
      )
    case 'tokensBefore':
      return t(
        'components.native-chat.notices.compactionTokensBefore',
        'from {{before}} tokens',
        sizes.values
      )
    case 'tokensAfter':
      return t(
        'components.native-chat.notices.compactionTokensAfter',
        'now {{after}} tokens',
        sizes.values
      )
    case undefined:
      return undefined
  }
}

/** Mounted strictly for the Primary Bot's Home Chat so normal repo sessions never poll primary console status. */
function PrimaryBotOrganizedCompactionDivider({
  sessionId
}: {
  sessionId: string
}): React.JSX.Element {
  const snapshot = usePrimaryConsoleSnapshot(sessionId)
  return <NativeChatOrganizedDivider summary={snapshot.context?.lastRotationSummary ?? null} />
}

/** Primary Bot Home Chat renders the expandable organized divider; non-primary chats render the standard compaction row. */
export function NativeChatCompactionNotice({
  look,
  agentName
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'compaction' }>
  agentName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const visualOwner = useNativeChatVisualOwner()
  const primaryBotId = useAppStoreKey('primaryBotId')
  const bot = useBotForWorkspace(visualOwner?.worktreeId ?? null)

  if (look.failure) {
    return (
      <NativeChatCompactionRow
        state="failed"
        detail={agentSessionFailureDetailText(look.failure)}
        label={agentSessionFailureSentence(
          look.failure,
          'row',
          { agentName },
          sayAgentSessionFailureTranslated
        )}
      />
    )
  }

  const isPrimaryBotHome = Boolean(
    visualOwner?.sessionId &&
    bot &&
    bot.chatSessionId === visualOwner.sessionId &&
    (isBotPrimary(primaryBotId, bot) || bot.harnessRole === 'primary-router')
  )
  if (isPrimaryBotHome && visualOwner) {
    return <PrimaryBotOrganizedCompactionDivider sessionId={visualOwner.sessionId} />
  }

  return (
    <NativeChatCompactionRow
      label={
        look.idle
          ? t(
              'components.native-chat.notices.idleCompaction',
              NATIVE_CHAT_NOTICE_COPY.idleCompaction
            )
          : t('components.native-chat.notices.compaction', NATIVE_CHAT_NOTICE_COPY.compaction)
      }
      sizes={compactionSizesText(look, t)}
    />
  )
}
