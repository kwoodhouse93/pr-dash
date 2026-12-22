// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentsSummary } from '../src/shared/agents.ts'
import type { AgentSession, PullRequest } from '../src/shared/types.ts'
import { AgentProvider, type StartAgent } from '../src/web/agent-launch.tsx'
import type { AgentThread } from '../src/shared/agent-threads.ts'
import { agentItems, agentStatuses, AgentsPage } from '../src/web/agents.tsx'
import { keepUnread } from '../src/web/use-agent-threads.ts'
import { loadPreferences, locationSearch, withLocation } from '../src/web/prefs.ts'
import { pullRequest } from './support/pull.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function session(patch: Partial<AgentSession>): AgentSession {
  return {
    agentId: 'bc-1',
    provider: 'cursor',
    environmentId: null,
    url: null,
    unreachableSince: null,
    runId: 'run-1',
    kind: 'ci',
    prompt: null,
    status: 'running',
    result: null,
    branch: null,
    createdAt: '2026-10-20T12:00:00Z',
    updatedAt: '2026-10-20T12:00:00Z',
    ...patch,
  }
}

function pull(number: number, agentSessions: AgentSession[]): PullRequest {
  return {
    ...pullRequest(number),
    key: `acme/app#${number}`,
    number,
    title: `Pull ${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    agentSessions,
  }
}

describe('agents summary', () => {
  it('counts the agents at work and the ones waiting for an answer', () => {
    expect(agentsSummary(['creating', 'running', 'waiting', 'finished', 'failed'])).toEqual({
      running: 2,
      waiting: 1,
      label: 'Agents: 2 running, 1 waiting for you',
    })
    expect(agentsSummary(['finished'])).toEqual({ running: 0, waiting: 0, label: 'Agents' })
  })
})

function thread(patch: Partial<AgentThread>): AgentThread {
  return {
    threadId: 'thread-1',
    provider: 't3',
    environmentId: null,
    place: null,
    title: 'Import the ledger',
    status: 'running',
    pulls: [],
    url: 'https://app.t3.codes/threads/home/thread-1',
    createdAt: '2026-10-20T12:00:00Z',
    tookMs: null,
    costUsd: null,
    ...patch,
  }
}

describe('threads started in T3 Code', () => {
  it('keeps what was known of an environment that has not answered yet', () => {
    const before = { threads: [thread({ threadId: 'far', environmentId: 'env' }), thread({ threadId: 'old' })], machines: {}, unread: [] }
    const next = keepUnread(before, { threads: [thread({ threadId: 'new' })], machines: {}, unread: ['env'] })
    expect(next.threads.map((item) => item.threadId)).toEqual(['new', 'far'])
    expect(keepUnread(before, { threads: [], machines: {}, unread: [] }).threads).toEqual([])
  })

  it('counts them once each, and one between turns as neither running nor waiting', () => {
    const own = agentItems([pull(1, [session({ provider: 't3', agentId: 'mine', status: 'waiting' })])])
    const statuses = agentStatuses(own, [
      thread({ threadId: 'mine', status: 'paused' }),
      thread({ threadId: 'other' }),
      thread({ threadId: 'asks', status: 'waiting' }),
    ])
    expect(statuses).toEqual(['paused', 'running', 'waiting'])
    expect(agentsSummary(statuses)).toMatchObject({ running: 1, waiting: 1 })
  })
})

describe('agents page', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  function show(prs: PullRequest[], threads: AgentThread[] = []) {
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const running = { threads, machines: { local: 'This Mac', env: 'devbox-ada' }, unread: [] }
    act(() => root!.render(<AgentsPage items={agentItems(prs)} running={running} />))
    return host
  }

  it('lists a pull request found in both lists once, newest first', () => {
    const first = pull(1, [session({ agentId: 'a', createdAt: '2026-10-20T12:00:00Z' })])
    const second = pull(2, [session({ agentId: 'b', createdAt: '2026-10-21T12:00:00Z' })])
    expect(agentItems([first, second, first]).map((item) => item.session.agentId)).toEqual(['b', 'a'])
  })

  it('puts the agents that wait for an answer above the ones at work, and the rest below', () => {
    const host = show([
      pull(1, [session({ agentId: 'done', status: 'finished' }), session({ agentId: 'busy', status: 'running' })]),
      pull(2, [session({ agentId: 'asks', status: 'waiting' }), session({ agentId: 'broke', status: 'failed' })]),
    ])
    expect([...host.querySelectorAll('h2')].map((head) => head.textContent)).toEqual(['Waiting for you1', 'Running1', 'Failed1', 'Finished1'])
    expect(host.querySelector('.agent-title')?.textContent).toContain('#2')
  })

  it('opens a line to its prompt and its pull request', () => {
    const host = show([pull(4, [session({ kind: 'prompt', prompt: 'Tidy the imports' })])])
    expect(host.querySelector('.agent-detail')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('.agent-row')!.click())
    expect(host.querySelector('.agent-prompt')?.textContent).toBe('Tidy the imports')
    expect(host.querySelector<HTMLAnchorElement>('.agent-detail a')?.textContent).toBe('#4 Pull 4')
  })

  it('lists the threads started in T3 Code, with their machine, pull requests and link', () => {
    const host = show(
      [pull(1, [session({ agentId: 'cloud' })])],
      [
        thread({ environmentId: 'env', place: 'devbox-ada', status: 'waiting', pulls: [{ repo: 'acme/app', number: 9 }] }),
        thread({ threadId: 'thread-2', title: 'Watch the build', place: 'This Mac', status: 'paused' }),
      ],
    )
    expect([...host.querySelectorAll('h2')].map((head) => head.textContent)).toEqual(['Waiting for you1', 'Running1', 'Between turns1'])
    expect([...host.querySelectorAll('.agent-age')].map((age) => age.textContent?.split(' · ')[0])).toEqual(['devbox-ada', 'Cloud', 'This Mac'])
    act(() => host.querySelector<HTMLButtonElement>('.agent-row')!.click())
    expect([...host.querySelectorAll<HTMLAnchorElement>('.agent-detail a')].map((link) => link.href)).toEqual([
      'https://github.com/acme/app/pull/9',
      'https://app.t3.codes/threads/home/thread-1',
    ])
  })

  it('lists Claude Code open on a machine, with nothing to open it by', () => {
    const host = show([], [thread({ provider: 'claude', place: 'devbox-ada', status: 'paused', url: null })])
    expect(host.querySelector('.agent-gist')?.textContent).toBe('Claude Code')
    act(() => host.querySelector<HTMLButtonElement>('.agent-row')!.click())
    expect(host.querySelector('.agent-detail')?.textContent).toContain('Claude Code has finished its turn and is still open.')
    expect(host.querySelector('.agent-links')).toBeNull()
  })

  it('says how long a cloud session took and what it cost, on its own line and on one started here', () => {
    const flaky = thread({ provider: 'inspect', threadId: 'flaky', title: 'Flaky tests', status: 'finished', tookMs: 14 * 60_000, costUsd: 1.36 })
    const host = show(
      [pull(1, [session({ provider: 'inspect', agentId: 'mine', status: 'finished' })])],
      [flaky, thread({ provider: 'inspect', threadId: 'mine', status: 'finished', tookMs: 60_000, costUsd: 0.5 })],
    )
    const rows = [...host.querySelectorAll<HTMLButtonElement>('.agent-row')]
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.textContent?.includes('Flaky'))?.querySelector('.agent-gist')?.textContent).toBe('Inspect · 14m · $1.36')
    act(() => rows.find((row) => row.textContent?.includes('#1'))!.click())
    expect(host.querySelector('.agent-detail')?.textContent).toContain('It finished 1m after it started. Cost so far: $0.50.')
  })

  it('lists a thread PR Dash started once, as its session', () => {
    const host = show([pull(1, [session({ provider: 't3', agentId: 'mine', status: 'waiting' })])], [thread({ threadId: 'mine', status: 'paused' })])
    expect(host.querySelectorAll('.agent-row')).toHaveLength(1)
    expect(host.querySelector('.agent-title')?.textContent).toBe('#1 · CI failure · Between turns')
  })

  it('tries a failed run again with the chosen fallback', async () => {
    const start = vi.fn<StartAgent>().mockResolvedValue({ url: null })
    vi.spyOn(window, 'open').mockReturnValue(null)
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const failed = session({ provider: 't3', kind: 'prompt', prompt: 'Tidy the imports', status: 'failed' })
    act(() =>
      root!.render(
        <AgentProvider start={start} routing={{ defaultProvider: 't3', fallbackProvider: 'inspect', repos: {} }}>
          <AgentsPage items={agentItems([pull(4, [failed])])} />
        </AgentProvider>,
      ),
    )
    act(() => host.querySelector<HTMLButtonElement>('.agent-row')!.click())
    const button = host.querySelector<HTMLButtonElement>('.agent-links button')!
    expect(button.textContent).toBe('Try again with Inspect')
    await act(async () => button.click())
    expect(start).toHaveBeenCalledWith('acme/app#4', { kind: 'prompt', prompt: 'Tidy the imports' }, 'inspect')
    vi.restoreAllMocks()
  })

  it('says how to start one when there are none', () => {
    expect(show([pull(1, [])]).querySelector('h2')?.textContent).toBe('No agents yet')
  })

  it('has an address of its own', () => {
    const opened = withLocation(loadPreferences(), '?view=agents')
    expect(opened.page).toBe('agents')
    expect(locationSearch(opened)).toBe('?view=agents')
  })
})
