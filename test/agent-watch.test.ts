import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession } from '../src/shared/types.ts'
import type { AgentProvider } from '../src/server/agent-provider.ts'
import { checkAgents, startAgentWatch } from '../src/server/agent-watch.ts'
import { openDatabase, type DashboardDb } from '../src/server/db.ts'

function session(agentId: string, patch: Partial<AgentSession> = {}): AgentSession {
  const now = new Date().toISOString()
  return {
    provider: 't3',
    agentId,
    runId: `${agentId}-run`,
    kind: 'tour',
    prompt: null,
    status: 'running',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: now,
    updatedAt: now,
    ...patch,
  }
}

function providers(read: AgentProvider['read']): Record<AgentProvider['id'], AgentProvider> {
  const one = (id: AgentProvider['id']): AgentProvider => ({
    id,
    health: async () => ({ state: 'ready', detail: null }),
    start: async () => session('new'),
    read,
  })
  return { t3: one('t3'), cursor: one('cursor'), inspect: one('inspect'), orca: one('orca') }
}

let dir = ''
function open(): DashboardDb {
  dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-agent-watch-'))
  const db = openDatabase(path.join(dir, 'dash.sqlite'))
  db.watchRepo('acme/app')
  return db
}
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

function statusOf(db: DashboardDb, agentId: string) {
  return db.agentSessions().find(({ session }) => session.agentId === agentId)?.session.status
}

describe('checking agents', () => {
  it('reads only running sessions on selected repositories when asked for active ones', async () => {
    const db = open()
    db.saveAgentSession('acme/app#1', session('running', { provider: 'orca' }))
    db.saveAgentSession('acme/app#2', session('done', { status: 'finished', result: 'Done.' }))
    db.saveAgentSession('acme/other#3', session('elsewhere', { provider: 'cursor' }))
    const read = vi.fn(async (current: AgentSession) => ({ ...current, status: 'finished' as const }))
    await checkAgents(db, providers(read), true)
    expect(read.mock.calls.map(([current]) => current.agentId)).toEqual(['running'])
    expect(statusOf(db, 'running')).toBe('finished')
  })

  it('reads recent ended sessions too on a full check', async () => {
    const db = open()
    db.saveAgentSession('acme/app#1', session('running'))
    db.saveAgentSession('acme/app#2', session('done', { status: 'finished', result: 'Done.' }))
    const read = vi.fn(async (current: AgentSession) => current)
    await checkAgents(db, providers(read))
    expect(read.mock.calls.map(([current]) => current.agentId).sort()).toEqual(['done', 'running'])
  })

  it('lets one check finish before the next reads, so an older read cannot land last', async () => {
    const db = open()
    db.saveAgentSession('acme/app#1', session('a'))
    let release = () => {}
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    const order: string[] = []
    const first = checkAgents(
      db,
      providers(async (current) => {
        order.push('first started')
        await slow
        order.push('first done')
        return { ...current, status: 'running' }
      }),
      true,
    )
    const second = checkAgents(
      db,
      providers(async (current) => {
        order.push('second started')
        return { ...current, status: 'finished' }
      }),
      true,
    )
    await Promise.resolve()
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first started', 'first done', 'second started'])
    expect(statusOf(db, 'a')).toBe('finished')
  })

  it('reads running agents every few seconds once watching starts', async () => {
    vi.useFakeTimers()
    const db = open()
    db.saveAgentSession('acme/app#1', session('a', { provider: 'cursor' }))
    const read = vi.fn(async (current: AgentSession) => ({ ...current, status: 'finished' as const }))
    const stop = startAgentWatch(db, providers(read), 5_000)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(1)
    expect(statusOf(db, 'a')).toBe('finished')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(read).toHaveBeenCalledTimes(1)
    stop()
  })
})
