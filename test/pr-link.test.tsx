// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OpenReviewContext, PrLink, type PrLinkHost, PrLinksProvider, pullKeyOf } from '../src/web/pr-links.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const url = 'https://github.com/acme/app/pull/7'

describe('pullKeyOf', () => {
  it('reads the key from a pull request link, with or without a comment on the end', () => {
    expect(pullKeyOf(url)).toBe('acme/app#7')
    expect(pullKeyOf(`${url}#discussion_r42`)).toBe('acme/app#7')
    expect(pullKeyOf(`${url}/files`)).toBe('acme/app#7')
    expect(pullKeyOf('https://github.com/acme/app/issues/7')).toBeNull()
    expect(pullKeyOf('https://app.graphite.com/github/pr/acme/app/7')).toBeNull()
  })
})

describe('PrLink', () => {
  let host: HTMLDivElement
  let root: Root
  const open = vi.fn()
  const left = vi.fn()

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    open.mockReset()
    left.mockReset()
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function render(linkHost: PrLinkHost, reviewKey?: string, shown: string | null = null) {
    act(() =>
      root.render(
        <PrLinksProvider host={linkHost}>
          <OpenReviewContext.Provider value={{ open, shown, close: () => {} }}>
            <PrLink url={url} reviewKey={reviewKey} onOpen={left}>
              Ship it
            </PrLink>
          </OpenReviewContext.Provider>
        </PrLinksProvider>,
      ),
    )
    return host.querySelector('a')!
  }

  function click(link: HTMLAnchorElement, init: MouseEventInit = {}) {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })
    act(() => {
      link.dispatchEvent(event)
    })
    return event
  }

  it('opens the review page on a plain click, and lets its drawer close', () => {
    const link = render('dash')
    expect(link.getAttribute('href')).toBe(url)
    expect(click(link).defaultPrevented).toBe(true)
    expect(open).toHaveBeenCalledWith('acme/app#7', undefined)
    expect(left).toHaveBeenCalled()
  })

  it('opens the pull request it is told to, as a stack opens the first one waiting', () => {
    click(render('dash', 'acme/app#5'))
    expect(open).toHaveBeenCalledWith('acme/app#5', undefined)
  })

  it('goes to GitHub from the review page for the pull request already on it', () => {
    expect(click(render('dash', undefined, 'acme/app#7')).defaultPrevented).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  it('leaves a new-tab click to the browser', () => {
    const link = render('dash')
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(click(link, init).defaultPrevented).toBe(false)
    }
    expect(open).not.toHaveBeenCalled()
  })

  it('opens on GitHub or Graphite when one of those is chosen', () => {
    const link = render('graphite')
    expect(link.getAttribute('href')).toBe('https://app.graphite.com/github/pr/acme/app/7')
    expect(click(link).defaultPrevented).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })
})
