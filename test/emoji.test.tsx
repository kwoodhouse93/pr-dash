// @vitest-environment happy-dom
import { CompletionContext, completionStatus, startCompletion } from '@codemirror/autocomplete'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { typedShortcode } from '../src/web/editor/emoji-completion.ts'
import { MarkdownEditor } from '../src/web/editor/markdown-editor.tsx'
import { hasShortcode, loadEmoji, searchEmoji, withEmoji } from '../src/web/emoji.ts'
import { Markdown } from '../src/web/markdown.tsx'
import { editorField, typeInto } from './support/editor.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('emoji', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  it("uses GitHub's names, and leaves names it does not know as written", async () => {
    await loadEmoji()
    expect(withEmoji('Ship it :tada: :+1: :white_check_mark:')).toBe('Ship it 🎉 👍 ✅')
    expect(withEmoji('At 10:30:00, :shipit: and :not_an_emoji:')).toBe('At 10:30:00, :shipit: and :not_an_emoji:')
    expect(hasShortcode('Done :tada:')).toBe(true)
    expect(hasShortcode('At 10:30')).toBe(false)
  })

  it('ranks the exact name first, then names that start with the text, then words and tags', async () => {
    const tada = await searchEmoji('tada')
    expect(tada[0]).toEqual({ name: 'tada', emoji: '🎉' })

    // Common ones come first among equal matches, ahead of the list's own order.
    expect((await searchEmoji('ta'))[0]?.name).toBe('tada')
    expect((await searchEmoji('roc'))[0]?.name).toBe('rocket')

    const thumbs = await searchEmoji('thumbs')
    expect(thumbs.map((match) => match.name)).toEqual(expect.arrayContaining(['thumbsup', 'thumbsdown']))

    const check = (await searchEmoji('check')).map((match) => match.name)
    expect(check).toContain('white_check_mark')

    expect(await searchEmoji('party')).toContainEqual({ name: 'tada', emoji: '🎉' })
    expect(await searchEmoji('zzzzqqq')).toEqual([])
  })

  it('shows emoji names in comments as the emoji, but not in code', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<Markdown text={'Merged :rocket: **thanks :pray:**\n\nRun `echo :rocket:`'} />))
    await act(async () => {
      await loadEmoji()
    })
    expect(host.textContent).toContain('Merged 🚀 thanks 🙏')
    expect(host.querySelector('code')?.textContent).toBe('echo :rocket:')
  })

  it('takes the chosen emoji with Tab, and leaves Tab to move focus when no list is open', async () => {
    function Field() {
      const [text, setText] = useState('')
      return <MarkdownEditor ariaLabel="Reply" value={text} onChange={setText} />
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<Field />))
    const field = editorField('Reply')!
    const view = EditorView.findFromDOM(field)!
    const tab = () => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      field.dispatchEvent(event)
      return event
    }

    await act(async () => typeInto(field, 'Ship it'))
    expect(tab().defaultPrevented).toBe(false)

    await act(async () => {
      typeInto(field, 'Ship it :tad')
      view.dispatch({ selection: { anchor: view.state.doc.length } })
      startCompletion(view)
      await loadEmoji()
      for (let wait = 0; wait < 50 && completionStatus(view.state) !== 'active'; wait += 1) await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(completionStatus(view.state)).toBe('active')
    // The editor ignores a key pressed in the first moments after the list opens, so a fast typist doesn't take it by accident.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)))
    await act(async () => {
      expect(tab().defaultPrevented).toBe(true)
    })
    expect(view.state.doc.toString()).toBe('Ship it 🎉')
  })

  it('opens the list after a colon and two letters, but not inside a word or code', () => {
    const at = (doc: string) => {
      const state = EditorState.create({ doc, extensions: markdownLanguage })
      ensureSyntaxTree(state, state.doc.length)
      return typedShortcode(new CompletionContext(state, state.doc.length, false))
    }
    expect(at('Nice :ta')).toEqual({ from: 5, query: 'ta' })
    expect(at(':+1')).toEqual({ from: 0, query: '+1' })
    expect(at('Nice :t')).toBeNull()
    expect(at('at 10:30')).toBeNull()
    expect(at('note:ta')).toBeNull()
    expect(at('Run `echo :ta')).toBeNull()
    expect(at('```\n:ta')).toBeNull()
  })
})
