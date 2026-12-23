import { describe, expect, it, vi } from 'vitest'
import { createT3Threads, liveThreads, LOOKED_MS, READ_MS, RETRY_MS, STALE_MS, STOPPED_KEPT_MS, STOPPED_READ_MS } from '../src/server/t3-threads.ts'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('live threads', () => {
  it('tells waiting for you from waiting for something else, and keeps open pull requests', () => {
    const pullRequests = [
      { repository: 'initech/api', number: 1, state: 'merged' },
      { repository: 'initech/api', number: 2, state: 'open' },
    ]
    const found = liveThreads(
      [
        { threadId: 'a', title: 'A', status: 'running', pullRequests },
        { threadId: 'b', title: 'B', status: 'waiting', waitingForInput: true },
        { threadId: 'c', title: 'C', status: 'waiting', waitingForInput: false },
        { threadId: 'd', title: 'D', status: 'running', relationshipToParent: 'subagent' },
        { threadId: 'e', title: 'E', status: 'completed' },
      ],
      null,
    )
    expect(found.map((thread) => [thread.threadId, thread.status])).toEqual([
      ['a', 'working'],
      ['b', 'waiting'],
      ['c', 'paused'],
    ])
    expect(found[0]?.pulls).toEqual([{ repo: 'initech/api', number: 2 }])
  })
})

describe('where a thread opens', () => {
  const page = (environmentId: string | null, link?: string) => liveThreads([{ threadId: 'mcp:1', status: 'running', link }], environmentId)[0]?.url

  it("is its environment's page, or the web link T3 Code gives for one on this machine", () => {
    expect(page('env')).toBe('https://app.t3.codes/threads/env/mcp%3A1')
    expect(page(null, 'https://app.t3.codes/threads/home-env/mcp%3A1')).toBe('https://app.t3.codes/threads/home-env/mcp%3A1')
    expect(page(null, '[Fix a thing](t3-thread://v2/home-env/mcp:1)')).toBeNull()
    expect(page(null)).toBeNull()
  })
})

describe('reading threads', () => {
  function reader(answer: (name: string, args: Record<string, unknown>) => unknown) {
    const clock = { now: 0 }
    const tool = vi.fn(async (name: string, args: Record<string, unknown>) => answer(name, args))
    const { going: threads, stopped, unread, listed } = createT3Threads(tool as never, () => clock.now)
    const calls = (name: string) => tool.mock.calls.filter(([called]) => called === name).length
    return { clock, threads, stopped, unread, listed, calls }
  }

  it('answers with what it knows, and reads each worktree once', async () => {
    const { clock, threads, calls } = reader((name) =>
      name === 't3_thread_list' ? { threads: [{ threadId: 'a', title: 'A', status: 'running' }] } : { thread: { worktreePath: '/w/a' } },
    )
    expect(threads(['env'])).toEqual([])
    await settle()
    expect(threads(['env'])).toMatchObject([{ threadId: 'a', environmentId: 'env', worktree: '/w/a' }])
    expect(calls('t3_thread_list')).toBe(1)
    clock.now = READ_MS
    threads(['env'])
    await settle()
    expect(calls('t3_thread_list')).toBe(2)
    expect(calls('t3_thread_read')).toBe(1)
  })

  it('gives the threads that stopped lately by when they last did something, and only once someone looks', async () => {
    const at = (ms: number) => new Date(ms).toISOString()
    const day = 24 * 60 * 60_000
    const changed: Record<string, number> = { asked: 9 * day, tidied: 8.9 * day, old: 8.8 * day, far: 1 * day }
    const did: Record<string, number> = { asked: 8 * day, tidied: 8.5 * day, old: 2 * day }
    const row = (threadId: string, over = {}) => ({
      threadId,
      title: threadId,
      status: 'completed',
      latestRunId: 'r',
      updatedAt: at(changed[threadId]!),
      ...over,
    })
    const { clock, threads, stopped, calls } = reader((name, args) => {
      if (name === 't3_thread_read') {
        const id = String(args.threadId)
        return {
          thread: { branch: `feat/${id}`, worktreePath: `/w/${id}` },
          items: [
            { type: 'assistant_message', runId: 'r', position: 1, text: `Did ${id}.`, updatedAt: at(did[id]!) },
            { type: 'checkpoint', runId: null, position: 2, updatedAt: at(changed[id]!) },
          ],
        }
      }
      if ((args.statuses as string[]).includes('running')) return { threads: [] }
      if (args.cursor === 1) return { threads: [row('tidied', { status: 'interrupted', settled: true }), row('old'), row('far')], nextCursor: 2 }
      return { threads: [row('asked'), { ...row('asked'), threadId: 'never', latestRunId: null }], nextCursor: 1 }
    })
    clock.now = 9 * day
    threads(['env'])
    await settle()
    expect(calls('t3_thread_list')).toBe(1)
    clock.now += READ_MS
    threads(['env'], { activity: true })
    await settle()
    // The one read last ended first, one that only changed lately ended long ago, and pages past the third day are left.
    expect(stopped(['env']).map(({ threadId, status, endedAt }) => [threadId, status, endedAt])).toEqual([
      ['tidied', 'cancelled', at(8.5 * day)],
      ['asked', 'finished', at(8 * day)],
    ])
    expect(stopped(['env'])[0]).toMatchObject({ branch: 'feat/tidied', worktree: '/w/tidied', settled: true, activity: { note: 'Did tidied.' } })
    expect([calls('t3_thread_list'), calls('t3_thread_read')]).toEqual([4, 3])
    clock.now += STOPPED_READ_MS
    threads(['env'], { activity: true })
    await settle()
    // Nothing changed, so none is read again.
    expect([calls('t3_thread_list'), calls('t3_thread_read')]).toEqual([7, 3])
    expect(STOPPED_KEPT_MS).toBe(3 * day)
  })

  it('moves a thread that stops straight to the stopped ones, and back once it is going again', async () => {
    let going = true
    const { clock, threads, stopped } = reader((name, args) => {
      if (name === 't3_thread_read') return { thread: {}, items: [] }
      const live = (args.statuses as string[]).includes('running')
      return {
        threads: live === going ? [{ threadId: 'a', status: going ? 'running' : 'completed', latestRunId: 'r', updatedAt: new Date(0).toISOString() }] : [],
      }
    })
    const now = () => [threads([null], { activity: true }).length, stopped([null]).length]
    now()
    await settle()
    expect(now()).toEqual([1, 0])
    for (const [goes, seen] of [
      [false, [0, 1]],
      [true, [1, 0]],
    ] as const) {
      going = goes
      clock.now += READ_MS
      now()
      await settle()
      expect(now()).toEqual(seen)
    }
  })

  it('says which environments are still being read with nothing recent known', async () => {
    const { clock, threads, unread } = reader(() => ({ threads: [] }))
    threads([null, 'env'])
    expect(unread([null, 'env'])).toEqual([null, 'env'])
    await settle()
    expect(unread([null, 'env'])).toEqual([])
    clock.now = READ_MS
    threads(['env'])
    expect(unread(['env'])).toEqual([])
    await settle()
    clock.now = READ_MS + STALE_MS
    threads(['env'])
    expect(unread(['env'])).toEqual(['env'])
  })

  it('asks again for the worktree of a thread that was still being set up', async () => {
    let made = false
    const { clock, threads } = reader((name) =>
      name === 't3_thread_list' ? { threads: [{ threadId: 'a', status: made ? 'running' : 'preparing' }] } : { thread: { worktreePath: made ? '/w/a' : null } },
    )
    threads([null])
    await settle()
    expect(threads([null])[0]?.worktree).toBeNull()
    made = true
    clock.now = READ_MS
    threads([null])
    await settle()
    expect(threads([null])[0]?.worktree).toBe('/w/a')
  })

  it('keeps the last answer for a while when T3 Code stops answering, and waits longer to ask again', async () => {
    let up = true
    const { clock, threads, listed, calls } = reader((name) => {
      if (!up) throw new Error('T3 Code is not running.')
      return name === 't3_thread_list' ? { threads: [{ threadId: 'a', status: 'running' }] } : { thread: {} }
    })
    threads([null])
    await settle()
    up = false
    clock.now = READ_MS
    threads([null])
    await settle()
    clock.now = READ_MS + 1
    expect(threads([null])).toHaveLength(1)
    expect(listed([null, 'never-asked'])).toEqual([null, 'never-asked'])
    clock.now = STALE_MS
    expect(threads([null])).toEqual([])
    expect(listed([null])).toEqual([])
    expect(calls('t3_thread_list')).toBe(2)
    clock.now = READ_MS + RETRY_MS
    threads([null])
    expect(calls('t3_thread_list')).toBe(3)
  })

  it('reads what each thread is doing only while someone looks, and again only when it changed', async () => {
    let updatedAt = '1'
    const { clock, threads, calls } = reader((name) =>
      name === 't3_thread_list'
        ? { threads: [{ threadId: 'a', status: 'running', latestRunId: 'r', updatedAt }] }
        : { thread: { worktreePath: '/w/a', branch: 'feat/a' }, items: [{ type: 'command_execution', runId: 'r', text: '$ npm test' }] },
    )
    threads([null])
    await settle()
    expect(threads([null])[0]).toMatchObject({ branch: 'feat/a', activity: null })
    threads([null], { activity: true })
    await settle()
    expect(threads([null])[0]?.activity?.doing).toBe('Running `npm test`')
    expect(calls('t3_thread_read')).toBe(2)
    clock.now = READ_MS
    threads([null], { activity: true })
    await settle()
    expect(calls('t3_thread_read')).toBe(2)
    updatedAt = '2'
    clock.now = 2 * READ_MS
    threads([null], { activity: true })
    await settle()
    expect(calls('t3_thread_read')).toBe(3)
    updatedAt = '3'
    clock.now = 2 * READ_MS + LOOKED_MS
    threads([null])
    await settle()
    expect(calls('t3_thread_read')).toBe(3)
  })

  it('gives the question a thread waits on, and drops it once answered', async () => {
    let waiting = true
    const { clock, threads } = reader((name, args) => {
      if (name === 't3_pending_request') return args.action === 'list' ? { requestIds: ['q'] } : { questions: [{ question: 'Keep the old name?' }] }
      if (name === 't3_thread_read') return { thread: { worktreePath: '/w/a' }, items: [] }
      return { threads: [{ threadId: 'a', status: waiting ? 'waiting' : 'running', waitingForInput: waiting, updatedAt: String(waiting) }] }
    })
    threads([null], { activity: true })
    await settle()
    await settle()
    expect(threads([null], { activity: true })[0]?.activity?.note).toBe('Keep the old name?')
    waiting = false
    clock.now = READ_MS
    threads([null], { activity: true })
    await settle()
    expect(threads([null])[0]?.activity?.note ?? null).toBeNull()
  })
})
