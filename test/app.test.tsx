// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueueSnapshot } from '../src/shared/queue.ts'
import { SYNC_CANCELLED, type SyncStatus } from '../src/shared/sync.ts'
import type { TrainsSnapshot } from '../src/shared/trains.ts'
import type { Snapshot } from '../src/shared/types.ts'
import { FakeEventSource } from './support/event-source.ts'
import { pullRequest } from './support/pull.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const server = vi.hoisted(() => ({
  snapshot: vi.fn(),
  refresh: vi.fn(),
  feedback: vi.fn(),
  mergeQueue: vi.fn(),
  status: vi.fn(),
  activity: vi.fn(),
  agentChecks: vi.fn(),
  trains: vi.fn(),
  keptTrains: vi.fn(async () => null),
  machines: vi.fn(),
  agentThreads: vi.fn(),
  pull: vi.fn(),
  pullDiff: vi.fn(),
  pullFeedback: vi.fn(),
}))

vi.mock('../src/web/api.ts', async (original) => ({
  ...(await original<typeof import('../src/web/api.ts')>()),
  api: server,
}))

const { App } = await import('../src/web/App.tsx')

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    viewer: 'ada',
    syncedAt: null,
    mineSyncedAt: null,
    reviewSyncedAt: null,
    repos: ['initech/frontend'],
    pullRequests: [pullRequest(1)],
    reviewPullRequests: [],
    departed: [],
    initiatives: [],
    linearConfigured: false,
    warning: null,
    ...over,
  }
}

const idle: SyncStatus = {
  running: false,
  message: 'Idle',
  completed: 0,
  total: 0,
  activity: null,
  queue: [],
  history: [],
  graphql: { paused: false, limit: null, remaining: null, resetAt: null, message: null, windows: [] },
  spending: [],
  rules: [],
}

async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
  })
}

describe('the dashboard', () => {
  let root: Root | null = null

  beforeEach(() => {
    localStorage.clear()
    FakeEventSource.made = []
    vi.stubGlobal('EventSource', FakeEventSource)
    for (const call of Object.values(server)) call.mockReset()
    server.mergeQueue.mockResolvedValue({ entries: [], history: [] } satisfies QueueSnapshot)
    server.status.mockResolvedValue(idle)
    server.trains.mockResolvedValue({ source: null, lines: [], shipping: [], readAt: null, error: null } satisfies TrainsSnapshot)
    server.activity.mockRejectedValue(new Error('not asked for'))
    server.machines.mockResolvedValue({ machines: [] })
    server.agentThreads.mockResolvedValue({ threads: [], machines: {}, unread: [] })
    // The providers never answer here, so the Settings button has nothing to say.
    server.agentChecks.mockReturnValue(new Promise(() => {}))
    server.feedback.mockImplementation(async () => ({ snapshot: snapshot({ mineSyncedAt: new Date().toISOString() }), pending: 0, paused: false }))
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    // The app writes its page to the address, which outlives a test.
    history.replaceState(null, '', '/')
  })

  async function open() {
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root!.render(<App />))
    await settle()
    return host
  }

  it('shows the saved list, then asks for a refresh and shows what comes back', async () => {
    server.snapshot.mockResolvedValue(snapshot())
    server.refresh.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString(), pullRequests: [pullRequest(1), pullRequest(2)] }))
    server.feedback.mockResolvedValue({
      snapshot: snapshot({ mineSyncedAt: new Date().toISOString(), pullRequests: [pullRequest(1), pullRequest(2)] }),
      pending: 0,
      paused: false,
    })
    const host = await open()
    expect(server.refresh).toHaveBeenCalledWith('mine', false, false)
    expect([...host.querySelectorAll('tr[data-row]')].map((row) => row.getAttribute('data-row'))).toEqual(['initech/frontend#2', 'initech/frontend#1'])
  })

  it('does not ask for a refresh of a list the server is following, however old it is, until Refresh is pressed', async () => {
    const followed = snapshot({ mineSyncedAt: '2026-10-21T00:00:00Z', live: ['mine'] })
    server.snapshot.mockResolvedValue(followed)
    server.refresh.mockResolvedValue(followed)
    const host = await open()
    expect(server.refresh).not.toHaveBeenCalled()
    const button = host.querySelector<HTMLButtonElement>('.refresh-tool')!
    expect(button.title).toBe('Refresh. Up to date with GitHub')
    expect(button.querySelector('.pip')?.className).toBe('pip fresh')
    await act(async () => button.click())
    expect(server.refresh).toHaveBeenCalledWith('mine', false, true)
  })

  /** Goes to a step the page left in the history, as the browser's Back and Forward do. */
  async function travel(state: unknown, search: string) {
    history.replaceState(state, '', `/${search}`)
    await act(async () => window.dispatchEvent(new PopStateEvent('popstate', { state })))
    await settle()
  }

  it('leaves a step in the history for each page and review, and goes back to them', async () => {
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString() }))
    server.pullDiff.mockResolvedValue({ files: [], filesTruncated: false, headSha: 'abc' })
    server.pullFeedback.mockReturnValue(new Promise(() => {}))
    const push = vi.spyOn(history, 'pushState')
    const host = await open()
    expect(push).not.toHaveBeenCalled()
    const page = (name: string) => act(async () => host.querySelector<HTMLButtonElement>(`.page-btn[title^="${name}"]`)!.click())

    await act(async () => host.querySelector<HTMLElement>('tr[data-row] a[href$="/pull/1"]')!.click())
    await settle()
    expect(document.querySelector('.dv-page')).not.toBeNull()
    expect(location.search).toBe('?pull=initech%2Ffrontend%231')
    const reviewing = history.state

    await page('Merge queue')
    expect(document.querySelector('.dv-page')).toBeNull()
    expect(location.search).toBe('?view=queue')
    expect(push).toHaveBeenCalledTimes(2)
    await page('Merge queue')
    expect(push).toHaveBeenCalledTimes(2)

    await travel(reviewing, '?pull=initech%2Ffrontend%231')
    expect(document.querySelector('.dv-page')).not.toBeNull()
    expect(host.querySelector('.page-btn[aria-current]')?.getAttribute('title')).toBe('My PRs')
    expect(push).toHaveBeenCalledTimes(2)
    push.mockRestore()
  })

  it('opens the review its address names once the lists are known', async () => {
    history.replaceState(null, '', '/?pull=initech%2Ffrontend%231')
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString() }))
    server.pullDiff.mockResolvedValue({ files: [], filesTruncated: false, headSha: 'abc' })
    server.pullFeedback.mockReturnValue(new Promise(() => {}))
    await open()
    expect(document.querySelector('.dv-page')).not.toBeNull()
    expect(server.pull).not.toHaveBeenCalled()
  })

  it('writes over the step of a review that cannot be opened, so back does not try it again', async () => {
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString() }))
    server.pull.mockRejectedValue(new Error('Not found'))
    await open()
    const push = vi.spyOn(history, 'pushState')
    await travel({ place: { page: 'mine', side: null, session: null, review: 'acme/gone#9' } }, '?pull=acme%2Fgone%239')
    expect(server.pull).toHaveBeenCalledTimes(1)
    expect(push).not.toHaveBeenCalled()
    expect(location.search).toBe('')
    push.mockRestore()
  })

  it('opens a page from its slot in the status bar', async () => {
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString() }))
    const host = await open()
    const slot = host.querySelector<HTMLButtonElement>('.status-slot[aria-label^="Merge queue"]')!
    expect(slot.title).toBe('Merge queue empty')
    await act(async () => slot.click())
    expect(slot.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('.queue-page')).not.toBeNull()
  })

  it('shows a change as soon as the server says there is one', async () => {
    const followed = snapshot({ live: ['mine'] })
    server.snapshot.mockResolvedValue(followed)
    const host = await open()
    server.snapshot.mockResolvedValue({ ...followed, pullRequests: [pullRequest(1), pullRequest(2)] })
    await act(async () => FakeEventSource.last.say({ snapshot: 'b', queue: 'a' }))
    await settle()
    expect(host.querySelectorAll('tr[data-row]')).toHaveLength(2)
  })

  it('reads a change again when a click superseded the read of it', async () => {
    const followed = snapshot({ live: ['mine'] })
    server.snapshot.mockResolvedValue(followed)
    const host = await open()
    let answer = (_: Snapshot) => {}
    server.snapshot.mockReturnValueOnce(new Promise<Snapshot>((resolve) => (answer = resolve)))
    await act(async () => FakeEventSource.last.say({ snapshot: 'b', queue: 'a' }))
    server.refresh.mockRejectedValue(Object.assign(new Error('Sync cancelled'), { body: { code: SYNC_CANCELLED } }))
    await act(async () => host.querySelector<HTMLButtonElement>('.refresh-tool')!.click())
    server.snapshot.mockResolvedValue({ ...followed, pullRequests: [pullRequest(1), pullRequest(2)] })
    await act(async () => answer(followed))
    await settle()
    expect(host.querySelectorAll('tr[data-row]')).toHaveLength(2)
  })

  it('counts what was done today on every page, and opens its side of Activity from the count', async () => {
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString() }))
    const run = (id: string, at: Date) => ({
      id,
      key: 'initech/frontend#1',
      repo: 'initech/frontend',
      repoName: 'frontend',
      number: 1,
      url: 'https://github.com/initech/frontend/pull/1',
      kind: 'ci',
      provider: 't3',
      environmentId: null,
      status: 'finished',
      at: at.toISOString(),
      changedAt: at.toISOString(),
    })
    const yesterday = new Date(new Date().setHours(0, 0, 0, 0) - 1000)
    server.activity.mockResolvedValue({ merged: [], reviewed: [], agents: [run('old', yesterday), run('a', new Date()), run('b', new Date())] })
    const host = await open()
    const count = () => host.querySelector<HTMLButtonElement>('.tally button[aria-label="Agent activity"]')!
    expect(count().textContent).toBe('2 agents')
    expect(host.querySelector('.tally button[aria-label="Pull request activity"]')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('.page-rail [aria-label^="Merge queue"]')!.click())
    expect(count().textContent).toBe('2 agents')
    await act(async () => count().click())
    expect(host.querySelector('.act-page [aria-label="Activity of"] [aria-pressed="true"]')?.textContent).toBe('Agents')
  })

  it('goes between pages on the rail, and marks Review while a pull request there waits on you', async () => {
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString(), reviewPullRequests: [pullRequest(3, { reviewPending: true })] }))
    const host = await open()
    const at = (name: string) => host.querySelector<HTMLButtonElement>(`.page-rail [aria-label^="${name}"]`)!
    expect(at('My PRs').getAttribute('aria-current')).toBe('page')
    expect(at('Review').getAttribute('aria-label')).toBe('Review · 1 waiting for you')
    expect(at('Review').querySelector('.page-dot')).not.toBeNull()
    expect(at('Agents').querySelector('.page-dot')).toBeNull()
    await act(async () => at('Merge queue').click())
    expect(at('Merge queue').getAttribute('aria-current')).toBe('page')
    expect(host.querySelector('.top h1')?.textContent).toBe('Merge queue')
  })

  it('names the pages on the rail when its edge is double-clicked, and hides them the same way', async () => {
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString() }))
    const host = await open()
    const named = () => host.querySelector('.page-rail')!.hasAttribute('data-names')
    const doubleClick = () => act(async () => host.querySelector('.rail-edge')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(named()).toBe(false)
    await doubleClick()
    expect(named()).toBe(true)
    await doubleClick()
    expect(named()).toBe(false)
  })

  it("follows a drag of the rail's edge, and settles at the nearer width when let go", async () => {
    server.snapshot.mockResolvedValue(snapshot({ mineSyncedAt: new Date().toISOString() }))
    const host = await open()
    const rail = host.querySelector<HTMLElement>('.page-rail')!
    const edge = host.querySelector<HTMLElement>('.rail-edge')!
    edge.setPointerCapture = () => {}
    const send = (type: string, clientX: number) => act(async () => edge.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId: 1 })))
    const drag = async (from: number, to: number) => {
      await send('pointerdown', from)
      await send('pointermove', to)
      const during = rail.style.width
      await send('lostpointercapture', to)
      expect(rail.style.width).toBe('')
      return [during, rail.hasAttribute('data-names')]
    }
    expect(await drag(46, 48)).toEqual(['', false])
    expect(await drag(46, 76)).toEqual(['78px', false])
    expect(await drag(46, 400)).toEqual(['164px', true])
    expect(await drag(162, 142)).toEqual(['144px', true])
    expect(await drag(162, 0)).toEqual(['48px', false])
  })

  it('does not ask GitHub for anything until a repository is chosen', async () => {
    server.snapshot.mockResolvedValue(snapshot({ repos: [], pullRequests: [] }))
    const host = await open()
    expect(server.refresh).not.toHaveBeenCalled()
    expect(host.textContent).toContain('No repositories selected')
  })

  it('says nothing when a refresh was cancelled, and says so when one failed', async () => {
    server.snapshot.mockResolvedValue(snapshot())
    server.refresh.mockRejectedValue(Object.assign(new Error('Sync cancelled'), { body: { code: SYNC_CANCELLED } }))
    const host = await open()
    expect(document.body.textContent).not.toContain('Refresh failed')
    expect(host.querySelectorAll('tr[data-row]')).toHaveLength(1)
    act(() => root?.unmount())
    document.body.innerHTML = ''

    server.refresh.mockRejectedValue(new Error('GitHub is down'))
    await open()
    expect(document.body.textContent).toContain('GitHub is down')
  })
})
