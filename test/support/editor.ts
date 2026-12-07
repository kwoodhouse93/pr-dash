import { EditorView } from '@codemirror/view'

/** The typing surface of the markdown editor labelled `label`, the way a person finds it. */
export function editorField(label: string, scope: ParentNode = document): HTMLElement | null {
  return scope.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`)
}

/** Replaces the editor's text as typing would. Happy DOM has no text input for CodeMirror to read. */
export function typeInto(field: Element | null | undefined, text: string) {
  const view = field ? EditorView.findFromDOM(field as HTMLElement) : null
  if (!view) throw new Error('No markdown editor here')
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
}
