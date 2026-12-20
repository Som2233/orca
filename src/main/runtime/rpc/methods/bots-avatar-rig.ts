import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
import {
  BotAvatarRigClear,
  BotAvatarRigRead,
  BotAvatarRigSet
} from '../../../../shared/rpc-contract/bot-avatar-rig-params'
import { defineMethod, notShared } from '../core'

export const BOT_AVATAR_RIG_METHODS = [
  defineMethod({
    name: 'bots.avatar.rig.read',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: BotAvatarRigRead,
    handler: async (params, { runtime }) => {
      if (params.file) {
        return runtime.bots.avatarRigs.readFile(params.botId, params.file)
      }
      const rig = await runtime.bots.avatarRigs.read(params.botId)
      return { rig }
    }
  }),
  defineMethod({
    name: 'bots.avatar.rig.set',
    ...notShared('workspace'),
    params: BotAvatarRigSet,
    handler: async (params, { runtime }) => {
      if ('action' in params && params.action === 'stage') {
        return runtime.bots.avatarRigs.stageChunk(
          params.botId,
          params.stageId,
          params.file,
          params.chunkBase64,
          params.chunkIndex,
          params.chunkCount
        )
      }
      if ('action' in params && params.action === 'commit') {
        return runtime.bots.avatarRigs.commitStaged(
          params.botId,
          params.stageId,
          params.manifestJson
        )
      }
      return runtime.bots.avatarRigs.setDirect(params.botId, params.manifestJson, params.files)
    }
  }),
  defineMethod({
    name: 'bots.avatar.rig.clear',
    ...notShared('workspace'),
    params: BotAvatarRigClear,
    handler: (params, { runtime }) => runtime.bots.avatarRigs.clear(params.botId)
  })
]
