// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { Markdown, MarkdownCommentsContext } from '../src/web/markdown.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const TEXT = '<!-- Describe the change -->\nAdds a [link](https://example.com) <!-- todo -->\n\n<!-- only a comment -->'

describe('markdown rendering', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  function draw(comments: boolean) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root!.render(
        <MarkdownCommentsContext.Provider value={comments}>
          <Markdown text={TEXT} className="extra" />
        </MarkdownCommentsContext.Provider>,
      ),
    )
    return host
  }

  it('hides HTML comments, as GitHub does', () => {
    const host = draw(false)
    expect(host.querySelector('.md.extra')).toBeTruthy()
    expect(host.textContent).toBe('Adds a link ')
    expect(host.querySelectorAll('p')).toHaveLength(1)
  })

  it('shows HTML comments faded when asked', () => {
    const host = draw(true)
    expect([...host.querySelectorAll('.md-comment')].map((node) => node.textContent)).toEqual([
      '<!-- Describe the change -->',
      '<!-- todo -->',
      '<!-- only a comment -->',
    ])
  })

  it('draws nothing for a description that is only comments', () => {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    act(() => root!.render(<Markdown text="<!-- template -->" />))
    expect(document.querySelector('.md')).toBeNull()
  })
})
