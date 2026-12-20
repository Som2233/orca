import React from 'react'
import { Crown } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readBotsEnabled } from '@/lib/bot-catalog'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { openBotHomeTab } from '@/lib/bot-home-open'
import { isBotHostDown } from '@/lib/bot-host-views'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import {
  isBotPrimary,
  normalizePrimaryBotId,
  resolvePrimaryBot,
  toPrimaryBotId
} from '../../../../shared/bots/bot-primary'

export function BotPrimaryBadge(): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.row.primaryBadge', 'Primary bot')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          data-bot-primary-badge=""
          className="inline-flex shrink-0 items-center text-status-warning"
        >
          <Crown className="size-3.5" aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

export function BotPrimaryMenuItem({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const configuredPrimaryBotId = useAppStoreKey('primaryBotId')
  const primary = isBotPrimary(configuredPrimaryBotId, bot)
  return (
    <ContextMenuItem
      onSelect={() => {
        appStoreActions.setPrimaryBotId(primary ? null : toPrimaryBotId(bot))
      }}
    >
      <Crown className={primary ? 'size-3.5 text-status-warning' : 'size-3.5'} />
      {primary
        ? t('bots.row.unsetPrimary', 'Unset Primary Bot')
        : t('bots.row.setPrimary', 'Set as Primary Bot')}
    </ContextMenuItem>
  )
}

/** Returns true when bots are enabled and a primary bot is configured (zero-state passthrough otherwise). */
export function hasConfiguredPrimaryBotForShortcut(): boolean {
  if (!readBotsEnabled()) {
    return false
  }
  return normalizePrimaryBotId(useAppStore.getState().primaryBotId) !== null
}

/** Opens the configured primary bot's Home Chat, or informs the user if missing/offline. */
export function openPrimaryBotHomeFromShortcut(): boolean {
  if (!readBotsEnabled()) {
    return false
  }
  const primaryBotId = normalizePrimaryBotId(useAppStore.getState().primaryBotId)
  if (primaryBotId === null) {
    return false
  }
  const ownBots = readBots().filter((candidate) => sharedBotHostOf(candidate.hostId) === null)
  const bot = resolvePrimaryBot(ownBots, primaryBotId)
  if (!bot) {
    toast.info(translate('bots.primary.notFound', 'Primary bot is not available.'))
    return true
  }
  if (isBotHostDown(bot.hostId)) {
    toast.info(translate('bots.primary.hostOffline', 'Primary bot host is offline.'))
    return true
  }
  void openBotHomeTab(bot)
  return true
}

export function createPrimaryBotShortcutHandler(
  claim: (actionId: 'bot.primary.openHome', run: () => void) => boolean
): () => boolean {
  return () => {
    if (!hasConfiguredPrimaryBotForShortcut()) {
      return false
    }
    return claim('bot.primary.openHome', () => {
      openPrimaryBotHomeFromShortcut()
    })
  }
}
