// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentsSummary } from '../src/shared/agents.ts'
import type { AgentSession, PullRequest } from '../src/shared/types.ts'
import { AgentProvider, type StartAgent } from '../src/web/agent-launch.tsx'
import type { AgentThread } from '../src/shared/agent-threads.ts'
import type { AgentsGroup } from '../src/web/agent-lines.ts'
import { agentItems, agentStatuses } from '../src/web/agents.tsx'
import { AgentsPage as Page } from '../src/web/agents-page.tsx'
import { api } from '../src/web/api.ts'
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
    repo: 'acme/app',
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
    const stopped = keepUnread({ ...before, stopped: before.threads }, { threads: [], stopped: [], machines: {}, unread: ['env'] }).stopped
    expect(stopped?.map((item) => item.threadId)).toEqual(['far'])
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

const connect = vi.fn()

/** The page with its open session kept, as the app keeps it. */
function AgentsPage(props: Omit<Parameters<typeof Page>[0], 'open' | 'onOpen' | 'onConnect'>) {
  const [open, setOpen] = useState<string | null>(null)
  return <Page {...props} open={open} onOpen={setOpen} onConnect={connect} />
}

describe('agents page', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  function show(prs: PullRequest[], threads: AgentThread[] = [], group: AgentsGroup = 'state', stopped: AgentThread[] = []) {
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const running = { threads, stopped, machines: { local: 'This Mac', env: 'devbox-ada' }, unread: [] }
    act(() => root!.render(<AgentsPage items={agentItems(prs)} running={running} group={group} />))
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
    expect([...host.querySelectorAll('h2')].map((head) => head.textContent)).toEqual(['Needs you1', 'Running1', 'Idle2'])
    expect(host.querySelector('.agent-pull')?.textContent).toBe('app #2')
  })

  it('opens a line to its pull request, and its prompt when the conversation cannot be read', async () => {
    vi.spyOn(api, 'agentSession').mockRejectedValue(new Error('No key'))
    const host = show([pull(4, [session({ kind: 'prompt', prompt: 'Tidy the imports' })])])
    expect(host.querySelector('.session-desk')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect(host.querySelector('.agent-prompt')?.textContent).toBe('Tidy the imports')
    expect(host.querySelector<HTMLAnchorElement>('.session-head a')?.textContent).toBe('app #4')
  })

  it('lists the threads started in T3 Code, with their machine, pull requests and link', async () => {
    vi.spyOn(api, 'agentSession').mockResolvedValue({ items: [], earlier: null, ended: null, waiting: false, asks: null })
    const host = show(
      [pull(1, [session({ agentId: 'cloud' })])],
      [
        thread({ environmentId: 'env', place: 'devbox-ada', status: 'waiting', pulls: [{ repo: 'acme/app', number: 9 }] }),
        thread({ threadId: 'thread-2', title: 'Watch the build', place: 'This Mac', status: 'paused' }),
      ],
    )
    expect([...host.querySelectorAll('h2')].map((head) => head.textContent)).toEqual(['Needs you1', 'Running1', 'Idle1'])
    expect([...host.querySelectorAll('.agent-where')].map((where) => where.textContent)).toEqual(['devbox-ada', 'Cloud', 'This Mac'])
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect([...host.querySelectorAll<HTMLAnchorElement>('.session-head a')].map((link) => link.href)).toEqual([
      'https://github.com/acme/app/pull/9',
      'https://app.t3.codes/threads/home/thread-1',
    ])
  })

  it('lists Claude Code open on a machine, with nothing to open it by', () => {
    const host = show([], [thread({ provider: 'claude', place: 'devbox-ada', status: 'paused', url: null })])
    expect(host.querySelector('.agent-where')?.textContent).toBe('devbox-ada')
    expect(host.querySelector('.agent-card')?.textContent).toContain('Runs inClaude Code')
    expect(host.querySelector('.agent-card p')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect(host.querySelector('.session-log')?.textContent).toBe('This conversation is in its terminal on devbox-ada.')
    expect(host.querySelector('.agent-links')?.childElementCount).toBe(0)
  })

  it('reads, messages and stops a Codex session open on this machine, and not one elsewhere', async () => {
    const read = vi.spyOn(api, 'agentSession').mockResolvedValue({
      items: [{ id: 'a', at: 0, type: 'agent', text: 'Looking', cut: false }],
      earlier: null,
      ended: null,
      waiting: false,
      asks: null,
    })
    const open = async (patch: Partial<AgentThread>) => {
      const host = show([], [thread({ provider: 'codex', url: null, place: 'Ada', ...patch })])
      await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
      const shown = [host.querySelector('.session-log')?.textContent, host.querySelector('.agent-links')?.textContent, !!host.querySelector('.session-talk')]
      act(() => root!.unmount())
      host.remove()
      return shown
    }
    expect(await open({ here: false })).toEqual(['This conversation is in its terminal on Ada.', '', false])
    expect(read).not.toHaveBeenCalled()
    expect(await open({ here: true })).toEqual(['LookingWorking', 'Stop', true])
    // Between turns there is nothing to stop.
    expect(await open({ here: true, status: 'paused' })).toEqual(['Looking', '', true])
  })

  it('says how long a cloud session took and what it cost, on its own line and on one started here', () => {
    const flaky = thread({ provider: 'inspect', threadId: 'flaky', title: 'Flaky tests', status: 'finished', tookMs: 14 * 60_000, costUsd: 1.36 })
    const host = show(
      [pull(1, [session({ provider: 'inspect', agentId: 'mine', status: 'finished' })])],
      [flaky, thread({ provider: 'inspect', threadId: 'mine', status: 'finished', tookMs: 60_000, costUsd: 0.5 })],
    )
    const told = Object.fromEntries(
      [...host.querySelectorAll('.agent-line')].map((row) => [row.querySelector('.agent-open')?.textContent, row.querySelector('.agent-card')?.textContent]),
    )
    expect(told).toEqual({ 'CI failure': 'Runs inInspectTook1mCost$0.50', 'Flaky tests': 'Runs inInspectTook14mCost$1.36' })
  })

  it('lists a thread PR Dash started once, as its session', () => {
    const host = show([pull(1, [session({ provider: 't3', agentId: 'mine', status: 'waiting' })])], [thread({ threadId: 'mine', status: 'paused' })])
    expect(host.querySelectorAll('.agent-open')).toHaveLength(1)
    expect(host.querySelector('h2')?.textContent).toBe('Idle1')
  })

  it('says what each is doing or asks, and how many tokens it used', () => {
    const tokens = [{ model: 'claude-opus-5-6', input: 1000, cacheWrite: 0, cacheRead: 1_000_000, output: 2000 }]
    const host = show(
      [],
      [
        thread({ activity: { note: 'Nearly there', doing: 'Running `npm test`' }, tokens }),
        thread({ threadId: 'asks', status: 'waiting', activity: { note: 'Keep the old name?', doing: null } }),
      ],
    )
    expect([...host.querySelectorAll('.agent-says')].map((says) => says.textContent)).toEqual(['Keep the old name?'])
    expect([...host.querySelectorAll('.agent-now')].map((now) => now.textContent)).toEqual(['Running npm test'])
    expect(host.querySelectorAll('.agent-card')[1]?.textContent).toContain('Tokens1M')
  })

  it('says when one goes cold only once it is soon, but always when that is what the page is sorted by', () => {
    const cache = (minutes: number) => ({ at: Date.now(), until: Date.now() + minutes * 60_000 + 1000, tokens: 1000 })
    const threads = [thread({ threadId: 'soon', status: 'paused', cache: cache(8) }), thread({ threadId: 'later', status: 'paused', cache: cache(40) })]
    const told = (group: AgentsGroup) => [...show([], threads, group).querySelectorAll('.agent-cold')].map((cold) => cold.textContent)
    expect(told('state')).toEqual(['Cold in8m'])
    act(() => root?.unmount())
    expect(told('cold')).toEqual(['Cold in8m1k', 'Cold in40m1k'])
  })

  it('shows a few of the idle ones until it is asked for the rest', () => {
    const threads = Array.from({ length: 8 }, (_, index) => thread({ threadId: `idle-${index}`, status: 'paused' }))
    const host = show([], threads)
    expect(host.querySelector('h2')?.textContent).toBe('Idle8')
    expect(host.querySelectorAll('.agent-line')).toHaveLength(5)
    const more = host.querySelector<HTMLButtonElement>('.agents-more')!
    expect(more.textContent).toBe('Show 3 more')
    act(() => more.click())
    expect(host.querySelectorAll('.agent-line')).toHaveLength(8)
    expect(host.querySelector('.agents-more')).toBeNull()
  })

  it('groups by machine or pull request, with what has neither last', () => {
    const threads = [
      thread({ threadId: 'a', place: null, status: 'waiting' }),
      thread({ threadId: 'b', place: 'This Mac', pulls: [{ repo: 'acme/app', number: 4 }] }),
      thread({ threadId: 'c', place: 'devbox-ada', status: 'waiting' }),
    ]
    const heads = (group: AgentsGroup) => [...show([pull(4, [])], threads, group).querySelectorAll('h2')].map((head) => head.textContent)
    expect(heads('machine')).toEqual(['devbox-ada1', 'This Mac1', 'Machine not known1'])
    act(() => root?.unmount())
    expect(heads('pull')).toEqual(['app #41', 'No pull request2'])
  })

  it('puts T3 Code threads that stopped under Recent, last to stop first, by machine or pull request, and with the idle ones by state', async () => {
    const ended = (threadId: string, hours: number, patch: Partial<AgentThread> = {}) =>
      thread({ threadId, title: threadId, status: 'finished', createdAt: '2026-10-20T10:00:00Z', tookMs: hours * 60 * 60_000, ...patch })
    const stopped = [
      ended('first', 1, { status: 'failed', place: 'devbox-ada' }),
      ended('last', 2, { activity: { note: 'All done.', doing: null } }),
      ended('bc-1', 3, { provider: 'cursor' }),
    ]
    for (const group of ['machine', 'pull', 'state'] as const) {
      const host = show([pull(1, [session({})])], [], group, stopped)
      expect([...host.querySelectorAll('h2')].at(-1)?.textContent).toBe(group === 'state' ? 'Idle2' : 'Recent2')
      const recent = [...host.querySelectorAll(`[data-group="${group === 'state' ? 'idle' : 'recent'}"]`)]
      expect(recent.map((line) => line.querySelector('.agent-open')?.textContent)).toEqual(['last', 'first'])
      expect(recent[0]?.querySelector('.agent-card p')?.textContent).toBe('All done.')
      if (group !== 'state') act(() => root?.unmount())
    }
    // Once it has started again, the page says so before the list does.
    const talk = { items: [], earlier: null, ended: 'finished' as const, waiting: false, asks: null }
    const read = vi.spyOn(api, 'agentSession').mockResolvedValue(talk)
    const host = document.body.lastElementChild!
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.agent-open')].find((open) => open.textContent === 'last')!.click())
    expect(host.querySelector('.session-head .agent-dot')?.className).toContain('finished')
    read.mockResolvedValue({ ...talk, ended: null })
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(host.querySelector('.session-head .agent-dot')?.className).toContain('running')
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
    vi.spyOn(api, 'agentSession').mockRejectedValue(new Error('T3 Code is not connected'))
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect(host.querySelector('.session-error')?.textContent).toBe('T3 Code is not connected')
    expect(host.querySelector('.agent-prompt')?.textContent).toBe('Tidy the imports')
    const button = host.querySelector<HTMLButtonElement>('.agent-links button')!
    expect(button.textContent).toBe('Try again with Inspect')
    await act(async () => button.click())
    expect(start).toHaveBeenCalledWith('acme/app#4', { kind: 'prompt', prompt: 'Tidy the imports' }, 'inspect')
  })

  it('shows a conversation with its steps folded, reads further back, and keeps it when the thread ends', async () => {
    const read = vi.spyOn(api, 'agentSession').mockImplementation(async (_session, before) =>
      before === undefined
        ? {
            items: [
              { id: 'b', at: 5, type: 'user', text: 'Read both', cut: false },
              { id: 'c', at: 6, type: 'step', kind: 'run', text: 'Running `npm test`' },
              { id: 'd', at: 7, type: 'step', kind: 'edit', text: 'Editing `a.ts`' },
              { id: 'e', at: 8, type: 'agent', text: 'Both are read.', cut: true },
            ],
            earlier: 5,
            ended: 'failed',
            waiting: false,
            asks: null,
          }
        : { items: [{ id: 'a', at: 0, type: 'user', text: 'Import it', cut: false }], earlier: null, ended: null, waiting: false, asks: null },
    )
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const draw = (threads: AgentThread[]) => <AgentsPage items={[]} running={{ threads, machines: {}, unread: [] }} />
    act(() => root!.render(draw([thread({ environmentId: 'env' })])))
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect(read).toHaveBeenCalledWith({ provider: 't3', threadId: 'thread-1', environmentId: 'env' })
    expect(host.querySelector('.session-steps summary')?.textContent).toBe('Ran 1 command, edited 1 time')
    expect(host.querySelector('.session-reply')?.textContent).toContain('The rest is too long')
    // So short a stretch has the one before it read without being asked.
    expect(read).toHaveBeenLastCalledWith({ provider: 't3', threadId: 'thread-1', environmentId: 'env' }, 5)
    expect([...host.querySelectorAll('.session-said')].map((said) => said.textContent)).toEqual(['Import it', 'Read both'])
    expect(host.querySelector('.session-earlier')).toBeNull()
    await act(async () => root!.render(draw([])))
    expect(host.querySelector('.session-head .agent-dot')?.className).toContain('failed')
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(host.querySelector('.session-desk')).toBeNull()
  })

  it('answers what a thread asks, once each question has an answer, and offers Settings when PR Dash has too little access', async () => {
    const asks = {
      requestId: 'r',
      questions: [{ id: 'c', header: 'Colour', question: 'Which colour?', options: ['Red', 'Blue'].map((label) => ({ label, description: '' })) }],
    }
    vi.spyOn(api, 'agentSession').mockResolvedValue({ items: [], earlier: null, ended: null, waiting: true, asks })
    const refused = Object.assign(new Error('Too little access'), { body: { code: 'T3_ACCESS' } })
    const answer = vi.spyOn(api, 'answerSession').mockRejectedValueOnce(refused).mockResolvedValue({ sent: true })
    const host = show([], [thread({ environmentId: 'env' })])
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect(host.querySelector('.session-head .agent-dot')?.className).toContain('waiting')
    const send = host.querySelector<HTMLButtonElement>('.session-asks button[type=submit]')!
    expect(send.disabled).toBe(true)
    act(() => host.querySelectorAll<HTMLInputElement>('.session-option input')[1]!.click())
    await act(async () => send.click())
    expect(host.querySelector('.launch-error')?.textContent).toBe('Too little access')
    act(() => host.querySelector<HTMLButtonElement>('.session-asks .ghost')!.click())
    expect(connect).toHaveBeenCalledOnce()
    await act(async () => send.click())
    expect(answer).toHaveBeenLastCalledWith({ provider: 't3', threadId: 'thread-1', environmentId: 'env' }, 'r', { c: 'Blue' })
    expect(send.disabled).toBe(true)
  })

  it('reads and messages a session in the cloud as it does one in T3 Code', async () => {
    const talk = { items: [{ id: 'a', at: 0, type: 'agent' as const, text: 'All done.', cut: false }], earlier: null, waiting: false, asks: null }
    const read = vi.spyOn(api, 'agentSession').mockResolvedValue({ ...talk, ended: 'finished' })
    const host = show([], [thread({ provider: 'inspect', status: 'finished' })])
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect(read).toHaveBeenCalledWith({ provider: 'inspect', threadId: 'thread-1', environmentId: null })
    expect(host.querySelector('.session-reply')?.textContent).toBe('All done.')
    expect(host.querySelector('.session-talk')).not.toBeNull()
  })

  it('shows the images of a session on this machine, and the words for one that is gone or elsewhere', async () => {
    const text = 'Here it is: ![The page](/tmp/page.png)'
    const items = [{ id: 'a', at: 0, type: 'agent' as const, text, cut: false }]
    vi.spyOn(api, 'agentSession').mockResolvedValue({ items, earlier: null, ended: 'finished', waiting: false, asks: null })
    const host = show([], [thread({})])
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    const image = host.querySelector<HTMLImageElement>('.session-reply img')!
    expect(image.getAttribute('src')).toBe('/api/agents/session/image?provider=t3&thread=thread-1&src=%2Ftmp%2Fpage.png')
    act(() => void image.dispatchEvent(new Event('error')))
    expect(host.querySelector('.session-reply')?.textContent).toBe('Here it is: The page')
    act(() => root?.unmount())
    const elsewhere = show([], [thread({ environmentId: 'env' })])
    await act(async () => elsewhere.querySelector<HTMLButtonElement>('.agent-open')!.click())
    expect(elsewhere.querySelector('.session-reply img')).toBeNull()
  })

  it('stops a session, and shows it stopped before the list does', async () => {
    const going = { items: [], earlier: null, ended: null, waiting: false, asks: null }
    const read = vi.spyOn(api, 'agentSession').mockResolvedValue(going)
    const stop = vi.spyOn(api, 'stopSession').mockResolvedValue({ stopped: true })
    const host = show([], [thread({ environmentId: 'env' })])
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-open')!.click())
    const button = host.querySelector<HTMLButtonElement>('.session-head .agent-links button')!
    expect(button.textContent).toBe('Stop')
    read.mockResolvedValue({ ...going, ended: 'cancelled' })
    await act(async () => button.click())
    expect(stop).toHaveBeenCalledWith({ provider: 't3', threadId: 'thread-1', environmentId: 'env' })
    expect(host.querySelector('.session-head .agent-dot')?.className).toContain('cancelled')
    expect(host.querySelector('.session-head .agent-links button')).toBeNull()
  })

  it('says how to start one when there are none', () => {
    expect(show([pull(1, [])]).querySelector('h2')?.textContent).toBe('No agents yet')
  })

  it('has an address of its own', () => {
    const opened = withLocation(loadPreferences(), '?view=agents')
    expect(opened.page).toBe('agents')
    expect(locationSearch(opened)).toBe('?view=agents')
    const session = locationSearch({ ...opened, agentsSession: 't3:env:thread 1' })
    expect(withLocation(loadPreferences(), session).agentsSession).toBe('t3:env:thread 1')
    expect(withLocation(loadPreferences(), '?view=agents').agentsSession).toBeNull()
  })
})
