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

  it('draws both sources of a picture, a task box and an alert title', () => {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const picture =
      '<picture><source media="(prefers-color-scheme: dark)" srcset="https://x.dev/dark.svg"><img src="https://x.dev/light.svg" width="16" height="16" alt=""></picture> Major'
    act(() => root!.render(<Markdown text={`${picture}\n\n- [x] Fixed\n\n> [!WARNING]\n> Careful`} />))
    expect([...document.querySelectorAll('img.md-img')].map((node) => [node.className, node.getAttribute('src'), node.getAttribute('width')])).toEqual([
      ['md-img md-img-dark', 'https://x.dev/dark.svg', '16'],
      ['md-img md-img-light', 'https://x.dev/light.svg', '16'],
    ])
    expect(document.querySelector<HTMLInputElement>('li input.md-check')?.checked).toBe(true)
    expect(document.querySelector('blockquote.md-alert-warning .md-alert-title')?.textContent).toBe('Warning')
    expect(document.body.textContent).not.toContain('<')
  })

  it('plays an attached video through the server, and falls back to its link if it will not load', () => {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    const src = 'https://github.com/user-attachments/assets/d88d0ef2-9a09-48c0-8d22-61ec576c0ad6'
    act(() => root!.render(<Markdown text={src} />))
    const video = document.querySelector('video.md-video')!
    expect(video.getAttribute('src')).toBe(`/api/attachment?url=${encodeURIComponent(src)}`)
    expect(video.hasAttribute('controls')).toBe(true)
    act(() => video.dispatchEvent(new Event('error')))
    expect(document.querySelector('video')).toBeNull()
    expect(document.querySelector('a')?.getAttribute('href')).toBe(src)
  })
})
