// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bringForward, followDesktopWindow, inSight, onSight, reportFrame } from '../src/web/desktop-window.ts'
import { OpenReviewContext, useOpenFromFrame } from '../src/web/pr-links.tsx'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const shell = { frame: vi.fn(), front: vi.fn() }
const page = window as { prDashShell?: typeof shell }
const cover = (covered: boolean) => window.dispatchEvent(new CustomEvent('pr-dash:covered', { detail: covered }))

describe('the dashboard in the desktop app, with a tab laid over it', () => {
  let stop: () => void

  beforeEach(() => {
    page.prDashShell = shell
    stop = followDesktopWindow()
  })

  afterEach(() => {
    stop()
    delete page.prDashShell
    document.body.replaceChildren()
    vi.clearAllMocks()
  })

  it('is out of sight while a tab covers it, and says when that changes', () => {
    const heard = vi.fn()
    const stopWatching = onSight(heard)
    expect(inSight()).toBe(true)
    cover(true)
    expect(inSight()).toBe(false)
    expect(document.documentElement.hasAttribute('data-covered')).toBe(true)
    cover(true)
    expect(heard).toHaveBeenCalledTimes(1)
    cover(false)
    expect(inSight()).toBe(true)
    expect(heard).toHaveBeenCalledTimes(2)
    stopWatching()
    cover(true)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('keeps its shortcuts quiet only while covered', () => {
    const shortcut = vi.fn()
    window.addEventListener('keydown', shortcut)
    const press = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }))
    cover(true)
    press()
    expect(shortcut).not.toHaveBeenCalled()
    cover(false)
    press()
    expect(shortcut).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', shortcut)
  })

  it('asks to come forward only when a tab is in front', () => {
    bringForward()
    expect(shell.front).not.toHaveBeenCalled()
    cover(true)
    bringForward()
    expect(shell.front).toHaveBeenCalledTimes(1)
  })

  it('says what room the rail and status bar take', () => {
    reportFrame()()
    expect(shell.frame).not.toHaveBeenCalled()
    for (const [name, size, value] of [
      ['page-rail', 'offsetWidth', 48],
      ['status-bar', 'offsetHeight', 30],
    ] as const) {
      const node = document.body.appendChild(document.createElement('div'))
      node.className = name
      Object.defineProperty(node, size, { value })
    }
    reportFrame()()
    expect(shell.frame).toHaveBeenCalledWith(48, 30)
  })

  it('closes a review left open when a page is chosen from the rail', () => {
    const close = vi.fn()
    const onPage = vi.fn()
    function Rail() {
      const open = useOpenFromFrame(onPage)
      return <button type="button" onClick={() => open('queue')} />
    }
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    act(() =>
      root.render(
        <OpenReviewContext.Provider value={{ open: () => {}, shown: 'initech/web#1', close }}>
          <Rail />
        </OpenReviewContext.Provider>,
      ),
    )
    cover(true)
    act(() => host.querySelector('button')!.click())
    expect(close).toHaveBeenCalledTimes(1)
    expect(onPage).toHaveBeenCalledWith('queue')
    expect(shell.front).toHaveBeenCalledTimes(1)
    act(() => root.unmount())
  })
})
