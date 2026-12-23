import { useBotForChat, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { NativeChatDecisionCard } from './decision-card/NativeChatDecisionCard'

export function NativeChatBotNeedsYouCards({
  items,
  ownerBotId
}: {
  items: readonly NativeChatBotAskedItem[]
  ownerBotId?: string
}): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home = bot ?? group
  // The bot that owns the items: the note's owner, else this bot's own chat's (a group owns none).
  const itemBot = home && ownerBotId ? { hostId: home.hostId, id: ownerBotId } : bot
  return (
    <div className="flex flex-col gap-2">
      {items.map((item) => (
        <NativeChatDecisionCard
          key={`${item.uid}:${item.questionId ?? ''}`}
          asked={item}
          bot={bot}
          itemBot={itemBot}
        />
      ))}
    </div>
  )
}
