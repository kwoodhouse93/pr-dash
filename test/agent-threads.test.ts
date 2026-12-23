import { describe, expect, it } from 'vitest'
import { agentThreads } from '../src/server/agent-threads.ts'
import type { T3LiveThread } from '../src/server/t3-threads.ts'
import type { MachineListing } from '../src/shared/machine-list.ts'

const machine = (over: Partial<MachineListing>) => ({ host: false, stationUrl: null, ...over }) as MachineListing

describe('threads for the Agents page', () => {
  it('asks every known environment, names its machine, and opens a thread where that machine answers', () => {
    const threads: T3LiveThread[] = [
      {
        threadId: 'a',
        environmentId: 'env-1',
        title: 'A',
        status: 'working',
        pulls: [],
        worktree: '/w/a',
        url: 'https://app.t3.codes/threads/env-1/a',
        createdAt: '2026-12-22T09:00:00Z',
      },
    ]
    const asked: (string | null)[][] = []
    const going = (environments: (string | null)[]) => {
      asked.push(environments)
      return threads
    }
    const answer = agentThreads(
      { t3: { going, stopped: () => [], unread: () => [null], listed: (environments) => environments } },
      { 'env-1': 'https://devbox-ada.example.net', 'env-2': 'https://spare.example.net' },
      [machine({ id: 'local', name: 'This Mac', host: true }), machine({ id: 'devbox-ada', name: 'Ada', stationUrl: 'https://devbox-ada.example.net:7311' })],
    )
    expect(asked).toEqual([[null, 'env-1', 'env-2']])
    expect(answer.machines).toEqual({ local: 'This Mac', 'env-1': 'Ada', 'env-2': 'spare' })
    expect(answer.unread).toEqual(['local'])
    expect(answer.threads[0]?.url).toBe('https://devbox-ada.example.net/threads/env-1/a')
    expect(answer.threads[0]).not.toHaveProperty('worktree')
    expect(answer.threads[0]?.place).toBe('Ada')
  })

  it('lists what is open in a terminal on a machine, one between turns as paused', () => {
    const session = {
      harness: 'claude' as const,
      id: 's1',
      title: 'Fix the build',
      status: 'idle' as const,
      worktree: '/w/a',
      branch: null,
      startedAt: 0,
      viaT3: false,
    }
    const answer = agentThreads({ open: new Map([['devbox-ada', [session, { ...session, harness: 'codex' as const, id: 's2' }]]]) }, {}, [
      machine({ id: 'devbox-ada', name: 'Ada' }),
    ])
    expect(answer.threads).toMatchObject([
      { provider: 'claude', threadId: 's1', place: 'Ada', status: 'paused', url: null, createdAt: '1970-01-01T00:00:00.000Z' },
      { provider: 'codex', threadId: 's2', here: false },
    ])
    const here = agentThreads({ open: new Map([['local', [{ ...session, harness: 'codex' as const }]]]) }, {}, [machine({ id: 'local', host: true })])
    expect(here.threads[0]?.here).toBe(true)
  })
})
