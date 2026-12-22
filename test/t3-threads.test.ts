import { describe, expect, it, vi } from 'vitest'
import { createT3Threads, liveThreads, READ_MS, RETRY_MS, STALE_MS } from '../src/server/t3-threads.ts'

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

describe('reading threads', () => {
  function reader(answer: (name: string, args: Record<string, unknown>) => unknown) {
    const clock = { now: 0 }
    const tool = vi.fn(async (name: string, args: Record<string, unknown>) => answer(name, args))
    const threads = createT3Threads(tool as never, () => clock.now)
    const calls = (name: string) => tool.mock.calls.filter(([called]) => called === name).length
    return { clock, threads, calls }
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
    const { clock, threads, calls } = reader((name) => {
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
    clock.now = STALE_MS
    expect(threads([null])).toEqual([])
    expect(calls('t3_thread_list')).toBe(2)
    clock.now = READ_MS + RETRY_MS
    threads([null])
    expect(calls('t3_thread_list')).toBe(3)
  })
})
