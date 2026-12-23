import { describe, expect, it } from 'vitest'
import { type AgentThread, sessionKey } from '../src/shared/agent-threads.ts'
import type { HistorySpan } from '../src/shared/history.ts'
import { agentLines, groupLines, timeOf } from '../src/web/agent-lines.ts'

const MINUTE = 60_000
const NOW = Date.parse('2026-12-22T12:00:00Z')

function line(patch: Partial<AgentThread>, spans: HistorySpan[] = []) {
  const thread: AgentThread = {
    threadId: 'a',
    provider: 't3',
    environmentId: null,
    place: 'This Mac',
    title: 'Import the ledger',
    status: 'running',
    pulls: [],
    url: null,
    createdAt: new Date(NOW - 60 * MINUTE).toISOString(),
    tookMs: null,
    costUsd: null,
    ...patch,
  }
  const recent = { [sessionKey(thread.provider, null, 'a')]: spans }
  return agentLines([], { threads: [thread], machines: {}, unread: [], recent }, NOW)[0]!
}
const span = (from: number, to: number, doing: HistorySpan['doing']): HistorySpan => ({ from: NOW - from * MINUTE, to: NOW - to * MINUTE, doing })

describe('the time on a line', () => {
  it('is how long it has done what it does now, of how long in all', () => {
    expect(timeOf(line({}, [span(60, 20, 'idle'), span(20, 1, 'working')]), NOW)).toMatchObject({ main: '20m', sub: 'of 1h 0m' })
  })

  it('is the whole time when it has only done one thing, or when nothing recent is known', () => {
    expect(timeOf(line({}, [span(59, 0, 'working')]), NOW)).toMatchObject({ main: '1h 0m', sub: null })
    expect(timeOf(line({}, [span(50, 30, 'working')]), NOW)).toMatchObject({ main: '1h 0m', sub: null })
    expect(timeOf(line({}), NOW)).toMatchObject({ main: '1h 0m', sub: null })
  })

  it('counts a wait from before PR Dash was closed, but not work', () => {
    expect(timeOf(line({ status: 'waiting' }, [span(40, 30, 'waiting'), span(10, 0, 'waiting')]), NOW).main).toBe('40m')
    expect(timeOf(line({}, [span(40, 30, 'working'), span(10, 0, 'working')]), NOW).main).toBe('10m')
  })

  it('is how long it took once it has ended', () => {
    expect(timeOf(line({ provider: 'inspect', place: 'Cloud', status: 'finished', tookMs: 14 * MINUTE }), NOW).main).toBe('14m')
  })
})

describe('what a line has been doing', () => {
  it('carries on to now, and turns to what its status says before the history has it', () => {
    expect(line({}, [span(20, 1, 'working')]).spans).toEqual([span(20, 0, 'working')])
    expect(line({ status: 'waiting' }, [span(20, 1, 'working')]).spans).toEqual([span(20, 1, 'working'), span(1, 0, 'waiting')])
  })
})

describe('the branch on a line', () => {
  it('is left out when it says nothing or a pull request says more', () => {
    expect(line({ branch: 'feat/import' }).branch).toBe('feat/import')
    expect(line({ branch: 'main' }).branch).toBeNull()
    expect(line({ branch: 't3code/1a2b3c4d' }).branch).toBeNull()
    expect(line({ branch: 'feat/import', pulls: [{ repo: 'acme/app', number: 1 }] }).branch).toBeNull()
  })
})

describe('the ones going cold', () => {
  const ready = (threadId: string, left: number, patch: Partial<AgentThread> = {}) => ({
    ...line({}).thread!,
    threadId,
    title: threadId,
    status: 'paused' as const,
    cache: { at: NOW - (60 - left) * MINUTE, until: NOW + left * MINUTE, tokens: 1000 },
    ...patch,
  })

  it('come first, the soonest at the top, ended or not, and not once cold or while at work', () => {
    const threads = [ready('later', 40), ready('busy', 1, { status: 'running' }), ready('gone', 0), ready('asks', 20, { status: 'waiting' })]
    const stopped = [ready('ended', 5, { status: 'finished', tookMs: MINUTE }), ready('old', -9, { status: 'finished', tookMs: MINUTE })]
    const lines = agentLines([], { threads, stopped, machines: {}, unread: [] }, NOW)
    const shown = (by: 'cold' | 'state') => groupLines(lines, by).map((group) => [group.title, group.lines.map((item) => item.title)])
    expect(shown('cold')).toEqual([
      ['Going cold', ['ended', 'asks', 'later']],
      ['Running', ['busy']],
      ['Between turns', ['gone']],
      ['Recent', ['old']],
    ])
    expect(shown('state').map(([title]) => title)).toEqual(['Waiting for you', 'Running', 'Between turns', 'Recent'])
  })
})
