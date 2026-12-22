import { EditorView } from '@codemirror/view'

export const ON_A_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** The key went to somewhere text is written (a field, a list box, the markdown editor), so page shortcuts leave it alone. */
export function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
}

/** What has been written in the field the key went to, or nothing when it went elsewhere. */
export function typedText(target: EventTarget | null): string {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value
  if (!(target instanceof HTMLElement) || !target.isContentEditable) return ''
  // The editor's own text leaves out its placeholder, which sits in the same element.
  return EditorView.findFromDOM(target)?.state.doc.toString() ?? target.textContent ?? ''
}
