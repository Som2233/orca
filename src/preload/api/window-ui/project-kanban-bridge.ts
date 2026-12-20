import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'
import type { ProjectKanbanRevealBotChatArgs } from './project-kanban-api'

export const projectKanbanApi = {
  openPopout: (): Promise<void> => ipcRenderer.invoke('projectKanban:openPopout'),
  revealBotChat: (args: ProjectKanbanRevealBotChatArgs): Promise<void> =>
    ipcRenderer.invoke('projectKanban:revealBotChat', args),
  onRevealBotChat: (callback: (args: ProjectKanbanRevealBotChatArgs) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      args: ProjectKanbanRevealBotChatArgs
    ): void => callback(args)
    return subscribeToIpc('projectKanban:revealBotChat', listener)
  }
} satisfies PreloadApi['projectKanban']
