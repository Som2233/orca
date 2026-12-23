import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotForWorkspace } from './bot-workspace'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { botRefKey } from '@/lib/bot-hosts'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { BotCapabilitiesPanel } from './capabilities/BotCapabilitiesPanel'

/** The bot page's Capabilities tab: thin wrapper mounting BotCapabilitiesPanel. */
export default function BotConnectorsPanel(): React.JSX.Element | null {
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const bot = useBotForWorkspace(workspaceId)
  return bot ? <BotConnectorsPanelBody key={botRefKey(bot)} bot={bot} /> : null
}

function BotConnectorsPanelBody({ bot }: { bot: Bot }): React.JSX.Element {
  const offline = useBotHostOffline(bot.hostId)
  const actionsAllowed = useBotHostHas(bot.hostId, BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY)
  const isSharedBot = useSharedBotHostOf(bot.hostId) !== null
  const readOnly = isSharedBot && !actionsAllowed
  return (
    <BotCapabilitiesPanel
      bot={bot}
      offline={offline}
      readOnly={readOnly}
      isSharedBot={isSharedBot}
    />
  )
}
