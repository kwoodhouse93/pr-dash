// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { machines as demoMachines } from '../src/demo/data.ts'
import { NO_THREADS, type AgentThread } from '../src/shared/agent-threads.ts'
import { CommandBox } from '../src/web/command-box.tsx'
import { OpenReviewContext } from '../src/web/pr-links.tsx'
import { loadPreferences } from '../src/web/prefs.ts'
import { ON_A_MAC } from '../src/web/typing.ts'
import { pullRequest } from './support/pull.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const waitingThread: AgentThread = {
  provider: 't3',
  threadId: 'th-1',
  environmentId: null,
  place: 'Mac',
  title: 'Tidy the seeds',
  status: 'waiting',
  pulls: [],
  url: null,
  createdAt: '2026-10-20T12:00:00Z',
  tookMs: null,
  costUsd: null,
}

describe('the command box', () => {
  let root: Root | null = null
  const on = { open: vi.fn(), close: vi.fn(), go: vi.fn(), setting: vi.fn(), shortcuts: vi.fn() }

  beforeEach(() => {
    localStorage.clear()
    for (const call of Object.values(on)) call.mockReset()
    Element.prototype.scrollIntoView = () => {}
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  function render(over: Partial<ComponentProps<typeof CommandBox>> = {}) {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    act(() =>
      root!.render(
        <OpenReviewContext.Provider value={{ open: on.open, shown: null, close: on.close }}>
          <input className="elsewhere" />
          <CommandBox
            prefs={loadPreferences()}
            mine={[
              pullRequest(1, { title: 'Quiet one' }),
              pullRequest(2, { title: 'Answer me', awaitingYouCount: 1, linearIssues: [{ identifier: 'ENG-77' } as never] }),
            ]}
            review={[pullRequest(3, { title: 'Look at me', reviewPending: true })]}
            agents={[]}
            threads={NO_THREADS}
            repos={['initech/frontend']}
            machines={null}
            releases={false}
            wantedTab={null}
            onGo={on.go}
            onSetting={on.setting}
            onShortcuts={on.shortcuts}
            {...over}
          />
        </OpenReviewContext.Provider>,
      ),
    )
  }

  function key(name: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
    act(() => {
      ;(document.activeElement ?? document.body).dispatchEvent(event)
    })
    return event
  }
  const toggle = () => key('k', ON_A_MAC ? { metaKey: true } : { ctrlKey: true })
  const field = () => document.querySelector<HTMLInputElement>('.command-box input')
  function type(text: string) {
    act(() => {
      const input = field()!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const labels = () => [...document.querySelectorAll('.command-label')].map((label) => label.textContent)
  const groups = () => [...document.querySelectorAll('.command-group')].map((group) => group.textContent)
  function picked() {
    const option = document.querySelector('[role="option"][aria-selected="true"]')
    expect(field()!.getAttribute('aria-activedescendant')).toBe(option?.id)
    return option?.querySelector('.command-label')?.textContent
  }

  it('opens while typing in a field, and closes again with focus back in it', () => {
    render()
    const elsewhere = document.querySelector<HTMLInputElement>('.elsewhere')!
    elsewhere.focus()
    expect(toggle().defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(field())
    toggle()
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
    toggle()
    key('Escape')
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
  })

  it('does not open over another dialog, but does over the review page', () => {
    render()
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('aria-modal', 'true')
    toggle()
    expect(field()).toBeNull()
    dialog.className = 'dv-page'
    toggle()
    expect(field()).not.toBeNull()
  })

  it('keeps its keys from the page under it', () => {
    render()
    const heard = vi.fn()
    window.addEventListener('keydown', heard, true)
    toggle()
    heard.mockClear()
    key('j')
    key('Escape')
    expect(heard).not.toHaveBeenCalled()
    window.removeEventListener('keydown', heard, true)
  })

  it('starts with what waits on you, then the pages', () => {
    render({ threads: { ...NO_THREADS, threads: [waitingThread] } })
    toggle()
    expect(groups()).toEqual(['Waiting on you', 'Go to'])
    expect(labels()).toEqual([
      'Answer me',
      'Look at me',
      'Tidy the seeds',
      'My PRs',
      'Review',
      'Activity',
      'Agents',
      'Merge queue',
      'Settings',
      'Keyboard shortcuts',
    ])
    key('ArrowDown')
    key('ArrowDown')
    key('Enter')
    expect(on.go).toHaveBeenCalledWith({ page: 'agents', agentsView: 'now', agentsSession: 't3::th-1' })
  })

  it('goes to Machines once one is added', () => {
    render({ machines: demoMachines() })
    toggle()
    type('machines')
    expect(labels()[0]).toBe('Machines')
    key('Enter')
    expect(on.go).toHaveBeenCalledWith({ page: 'machines' })
  })

  it('lists Releases only once trains are set up', () => {
    render({ releases: true })
    toggle()
    expect(labels()).toContain('Releases')
  })

  it('moves with the arrows, round the ends, and goes to the page picked', () => {
    render({ mine: [], review: [] })
    toggle()
    expect(picked()).toBe('My PRs')
    key('ArrowUp')
    expect(picked()).toBe('Keyboard shortcuts')
    key('ArrowDown')
    key('ArrowDown')
    expect(picked()).toBe('Review')
    key('Enter')
    expect(on.go).toHaveBeenCalledWith({ page: 'review' })
    // The review page would cover the page gone to.
    expect(on.close).toHaveBeenCalled()
    expect(field()).toBeNull()
  })

  it('finds a pull request by number, issue or title and opens it on the review page', () => {
    render()
    toggle()
    for (const typed of ['#2', 'eng-77', 'answer']) {
      type(typed)
      expect(picked()).toBe('Answer me')
    }
    key('Enter')
    expect(on.open).toHaveBeenCalledWith('initech/frontend#2')
  })

  it('opens a pull request on the host chosen in Settings', () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    render({ prefs: { ...loadPreferences(), prLinks: 'graphite' } })
    toggle()
    type('answer')
    key('Enter')
    expect(on.open).not.toHaveBeenCalled()
    expect(opened.mock.calls[0]![0]).toContain('app.graphite.com')
  })

  it('goes to a setting found by another word for it, with the mouse', () => {
    render()
    toggle()
    type('dark mode')
    expect(groups()).toEqual(['Settings'])
    act(() => document.querySelector<HTMLElement>('[role="option"]')!.click())
    expect(on.go).toHaveBeenCalledWith({ page: 'settings', settingsTab: 'appearance' })
    expect(on.setting.mock.calls[0]![0]).toMatchObject({ title: 'Theme', find: 'Theme' })
  })

  it('says when nothing matches, and Enter then does nothing', () => {
    render()
    toggle()
    type('zzz')
    expect(document.querySelector('.command-none')!.textContent).toBe('Nothing matches “zzz”.')
    key('ArrowDown')
    key('Enter')
    expect(field()).not.toBeNull()
  })

  it('closes on a press outside it', () => {
    render()
    toggle()
    act(() => {
      document.querySelector('.command-back')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    expect(field()).toBeNull()
  })
})
