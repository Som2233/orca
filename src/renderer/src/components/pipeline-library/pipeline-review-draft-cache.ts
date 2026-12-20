import type {
  PipelineEntry,
  PipelineParameterSlot,
  PipelineScope
} from '../../../../shared/pipeline-library/pipeline-library-types'

export type PipelineSlotMeta = Pick<
  PipelineParameterSlot,
  'required' | 'defaultValue' | 'description'
>

export type PipelineReviewDraftCache = {
  baseUpdatedAt: string
  name: string
  description: string
  scope: PipelineScope
  targetBotsText: string
  targetProjectsText: string
  body: string
  slots: PipelineParameterSlot[]
  slotMetadata: Record<string, PipelineSlotMeta>
  viewMode: 'markdown' | 'cards'
}

export function buildInitialSlotMetaMap(
  draft: PipelineEntry,
  cachedState?: PipelineReviewDraftCache | null
): Map<string, PipelineSlotMeta> {
  const map = new Map<string, PipelineSlotMeta>()
  for (const slot of draft.slots) {
    map.set(slot.name, {
      required: slot.required,
      ...(slot.defaultValue !== undefined ? { defaultValue: slot.defaultValue } : {}),
      ...(slot.description !== undefined ? { description: slot.description } : {})
    })
  }
  if (cachedState) {
    for (const [slotName, meta] of Object.entries(cachedState.slotMetadata)) {
      map.set(slotName, { ...meta })
    }
    for (const slot of cachedState.slots) {
      map.set(slot.name, {
        required: slot.required,
        ...(slot.defaultValue !== undefined ? { defaultValue: slot.defaultValue } : {}),
        ...(slot.description !== undefined ? { description: slot.description } : {})
      })
    }
  }
  return map
}

export function serializeSlotMetaMap(
  map: ReadonlyMap<string, PipelineSlotMeta>
): Record<string, PipelineSlotMeta> {
  const record: Record<string, PipelineSlotMeta> = {}
  for (const [slotName, meta] of map.entries()) {
    record[slotName] = { ...meta }
  }
  return record
}

export function knownSlotsFromMetaMap(
  map: ReadonlyMap<string, PipelineSlotMeta>,
  currentSlots: readonly PipelineParameterSlot[]
): PipelineParameterSlot[] {
  const merged = new Map<string, PipelineParameterSlot>()
  for (const [slotName, meta] of map.entries()) {
    merged.set(slotName, { name: slotName, ...meta })
  }
  for (const slot of currentSlots) {
    merged.set(slot.name, slot)
  }
  return [...merged.values()]
}
