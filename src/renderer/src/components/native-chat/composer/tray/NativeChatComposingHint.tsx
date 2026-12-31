// Zero-height-at-rest single-line hint shown above the composer ONLY while the owner is actively typing
// AND new background reminders arrived and were held aside so they do not interrupt input (Module 1).
import { useEffect, useState } from 'react'
import { BellOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { readCurrentGlobalComposingState } from '@/hooks/useGlobalUserComposing'
import {
  clearComposingDeferredReminders,
  useLocalComposingDeferredCount,
  usePrimaryConsoleSnapshot
} from '../../../bots/primary-console-client'

/** Observes whether the user is actively focused/typing in a chat composer input without stealing focus. */
function useChatInputComposingActive(): boolean {
  const [active, setActive] = useState<boolean>(() => {
    const state = readCurrentGlobalComposingState()
    return state.active && state.surfaces.includes('chat_input')
  })

  useEffect(() => {
    if (typeof document === 'undefined') {
      return
    }
    const sync = (): void => {
      const state = readCurrentGlobalComposingState()
      const next = state.active && state.surfaces.includes('chat_input')
      setActive((prev) => (prev === next ? prev : next))
      if (!next) {
        clearComposingDeferredReminders()
      }
    }
    document.addEventListener('focusin', sync, true)
    document.addEventListener('focusout', sync, true)
    document.addEventListener('input', sync, true)
    document.addEventListener('keydown', sync, true)
    window.addEventListener('blur', sync)
    return () => {
      document.removeEventListener('focusin', sync, true)
      document.removeEventListener('focusout', sync, true)
      document.removeEventListener('input', sync, true)
      document.removeEventListener('keydown', sync, true)
      window.removeEventListener('blur', sync)
    }
  }, [])

  return active
}

export function NativeChatComposingHint(): React.JSX.Element | null {
  const t = useTranslate()
  const composingChat = useChatInputComposingActive()
  const localDeferredCount = useLocalComposingDeferredCount()
  const snapshot = usePrimaryConsoleSnapshot()
  const totalDeferred = localDeferredCount + snapshot.deferredComposingNoticeCount

  if (!composingChat || totalDeferred <= 0) {
    return null
  }

  return (
    <div
      data-composer-tray-row=""
      data-native-chat-composing-hint=""
      role="status"
      aria-live="polite"
      className="pointer-events-none flex min-h-7 items-center gap-1.5 border-b border-border/50 px-3 py-1 text-2xs text-muted-foreground transition-opacity duration-200 animate-in fade-in-0 last:border-b-0"
    >
      <BellOff className="size-3 shrink-0 opacity-75" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        {t(
          'bots.console.composingHint',
          'You are typing — new reminders have been set aside so they will not interrupt you.'
        )}
      </span>
    </div>
  )
}
