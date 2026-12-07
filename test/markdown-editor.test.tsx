// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownEditor, type MarkdownEditorProps } from '../src/web/editor/markdown-editor.tsx'
import { isTyping, typedText } from '../src/web/typing.ts'
import { editorField, typeInto } from './support/editor.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// CodeMirror reads Mod as ⌘ on a Mac and Ctrl elsewhere.
const mac = /Mac/.test(navigator.platform)

function submitKey(target: Element, shift = false) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: mac, ctrlKey: !mac, shiftKey: shift, bubbles: true }))
}

describe('markdown editor', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  async function render(over: Partial<MarkdownEditorProps> = {}, onSubmit = vi.fn(), onParentKey = vi.fn()) {
    function Field() {
      const [text, setText] = useState(over.value ?? '')
      return (
        <form
          onKeyDown={onParentKey}
          onSubmit={(event) => {
            event.preventDefault()
            onSubmit(text)
          }}
        >
          <MarkdownEditor ariaLabel="Note" placeholder="Write a note" {...over} value={text} onChange={over.onChange ?? setText} />
          <button type="button" onClick={() => setText('')}>
            Clear
          </button>
        </form>
      )
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<Field />))
    return { onSubmit, onParentKey, field: editorField('Note')! }
  }

  it('reports each change and follows the text it is given', async () => {
    const { field } = await render()
    await act(async () => typeInto(field, '**Bold** move'))
    expect(typedText(field)).toBe('**Bold** move')
    await act(async () => document.querySelector('button')!.click())
    expect(typedText(field)).toBe('')
  })

  it('submits its form with ⌘↵', async () => {
    const { field, onSubmit } = await render()
    await act(async () => typeInto(field, 'Ship it'))
    await act(async () => submitKey(field))
    expect(onSubmit).toHaveBeenCalledWith('Ship it')
  })

  it('leaves ⌘↵ to the form when told to, without adding a line', async () => {
    const { field, onSubmit, onParentKey } = await render({ submitKey: 'parent' })
    await act(async () => typeInto(field, 'Ship it'))
    await act(async () => submitKey(field, true))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onParentKey).toHaveBeenCalled()
    expect(typedText(field)).toBe('Ship it')
  })

  it('lets a key handler take a key first', async () => {
    const seen: string[] = []
    const { field } = await render({
      onKeyDown: (event) => {
        seen.push(event.key)
        return event.key === 'a'
      },
    })
    await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })))
    expect(seen).toEqual(['a'])
  })

  it('refuses text past its limit', async () => {
    const { field } = await render({ maxLength: 5 })
    await act(async () => typeInto(field, 'abc'))
    await act(async () => typeInto(field, 'abcdefgh'))
    expect(typedText(field)).toBe('abc')
  })

  it('counts as typing for page shortcuts, and leaves the placeholder out of its text', async () => {
    const { field } = await render()
    expect(isTyping(field)).toBe(true)
    expect(typedText(field)).toBe('')
    expect(field.textContent).toContain('Write a note')
  })

  it('cannot be edited while disabled', async () => {
    const { field } = await render({ disabled: true })
    expect(field.getAttribute('contenteditable')).toBe('false')
    expect(document.querySelector('.md-editor')?.classList.contains('disabled')).toBe(true)
  })
})
