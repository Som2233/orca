import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { deleteBotHandler } from './bots-delete-cleanup'

function makeRuntimeStub(primaryBotId: string | null) {
  const updateUIState = vi.fn()
  const db = {
    listUnreadBotRequests: vi.fn().mockReturnValue([]),
    listOpenBotHandoffs: vi.fn().mockReturnValue([]),
    deleteBotConversationActsFor: vi.fn(),
    dropPendingBotRequestsForBot: vi.fn().mockReturnValue([]),
    pruneSettledBotRequests: vi.fn(),
    listDispatchesCreatedByAny: vi.fn().mockReturnValue([])
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub implementing every method invoked by deleteBotHandler for an unlisted bot.
  const runtime = {
    bots: {
      list: () => [],
      delete: vi.fn().mockResolvedValue({ deleted: true })
    },
    getUIState: () => ({ primaryBotId }),
    updateUIState,
    getOrchestrationDb: () => db
  } as unknown as OrcaRuntimeService
  return { runtime, updateUIState }
}

describe('deleteBotHandler primaryBotId cleanup', () => {
  it('clears primaryBotId when the deleted bot matches primaryBotId (bare or local-prefixed)', async () => {
    const first = makeRuntimeStub('bot-del-1')
    await deleteBotHandler({ botId: 'bot-del-1' }, first.runtime)
    expect(first.updateUIState).toHaveBeenCalledWith({ primaryBotId: null })

    const second = makeRuntimeStub('local/bot-del-2')
    await deleteBotHandler({ botId: 'bot-del-2' }, second.runtime)
    expect(second.updateUIState).toHaveBeenCalledWith({ primaryBotId: null })
  })

  it('leaves primaryBotId untouched when deleting a different bot', async () => {
    const { runtime, updateUIState } = makeRuntimeStub('bot-keep')
    await deleteBotHandler({ botId: 'bot-other' }, runtime)
    expect(updateUIState).not.toHaveBeenCalled()
  })
})
