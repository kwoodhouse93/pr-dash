import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { Compartment, EditorState, type Extension, Prec, RangeSetBuilder } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, keymap, placeholder, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { useEffect, useRef } from 'react'
import { emojiCompletion } from './emoji-completion.ts'

export type MarkdownEditorProps = {
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  placeholder?: string
  /** Lines of height before any text, as a textarea's rows. */
  rows?: number
  disabled?: boolean
  autoFocus?: boolean
  maxLength?: number
  className?: string
  onFocus?: () => void
  /** Sees each key first; returning true keeps it from the editor. */
  onKeyDown?: (event: KeyboardEvent) => boolean
  /**
   * What ⌘↵ does. `form` submits the form the editor sits in. `parent` leaves it to a handler
   * further up, which still sees the key because the editor never stops it.
   */
  submitKey?: 'form' | 'parent'
}

/**
 * A markdown field that styles the text as it is typed while keeping every marker visible,
 * so what is posted is exactly what is shown.
 */
export function MarkdownEditor(props: MarkdownEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const latest = useRef(props)
  latest.current = props
  const lock = useRef(new Compartment())
  const words = useRef(new Compartment())

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          lock.current.of(locked(props.disabled ?? false)),
          EditorView.domEventHandlers({
            keydown: (event) => latest.current.onKeyDown?.(event) ?? false,
            focus: () => latest.current.onFocus?.(),
          }),
          keymap.of([
            {
              key: 'Mod-Enter',
              shift: () => true,
              run: (target) => {
                if (latest.current.submitKey !== 'parent') target.dom.closest('form')?.requestSubmit()
                return true
              },
            },
          ]),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          // The language on its own: markdown() also brings HTML, CSS and JavaScript for embedded HTML.
          markdownLanguage,
          Prec.high(keymap.of(markdownKeymap)),
          syntaxHighlighting(markdownStyle),
          codeLines,
          emojiCompletion(),
          EditorView.lineWrapping,
          words.current.of(labels(props.ariaLabel, props.placeholder)),
          props.maxLength === undefined ? [] : limit(props.maxLength),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = editor
    if (props.autoFocus) editor.focus()
    return () => {
      editor.destroy()
      view.current = null
    }
  }, [])

  // The parent owns the text, and can replace it: clearing it once a reply is posted, say.
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    const current = editor.state.doc.toString()
    if (current !== props.value) editor.dispatch({ changes: { from: 0, to: current.length, insert: props.value } })
  }, [props.value])

  useEffect(() => {
    view.current?.dispatch({ effects: lock.current.reconfigure(locked(props.disabled ?? false)) })
  }, [props.disabled])

  useEffect(() => {
    view.current?.dispatch({ effects: words.current.reconfigure(labels(props.ariaLabel, props.placeholder)) })
  }, [props.ariaLabel, props.placeholder])

  const classes = ['md-editor', props.disabled ? 'disabled' : null, props.className].filter(Boolean).join(' ')
  return <div ref={host} className={classes} style={{ '--rows': props.rows ?? 4 } as React.CSSProperties} />
}

function locked(disabled: boolean): Extension {
  return [EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled)]
}

function labels(ariaLabel: string, hint: string | undefined): Extension {
  return [EditorView.contentAttributes.of({ 'aria-label': ariaLabel, 'aria-multiline': 'true' }), hint ? placeholder(hint) : []]
}

function limit(max: number): Extension {
  return EditorState.transactionFilter.of((transaction) =>
    transaction.docChanged && transaction.newDoc.length > max && transaction.newDoc.length > transaction.startState.doc.length ? [] : transaction,
  )
}

// Marks fade back so the words lead; headings grow, and code takes the code font.
const markdownStyle = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.3em', fontWeight: '650' },
  { tag: tags.heading2, fontSize: '1.15em', fontWeight: '650' },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: '650' },
  { tag: tags.strong, fontWeight: '650' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--accent)' },
  { tag: tags.url, color: 'var(--faint)' },
  { tag: tags.quote, color: 'var(--muted)' },
  { tag: tags.monospace, class: 'md-editor-code' },
  { tag: [tags.processingInstruction, tags.contentSeparator], color: 'var(--faint)' },
  { tag: tags.comment, color: 'var(--faint)' },
])

const codeLine = Decoration.line({ class: 'md-editor-code-line' })

/** Gives each line of a fenced code block a backdrop, the way the rendered comment shows it. */
const codeLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = fencedLines(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = fencedLines(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

function fencedLines(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  const { doc } = view.state
  let last = -1
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== 'FencedCode') return
        for (let line = doc.lineAt(node.from); ; line = doc.line(line.number + 1)) {
          if (line.from > last) builder.add(line.from, line.from, codeLine)
          last = Math.max(last, line.from)
          if (line.to >= node.to || line.number === doc.lines) break
        }
        return false
      },
    })
  }
  return builder.finish()
}
