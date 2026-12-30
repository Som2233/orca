import React from 'react'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { setBotSettingsPlace, useBotSettingsPlace } from './settings-view/bot-settings-place'
import { BotSettingsView } from './settings-view/BotSettingsView'

/** Focus after the panel shows Activity again: the gear that opened settings. */
function focusGearAfterClose(panel: HTMLElement | null): void {
  requestAnimationFrame(() => panel?.querySelector<HTMLElement>('[data-bot-panel-gear]')?.focus())
}

/** Shared-bot read-only gate and Settings switch wrapper for BotActivityPanel. */
export function BotActivitySettingsFrame({
  bot,
  renderActivity
}: {
  bot: Bot
  renderActivity: (readOnly: boolean) => React.JSX.Element
}): React.JSX.Element {
  const readOnly = useSharedBotHostOf(bot.hostId) !== null
  const settings = useBotSettingsPlace('panel', bot.id)
  const panel = React.useRef<HTMLDivElement | null>(null)

  if (readOnly) {
    return <div className="flex min-h-0 flex-1 flex-col">{renderActivity(true)}</div>
  }
  if (!settings) {
    return (
      <div ref={panel} className="flex min-h-0 flex-1 flex-col">
        {renderActivity(false)}
      </div>
    )
  }
  const close = (): void => {
    const hadFocus = panel.current?.contains(document.activeElement) ?? false
    setBotSettingsPlace('panel', null)
    if (hadFocus) {
      focusGearAfterClose(panel.current)
    }
  }
  return (
    <div ref={panel} className="flex min-h-0 flex-1 flex-col">
      <BotSettingsView
        bot={bot}
        host="panel"
        onExit={close}
        onDeleted={() => setBotSettingsPlace('panel', null)}
      />
    </div>
  )
}
