import { isBotPin } from './bot-pins'

export function resolveBotFolderDropTarget(
  list: HTMLElement,
  point: PointerEvent,
  dragId: string,
  manual: boolean,
  primaryEntryKey?: string | null
) {
  if (primaryEntryKey && dragId === primaryEntryKey) {
    return null
  }
  const el = document.elementFromPoint(point.clientX, point.clientY)
  if (el?.closest('[data-bot-primary-section]')) {
    return null
  }
  const rootTarget = el?.closest<HTMLElement>(
    '[data-sidebar-section-header="bots"],[data-bot-no-folder]'
  )
  const folderDrag = dragId.startsWith('folder:')
  if (rootTarget && !folderDrag) {
    return { element: rootTarget, folder: null }
  }
  const pinned = isBotPin(dragId)
  // A pin passes a pinned folder whole, as a dragged folder passes any.
  const whole = folderDrag || pinned
  const element = el?.closest<HTMLElement>(
    whole
      ? '[data-bot-folder],[data-bot-parent-folder],[data-bot-sidebar-entry]'
      : '[data-bot-folder],[data-bot-sidebar-entry]'
  )
  if (!element || !list.contains(element)) {
    return null
  }
  const folder = element.dataset.botFolder
  const header = folder ? element.querySelector<HTMLElement>('[data-bot-folder-header]') : null
  const rect = (header ?? element).getBoundingClientRect()
  const fraction = (point.clientY - rect.top) / rect.height
  const center = fraction >= 0.25 && fraction <= 0.75
  const parent = element.closest<HTMLElement>('[data-bot-parent-folder]')?.dataset.botParentFolder
  const source =
    whole && (center || parent) && list.querySelector(`[data-bot-row="${CSS.escape(dragId)}"]`)
  const after = source
    ? Boolean(source.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
    : fraction > 0.5
  const targetFolder = folder ?? parent
  if (targetFolder && (whole || folder)) {
    const relativeTo = `folder:${targetFolder}`
    // The members of a pin's own folder are no place for it.
    const row = !folderDrag && parent && source && source.querySelector('[data-bot-sidebar-entry]')
    if (relativeTo === dragId || (row && row.getAttribute('data-bot-filed-in') === parent)) {
      return null
    }
    const beside = isBotPin(relativeTo) === pinned
    const files = !manual || center || fraction > 1 || (!beside && !pinned)
    if (!folderDrag && folder && files) {
      return { element, folder: targetFolder }
    }
    if (!beside) {
      return null
    }
    // Crossing a folder moves past its expanded members too.
    const key = CSS.escape(targetFolder)
    const rows = list.querySelectorAll<HTMLElement>(
      `[data-bot-folder="${key}"],[data-bot-parent-folder="${key}"]`
    )
    const end = rows[after ? rows.length - 1 : 0] ?? element
    if (!after) {
      return { element: end, relativeTo, after }
    }
    // Overscan can mount the folder's end beyond the visible edge.
    const last = list.lastElementChild
    const tray =
      last instanceof HTMLElement && last.hasAttribute('data-bot-no-folder') ? last : null
    const edge = tray ? tray.getBoundingClientRect().top : list.getBoundingClientRect().bottom
    const hidden = end.getBoundingClientRect().bottom > edge
    return { element: hidden ? (tray ?? list) : end, relativeTo, after }
  }
  const relativeTo = element.dataset.botSidebarEntry
  if (
    !relativeTo ||
    relativeTo === dragId ||
    (primaryEntryKey && relativeTo === primaryEntryKey) ||
    isBotPin(relativeTo) !== pinned
  ) {
    return null
  }
  if (!manual) {
    if (!parent) {
      return null
    }
    const header = list.querySelector<HTMLElement>(`[data-bot-folder="${CSS.escape(parent)}"]`)
    return { element: header ?? element, folder: parent }
  }
  return { element, relativeTo, after }
}
