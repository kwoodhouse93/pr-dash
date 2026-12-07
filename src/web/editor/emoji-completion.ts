import { acceptCompletion, autocompletion, type Completion, type CompletionContext, type CompletionResult, completionStatus } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { type Extension, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { searchEmoji } from '../emoji.ts'

type EmojiCompletion = Completion & { emoji: string }

/** A colon and two or more letters of a name, as GitHub's own editor starts its emoji list. */
const TYPED = /:[a-z0-9_+-]{2,}$/i
const CODE = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText'])

/** What was typed after a colon, and where the colon is, when it starts an emoji's name. */
export function typedShortcode(context: CompletionContext): { from: number; query: string } | null {
  const typed = context.matchBefore(TYPED)
  if (!typed) return null
  // A colon straight after a word is part of the text, as in `10:30` or `note:`.
  if (/[\w:]/.test(context.state.sliceDoc(typed.from - 1, typed.from))) return null
  // Inline code still being written has no closing backtick yet, so the parser can't see it.
  const line = context.state.doc.lineAt(typed.from)
  if ((context.state.sliceDoc(line.from, typed.from).match(/`/g)?.length ?? 0) % 2 === 1) return null
  const inner = syntaxTree(context.state).resolveInner(context.pos, -1)
  for (let node: typeof inner | null = inner; node; node = node.parent) {
    if (CODE.has(node.name)) return null
  }
  return { from: typed.from, query: typed.text.slice(1) }
}

async function emojiSource(context: CompletionContext): Promise<CompletionResult | null> {
  const typed = typedShortcode(context)
  if (!typed) return null
  const matches = await searchEmoji(typed.query)
  if (matches.length === 0) return null
  return {
    from: typed.from,
    // The list is already ranked for what was typed, so the editor shows it as it comes.
    filter: false,
    options: matches.map((match): EmojiCompletion => ({ label: `:${match.name}:`, apply: match.emoji, emoji: match.emoji })),
  }
}

export function emojiCompletion(): Extension {
  return [
    // Escape closes the list and nothing else: not the popup, drawer or page the editor sits in. This runs
    // ahead of the list's own keys, which would close it before this saw the key.
    Prec.highest(
      EditorView.domEventHandlers({
        keydown: (event, view) => {
          if (event.key === 'Escape' && completionStatus(view.state) !== null) event.stopPropagation()
          return false
        },
      }),
    ),
    // Tab takes the chosen emoji, as Enter does. With no list open it does nothing here, so focus moves on as usual.
    Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
    autocompletion({
      override: [emojiSource],
      icons: false,
      addToOptions: [
        {
          position: 20,
          render: (completion) => {
            const mark = document.createElement('span')
            mark.className = 'md-editor-emoji'
            mark.textContent = (completion as EmojiCompletion).emoji
            return mark
          },
        },
      ],
    }),
  ]
}
