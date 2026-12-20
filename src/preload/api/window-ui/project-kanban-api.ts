export type ProjectKanbanRevealBotChatArgs = {
  botId: string
  sessionId: string | null
}

export type ProjectKanbanApi = {
  openPopout: () => Promise<void>
  revealBotChat: (args: ProjectKanbanRevealBotChatArgs) => Promise<void>
  onRevealBotChat: (callback: (args: ProjectKanbanRevealBotChatArgs) => void) => () => void
}
