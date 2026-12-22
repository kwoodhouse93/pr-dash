import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentThread } from '../src/shared/agent-threads.ts'
import { agentThreads } from '../src/server/agent-threads.ts'
import { CLOUD_READ_MS, CLOUD_RETRY_MS, CLOUD_STALE_MS, createCloudSessions } from '../src/server/cloud-sessions.ts'
import { createCloudTokens } from '../src/server/cloud-tokens.ts'
import { recentCursorAgents } from '../src/server/cursor.ts'
import { recentInspectSessions } from '../src/server/inspect.ts'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const SINCE = Date.parse('2026-12-20T00:00:00Z')
let asked: string[] = []

function answer(routes: Record<string, unknown>) {
  asked = []
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url)
    return new Response(JSON.stringify(routes[url] ?? {}), { status: routes[url] ? 200 : 404 })
  })
}

beforeEach(() => {
  vi.stubEnv('INSPECT_API_KEY', 'key')
  vi.stubEnv('CURSOR_API_KEY', 'key')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Inspect sessions', () => {
  it('lists the ones going and the ones that ended lately, with their time, cost and pull requests', async () => {
    const at = { created_at: '2026-12-21T10:00:00Z', finished_at: '2026-12-21T10:08:00Z' }
    answer({
      'https://app.inspect.com/api/v2/sessions?limit=100': {
        data: [
          {
            id: 'a',
            title: 'Fix it',
            status: 'finished',
            ...at,
            total_cost: 0.63,
            pull_requests: [{ url: 'https://github.com/acme/web/pull/4' }, { url: 'https://github.com/acme/web/pull/3', merged_at: at.finished_at }],
          },
          { id: 'b', title: null, status: 'running', created_at: '2026-11-01T10:00:00Z', finished_at: null, total_cost: null },
          { id: 'c', status: 'finished', created_at: '2026-12-01T10:00:00Z', finished_at: '2026-12-01T11:00:00Z' },
        ],
      },
      'https://app.inspect.com/api/v2/sessions/a': {
        data: {
          model: { id: 'claude-opus-5-5' },
          total_input_tokens: 1000,
          total_cache_read_tokens: 900,
          total_cache_write_tokens: 60,
          total_output_tokens: 7,
        },
      },
    })
    const found = await recentInspectSessions(SINCE)
    expect(found.map((item) => [item.threadId, item.title, item.status, item.tookMs, item.costUsd])).toEqual([
      ['a', 'Fix it', 'finished', 8 * 60_000, 0.63],
      ['b', 'Inspect session', 'running', null, null],
    ])
    expect(found[0]?.pulls).toEqual([{ repo: 'acme/web', number: 4 }])
    // The cached ones are counted among those that went in, and are not counted twice here.
    expect(found[0]?.tokens).toEqual([{ model: 'claude-opus-5-5', input: 40, cacheRead: 900, cacheWrite: 60, output: 7 }])
    expect(found[1]?.tokens).toBeUndefined()
  })
})

describe('Grok Build agents', () => {
  const api = 'https://api.cursor.com/v1/agents'
  const agent = (id: string, updatedAt: string, status = 'IDLE') => ({
    id,
    name: id,
    status,
    createdAt: '2026-10-01T10:00:00Z',
    updatedAt,
    latestRunId: `run-${id}`,
  })

  it('goes by when the latest run was, not when the agent changed, and reads an ended run once', async () => {
    answer({
      [`${api}?limit=50&includeArchived=false`]: {
        items: [
          agent('new', '2026-12-21T12:00:00Z'),
          agent('touched', '2026-12-21T12:00:00Z'),
          agent('old', '2026-11-01T12:00:00Z'),
          agent('busy', '2026-12-21T12:00:00Z', 'ACTIVE'),
        ],
      },
      [`${api}/new/runs/run-new`]: {
        id: 'run-new',
        status: 'ERROR',
        createdAt: '2026-12-21T11:00:00Z',
        durationMs: 10_000,
        git: { branches: [{ prUrl: 'https://github.com/acme/web/pull/9' }, {}] },
      },
      [`${api}/touched/runs/run-touched`]: { id: 'run-touched', status: 'FINISHED', createdAt: '2026-10-01T11:00:00Z', durationMs: 10_000 },
      [`${api}/new/usage`]: { totalUsage: { inputTokens: 5, outputTokens: 2, cacheWriteTokens: 0, cacheReadTokens: 80 } },
      [`${api}/busy/runs/run-busy`]: { id: 'run-busy', status: 'RUNNING', createdAt: '2026-12-21T11:59:00Z' },
    })
    const found = await recentCursorAgents(SINCE)
    expect(found.map((item) => [item.threadId, item.status, item.tookMs, item.createdAt])).toEqual([
      ['new', 'failed', 10_000, '2026-12-21T11:00:00Z'],
      ['busy', 'running', null, '2026-12-21T11:59:00Z'],
    ])
    expect(found[0]?.pulls).toEqual([{ repo: 'acme/web', number: 9 }])
    expect(found.map((item) => item.tokens)).toEqual([[{ model: '', input: 5, cacheRead: 80, cacheWrite: 0, output: 2 }], undefined])
    expect(asked.some((url) => url.includes('/old/'))).toBe(false)
    asked = []
    await recentCursorAgents(SINCE)
    expect(asked.filter((url) => url.includes('/runs/'))).toEqual([`${api}/busy/runs/run-busy`])
  })
})

describe('what a cloud session has used', () => {
  it('is read until a while after it has ended, then kept, and not lost to a failed read', async () => {
    const minute = 60_000
    let now = 10 * minute
    let output = 1
    const read = vi.fn(async () => ({ model: 'm', input: 0, cacheRead: 0, cacheWrite: 0, output }))
    const tokens = createCloudTokens(read, () => now)
    const used = async (endedAt: number | null) => (await tokens.of('a', endedAt))?.[0]?.output
    expect(await used(null)).toBe(1)
    output = 2
    expect(await used(10 * minute)).toBe(2)
    read.mockRejectedValueOnce(new Error('down'))
    expect(await used(10 * minute)).toBe(2)
    now = 13 * minute
    output = 3
    expect(await used(10 * minute)).toBe(3)
    output = 4
    expect(await used(10 * minute)).toBe(3)
    // It was started again.
    expect(await used(null)).toBe(4)
    tokens.keep([])
    output = 0
    expect(await used(10 * minute)).toBeUndefined()
  })
})

describe('reading the cloud providers', () => {
  const session = { provider: 'inspect', threadId: 'a' } as AgentThread

  it('reads lazily, keeps the last answer for a while, and waits longer after a failure', async () => {
    const clock = { now: 0 }
    let down = false
    const list = vi.fn(async () => {
      if (down) throw new Error('down')
      return [session]
    })
    const cloud = createCloudSessions({ inspect: list }, () => clock.now)
    expect(cloud.recent(['inspect'])).toEqual([])
    expect(cloud.unread(['inspect'])).toEqual(['inspect'])
    await settle()
    expect(cloud.recent(['inspect'])).toEqual([session])
    expect(cloud.unread(['inspect'])).toEqual([])
    down = true
    clock.now = CLOUD_READ_MS
    cloud.recent(['inspect'])
    await settle()
    clock.now += CLOUD_RETRY_MS - 1
    expect(cloud.recent(['inspect'])).toEqual([session])
    expect(list).toHaveBeenCalledTimes(2)
    clock.now = CLOUD_STALE_MS
    expect(cloud.recent(['inspect'])).toEqual([])
  })

  it('asks no provider that is switched off', () => {
    const recent = vi.fn(() => [])
    agentThreads({ cloud: { recent, unread: () => [] } }, {}, [], { defaultProvider: 't3', repos: {}, disabledProviders: ['cursor'] })
    expect(recent).toHaveBeenCalledWith(['inspect'])
  })
})
