import {
  nativeChatComposerDestination,
  nativeChatPrimaryComposerDestinationIn
} from '@/components/native-chat/composer/focus/native-chat-composer-destination'
import { appStoreActions } from '@/store/actions'
import type { PipelineEntry } from '../../../../shared/pipeline-library/pipeline-library-types'

export type PipelineLaunchMode = 'insert' | 'dispatch'

export type PipelineLaunchPayload = {
  prompt: string
  mode: PipelineLaunchMode
  pipeline: PipelineEntry
  resolvedValues: Record<string, string>
}

export type PipelineComposerDeliveryResult =
  | { delivered: 'composer'; mode: PipelineLaunchMode }
  | { delivered: 'clipboard'; mode: PipelineLaunchMode }
  | { delivered: 'none'; mode: PipelineLaunchMode }

async function copyPromptToClipboard(prompt: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false
  }
  try {
    await navigator.clipboard.writeText(prompt)
    return true
  } catch {
    return false
  }
}

export async function deliverPipelinePromptToComposer(
  prompt: string,
  mode: PipelineLaunchMode
): Promise<PipelineComposerDeliveryResult> {
  if (typeof document !== 'undefined') {
    const destination =
      nativeChatPrimaryComposerDestinationIn(document.body)?.handle ??
      nativeChatComposerDestination(document.body, null)

    if (destination && destination.acceptsText()) {
      appStoreActions.closeSkillsPage()
      destination.appendText(prompt, { glow: true })
      if (mode === 'dispatch' && destination.submit) {
        destination.submit()
      } else {
        // Insert mode intentionally never auto-sends so the user can fine-tune before sending.
        destination.focus({ caretAtEnd: true, glow: true })
      }
      return { delivered: 'composer', mode }
    }
  }

  if (await copyPromptToClipboard(prompt)) {
    return { delivered: 'clipboard', mode }
  }
  return { delivered: 'none', mode }
}
