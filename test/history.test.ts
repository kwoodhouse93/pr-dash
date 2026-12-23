import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { dayOf, type History, MINUTE_MS, MINUTES_KEPT_MS, openHistory, type SessionMoment } from '../src/server/history.ts'
import { ANSWER_MS, BEAT_AT_MS, CLOUD_EVERY, machinesInMinute, type Now, sessionsNow, startHistory } from '../src/server/history-recorder.ts'
import { type AgentThread, NO_THREADS } from '../src/shared/agent-threads.ts'
import type { MachineListing, MachineReading, MachineSession, MachineTick } from '../src/shared/machine-list.ts'
import type { PlanLimits, UsageRow } from '../src/shared/machines.ts'
import type { AgentSession } from '../src/shared/types.ts'
import { pullRequest } from './support/pull.ts'

const GB = 1024 ** 3
const HOUR = 60 * MINUTE_MS
const DAY = 24 * HOUR
const NOON = new Date(2026, 10, 30, 12).getTime()

const moment = (over: Partial<SessionMoment> = {}): SessionMoment => ({
  key: 't3::a',
  source: 't3',
  machine: 'local',
  title: 'Tidy the ledger',
  repo: null,
  number: null,
  doing: 'working',
  status: 'running',
  startedAt: NOON,
  tookMs: null,
  reportedCostUsd: null,
  tokens: null,
  memoryBytes: 2 * GB,
  cpu: 0.25,
  ...over,
})
const machineMinute = (at: number, over = {}) => ({
  machine: 'local',
  minute: Math.floor(at / MINUTE_MS),
  cpu: 0.2,
  cpuPeak: 0.5,
  memoryUsed: 8 * GB,
  memoryTotal: 32 * GB,
  disk: 0.4,
  ...over,
})

describe('the history file', () => {
  let dir = ''
  let file = ''
  let history: History
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-history-'))
    file = path.join(dir, 'history.sqlite')
    history = openHistory(file)
  })
  afterEach(() => {
    history.close()
    rmSync(dir, { recursive: true, force: true })
  })
  function rows(sql: string): Record<string, unknown>[] {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return db.prepare(sql).all() as Record<string, unknown>[]
    } finally {
      db.close()
    }
  }

  it('keeps the latest a machine said of a session hour, and of a plan', () => {
    const hour = Math.floor(NOON / HOUR) * HOUR
    const row = (over: Partial<UsageRow> = {}): UsageRow => ({
      hour,
      payer: 'claude/login/1a2b3c4d',
      tool: 'claude:cli',
      project: null,
      session: 'a',
      model: 'opus',
      input: 1,
      cacheRead: 2,
      cacheWrite: 3,
      cacheWriteLong: 1,
      output: 4,
      ...over,
    })
    const plan = (readAt: number, credits: number): PlanLimits => ({ payer: 'codex/login/x', plan: null, readAt, windows: [], extra: null, credits })
    expect(history.usedUntil('local')).toBeNull()
    history.use('local', { rows: [row({ payer: 'claude//' }), row({ session: 'b' })], limits: [plan(hour + 2, 20)] })
    history.use('box', { rows: [row({ hour: hour + HOUR })], limits: [plan(hour + 1, 30)] })
    // The same hour again, now known to be paid for another way.
    history.use('local', { rows: [row({ output: 9 }), row({ output: 5, model: 'haiku' })], limits: [] })
    expect(rows("SELECT session, payer, model, output FROM usage_hours WHERE machine = 'local' ORDER BY session, model")).toEqual([
      { session: 'a', payer: 'claude/login/1a2b3c4d', model: 'haiku', output: 5 },
      { session: 'a', payer: 'claude/login/1a2b3c4d', model: 'opus', output: 9 },
      { session: 'b', payer: 'claude/login/1a2b3c4d', model: 'opus', output: 4 },
    ])
    expect(rows('SELECT read_at FROM plan_hours')).toEqual([{ read_at: hour + 2 }])
    expect(history.used(hour).map(({ machine, model, output }) => [machine, model, output])).toEqual([
      ['box', 'opus', 4],
      ['local', 'haiku', 5],
      // Both sessions' as one.
      ['local', 'opus', 13],
    ])
    expect(history.used(hour + 1)).toHaveLength(1)
    expect(history.plans(hour)).toEqual([plan(hour + 2, 20)])
    expect(history.plans(hour + 3)).toEqual([])
    expect([history.usedUntil('local'), history.usedUntil('box')]).toEqual([hour, hour + HOUR])
    history.tidy(NOON + 366 * DAY)
    expect(rows('SELECT hour FROM usage_hours UNION ALL SELECT hour FROM plan_hours')).toEqual([])
  })

  it('keeps each heavy command once, given again or not, and finds those still going at a time', () => {
    const at = Date.UTC(2026, 10, 30, 10)
    const job = (over: object) => ({ at, ms: 60_000, kind: 'Go tests', session: 'a', project: 'ledger', ...over })
    history.use('box', { rows: [], limits: [], jobs: [job({}), job({ at: at + 120_000, project: null })] })
    history.use('box', { rows: [], limits: [], jobs: [job({})] })
    history.use('box', { rows: [], limits: [] })
    expect(history.jobs(at + 30_000)).toEqual([
      { machine: 'box', ...job({}) },
      { machine: 'box', ...job({ at: at + 120_000, project: null }) },
    ])
    expect(history.jobs(at + 90_000)).toHaveLength(1)
  })

  it('counts each minute by what the session was doing, and none twice', () => {
    history.record(NOON, [moment()], [machineMinute(NOON)])
    history.record(NOON + 20_000, [moment()], [machineMinute(NOON)])
    history.record(NOON + MINUTE_MS, [moment({ doing: 'waiting' })], [])
    history.record(NOON + 2 * MINUTE_MS, [moment({ doing: 'idle' })], [])
    expect(rows('SELECT * FROM sessions')).toMatchObject([
      { working_minutes: 1, waiting_minutes: 1, idle_minutes: 1, first_seen_at: NOON, last_seen_at: NOON + 2 * MINUTE_MS },
    ])
    expect(rows('SELECT doing, memory_mb, cpu FROM session_minutes')).toHaveLength(3)
    expect(rows('SELECT * FROM machine_minutes')).toHaveLength(1)
  })

  it('keeps what it once knew when a later look says less', () => {
    history.record(NOON, [moment({ repo: 'acme/app', number: 4, reportedCostUsd: 1.5, tookMs: 60_000 })], [])
    history.record(NOON + MINUTE_MS, [moment({ machine: null, title: 'New name', doing: null, status: 'finished' })], [])
    expect(rows('SELECT * FROM sessions')).toMatchObject([
      { machine: 'local', repo: 'acme/app', number: 4, reported_cost_usd: 1.5, took_ms: 60_000, title: 'New name', status: 'finished', last_seen_at: NOON },
    ])
  })

  it('adds up a day by machine, source and repository, and gives the same answer again', () => {
    history.record(NOON, [moment({ repo: 'acme/app', number: 1 }), moment({ key: 'b', repo: 'acme/app', number: 2, doing: 'waiting' })], [machineMinute(NOON)])
    history.record(
      NOON + MINUTE_MS,
      [
        moment({ repo: 'acme/app', number: 1 }),
        moment({ key: 'c', source: 'inspect', machine: null, doing: null, status: 'finished', tookMs: 14 * MINUTE_MS, reportedCostUsd: 1.36 }),
      ],
      [machineMinute(NOON + MINUTE_MS, { cpu: 0.4, cpuPeak: 0.9, memoryUsed: 16 * GB })],
    )
    history.tidy(NOON + 2 * MINUTE_MS)
    const days = rows('SELECT * FROM session_days ORDER BY source')
    expect(days).toEqual([
      {
        day: '2026-11-30',
        machine: '',
        source: 'inspect',
        repo: '',
        sessions: 1,
        working_minutes: 14,
        waiting_minutes: 0,
        idle_minutes: 0,
        reported_cost_usd: 1.36,
      },
      {
        day: '2026-11-30',
        machine: 'local',
        source: 't3',
        repo: 'acme/app',
        sessions: 2,
        working_minutes: 2,
        waiting_minutes: 1,
        idle_minutes: 0,
        reported_cost_usd: null,
      },
    ])
    expect(rows('SELECT * FROM machine_days')).toMatchObject([{ minutes: 2, cpu: 0.3, cpu_peak: 0.9, memory_mb: 12 * 1024, memory_peak_mb: 16 * 1024 }])
    history.tidy(NOON + 3 * MINUTE_MS)
    expect(rows('SELECT * FROM session_days ORDER BY source')).toEqual(days)
  })

  it('splits a session that runs past midnight between its days', () => {
    const midnight = new Date(2026, 11, 1).getTime()
    for (const at of [midnight - 2 * MINUTE_MS, midnight - MINUTE_MS, midnight]) history.record(at, [moment()], [])
    history.tidy(midnight)
    expect(rows('SELECT day, working_minutes FROM session_days ORDER BY day')).toEqual([
      { day: '2026-11-30', working_minutes: 2 },
      { day: '2026-12-01', working_minutes: 1 },
    ])
  })

  it('drops old minutes and sessions but keeps their days, even after a long time away', () => {
    history.record(NOON, [moment()], [machineMinute(NOON)])
    history.tidy(NOON)
    history.record(NOON + MINUTE_MS, [moment()], [machineMinute(NOON + MINUTE_MS)])
    history.tidy(NOON + MINUTES_KEPT_MS + 10 * DAY)
    expect(rows('SELECT * FROM session_minutes')).toEqual([])
    expect(rows('SELECT * FROM machine_minutes')).toEqual([])
    expect(rows('SELECT * FROM sessions')).toHaveLength(1)
    // The minute written after that day was last added up is in it.
    expect(rows('SELECT day, working_minutes FROM session_days')).toEqual([{ day: '2026-11-30', working_minutes: 2 }])
    history.tidy(NOON + 400 * DAY)
    expect(rows('SELECT * FROM sessions')).toEqual([])
    expect(rows('SELECT * FROM session_days')).toHaveLength(1)
    expect(rows('SELECT * FROM machine_days')).toHaveLength(1)
  })

  it('gives the last 30 days, with today as it stands before anything is added up', () => {
    expect(history.days(NOON).since).toBeNull()
    history.record(NOON - DAY, [moment()], [])
    history.record(NOON, [moment(), moment({ key: 't3::b', doing: 'waiting' }), moment({ key: 't3::c', doing: 'idle' })], [])
    const { since, days } = history.days(NOON)
    expect(since).toBe('2026-11-29')
    expect(days).toHaveLength(30)
    expect(days.slice(-3)).toEqual([
      { day: '2026-11-28', sessions: 0, working: 0, waiting: 0 },
      { day: '2026-11-29', sessions: 1, working: 1, waiting: 0 },
      { day: '2026-11-30', sessions: 3, working: 1, waiting: 1 },
    ])
    // Adding them up for good changes nothing.
    history.tidy(NOON)
    expect(history.days(NOON).days).toEqual(days)
  })

  it('gives a day as stretches of the same thing, carrying on over a missed minute but not a longer gap', () => {
    const doing = ['working', 'working', null, 'working', 'waiting', null, null, null, null, 'waiting'] as const
    doing.forEach((what, index) => {
      if (what) history.record(NOON + index * MINUTE_MS, [moment({ doing: what })], [])
    })
    const [session] = history.day('2026-11-30').sessions
    const at = (minute: number) => NOON + minute * MINUTE_MS
    expect(session!.spans).toEqual([
      { from: at(0), to: at(4), doing: 'working' },
      { from: at(4), to: at(5), doing: 'waiting' },
      { from: at(9), to: at(10), doing: 'waiting' },
    ])
    expect(session).toMatchObject({ key: 't3::a', machine: 'local', working: 3, waiting: 2 })
    expect(history.day('2026-11-29').sessions).toEqual([])
  })

  it('gives what each session was doing lately, by its key', () => {
    history.record(NOON - 60 * MINUTE_MS, [moment()], [])
    history.record(NOON, [moment()], [])
    history.record(NOON + MINUTE_MS, [moment({ doing: 'waiting' })], [])
    expect(history.recent(NOON)).toEqual({
      't3::a': [
        { from: NOON, to: NOON + MINUTE_MS, doing: 'working' },
        { from: NOON + MINUTE_MS, to: NOON + 2 * MINUTE_MS, doing: 'waiting' },
      ],
    })
  })

  it('gives what each session seen lately had used', () => {
    const tokens = [{ model: 'claude-opus-5-6', input: 1, cacheRead: 2, cacheWrite: 3, output: 4 }]
    history.record(NOON, [moment({ key: 'old', tokens }), moment({ key: 'none' })], [])
    history.record(NOON + MINUTE_MS, [moment({ key: 'used', tokens })], [])
    expect(history.tokens(NOON + MINUTE_MS)).toEqual({ used: tokens })
  })

  it('gives a cloud session the time its provider says it took, and a machine every five minutes', () => {
    history.record(NOON, [moment({ key: 'inspect::x', source: 'inspect', machine: null, doing: null, tookMs: 20 * MINUTE_MS, reportedCostUsd: 1.5 })], [])
    for (let index = 0; index < 10; index += 1) history.record(NOON, [], [machineMinute(NOON + index * MINUTE_MS, { cpu: index < 5 ? 0.2 : 0.4 })])
    const day = history.day('2026-11-30')
    expect(day.sessions).toMatchObject([
      { working: 20, waiting: 0, reportedCostUsd: 1.5, spans: [{ from: NOON, to: NOON + 20 * MINUTE_MS, doing: 'working' }] },
    ])
    expect(day.usage.get('local')).toEqual([
      { at: NOON, cpu: 0.2, memory: 0.25 },
      { at: NOON + 5 * MINUTE_MS, cpu: 0.4, memory: 0.25 },
    ])
  })

  it('keeps the most a session is known to have used, and takes a file from before tokens were counted', () => {
    const used = (output: number) => [{ model: 'claude-opus-5-6', input: 10, cacheRead: 100, cacheWrite: 5, output }]
    history.close()
    const old = new DatabaseSync(file)
    old.exec('ALTER TABLE sessions DROP COLUMN tokens; ALTER TABLE sessions DROP COLUMN token_count')
    old.close()
    history = openHistory(file)
    const tokens = () => history.day('2026-11-30').sessions[0]!.tokens
    history.record(NOON, [moment()], [])
    expect(tokens()).toBeNull()
    history.record(NOON + MINUTE_MS, [moment({ tokens: used(50) })], [])
    // Less, as after PR Dash starts again, and then nothing known.
    history.record(NOON + 2 * MINUTE_MS, [moment({ tokens: used(20) })], [])
    history.record(NOON + 3 * MINUTE_MS, [moment()], [])
    expect(tokens()).toEqual(used(50))
    history.record(NOON + 4 * MINUTE_MS, [moment({ tokens: used(60) })], [])
    expect(tokens()).toEqual(used(60))
  })

  it('is read over the API, which refuses what is not a day and says when there is no file', async () => {
    const answer = async (route: string, kept?: History) => {
      const db = openDatabase(path.join(dir, 'db.sqlite'))
      const app = createApp(db, { loopbackOnly: true, address: 'http://127.0.0.1:4317', history: kept })
      return app.request(route, { headers: { host: '127.0.0.1:4317' } })
    }
    history.record(NOON, [moment()], [machineMinute(NOON)])
    const day = await answer('/api/history/2026-11-30', history)
    expect(((await day.json()) as { places: { sessions: unknown[] }[] }).places[0]!.sessions).toHaveLength(1)
    expect((await answer('/api/history', history)).status).toBe(200)
    expect((await answer('/api/history/yesterday', history)).status).toBe(400)
    expect((await answer('/api/history')).status).toBe(503)
  })

  it('names days where PR Dash runs', () => {
    expect(dayOf(new Date(2026, 0, 5, 0, 1).getTime())).toBe('2026-01-05')
  })

  it('takes about what was planned for each minute', () => {
    history.tidy(NOON)
    const minutes = 2000
    for (let at = 0; at < minutes; at++) {
      const sessions = Array.from({ length: 5 }, (_, index) => moment({ key: `s${index}`, memoryBytes: (1 + index) * GB + at * 1e6, cpu: Math.random() }))
      history.record(NOON + at * MINUTE_MS, sessions, [machineMinute(NOON + at * MINUTE_MS)])
    }
    history.close()
    // Five sessions around the clock for 30 days, at this rate, is what the plan allows about 11 MB for.
    const month = ((statSync(file).size - 60_000) / minutes) * 30 * 24 * 60
    expect(month).toBeLessThan(16 * 1024 ** 2)
    history = openHistory(file)
  })
})

describe('what is going now', () => {
  const machines = [
    { id: 'local', name: 'This Mac' },
    { id: 'devbox-ada', name: 'Ada' },
  ] as MachineListing[]
  const line = (id: string | null, over: Partial<MachineSession> = {}): MachineSession => ({
    id,
    kind: 'agent',
    status: 'working',
    number: null,
    title: 'x',
    harness: 'T3 Code',
    memoryBytes: GB,
    cpu: 0.1,
    ...over,
  })
  const thread = (over: Partial<AgentThread>): AgentThread => ({
    provider: 't3',
    threadId: 'a',
    environmentId: null,
    place: null,
    title: 'Listed',
    status: 'running',
    pulls: [],
    url: null,
    createdAt: '2026-11-30T09:00:00Z',
    tookMs: null,
    costUsd: null,
    ...over,
  })
  const own = (over: Partial<AgentSession>) =>
    ({
      provider: 't3',
      agentId: 'a',
      kind: 'prompt',
      prompt: 'Tidy\nmore',
      status: 'running',
      environmentId: null,
      createdAt: '2026-11-30T09:00:00Z',
      updatedAt: '2026-11-30T09:05:00Z',
      ...over,
    }) as AgentSession
  const at = Date.parse('2026-11-30T10:00:00Z')
  const now = (over: Partial<Now>): Now => ({ machines, ticks: [], readings: [], threads: NO_THREADS, pulls: [], ...over })
  const listed = (...threads: AgentThread[]) => ({ ...NO_THREADS, threads })

  it('takes one PR Dash started once, with its pull request, and its provider’s word that it is between turns', () => {
    const pulls = [pullRequest(4, { agentSessions: [own({ status: 'waiting' })] })]
    const ticks = [{ id: 'devbox-ada', sessions: [line('t3::a'), line(null)] }] as MachineTick[]
    expect(sessionsNow(now({ pulls: [...pulls, ...pulls], ticks, threads: listed(thread({ status: 'paused' })) }), at)).toMatchObject([
      { key: 't3::a', title: 'Tidy', machine: 'devbox-ada', number: 4, doing: 'idle', status: 'paused', memoryBytes: GB, cpu: 0.1 },
    ])
  })

  it('places a listed one by its machine’s name where no line has it', () => {
    const threads = listed(thread({ place: 'Ada' }), thread({ provider: 'codex', threadId: 'c', place: 'elsewhere', status: 'waiting' }))
    expect(sessionsNow(now({ threads }), at).map((item) => [item.source, item.machine, item.doing])).toEqual([
      ['t3', 'devbox-ada', 'working'],
      ['codex', 'elsewhere', 'waiting'],
    ])
  })

  it('leaves a cloud agent’s time and cost to its provider, and puts it on no machine', () => {
    const threads = listed(thread({ provider: 'inspect', place: 'Cloud', tookMs: 5000, costUsd: 1.2 }))
    expect(sessionsNow(now({ threads }), at)).toMatchObject([{ machine: null, doing: null, tookMs: 5000, reportedCostUsd: 1.2 }])
  })

  it('writes down one of its own that ended lately, and not one from before', () => {
    const pulls = [
      pullRequest(4, {
        agentSessions: [own({ agentId: 'new', status: 'failed' }), own({ agentId: 'old', status: 'finished', updatedAt: '2026-11-20T09:00:00Z' })],
      }),
    ]
    expect(sessionsNow(now({ pulls }), at)).toMatchObject([{ key: 't3::new', doing: null, status: 'failed' }])
  })

  it('takes a machine’s last whole minute, and nothing from one that was silent in it', () => {
    const reading = (when: number, cpu: number, memoryUsed: number): MachineReading => ({ at: when, cpu, memoryUsed, memoryTotal: 32, disk: 0.5 })
    const start = at - MINUTE_MS
    const history = [
      { id: 'local', readings: [reading(start - 1, 1, 30), reading(start, 0.2, 10), reading(start + 59_000, 0.4, 12), reading(at, 1, 30)] },
      { id: 'devbox-ada', readings: [reading(at, 1, 30)] },
    ]
    const [only, ...rest] = machinesInMinute(history, at + 15_000)
    expect(rest).toEqual([])
    expect(only).toMatchObject({ machine: 'local', minute: start / MINUTE_MS, cpuPeak: 0.4, memoryUsed: 12 })
    expect(only?.cpu).toBeCloseTo(0.3)
  })
})

describe('recording', () => {
  beforeEach(() => vi.useFakeTimers({ now: NOON + 30_000 }))
  afterEach(() => vi.useRealTimers())
  const nothing: Now = { machines: [], ticks: [], readings: [], threads: NO_THREADS, pulls: [] }

  it('asks, waits for the answer and writes once in each minute, asking the cloud less often', async () => {
    const history = { record: vi.fn(), tidy: vi.fn() }
    const look = vi.fn((_options: { cloud: boolean }) => nothing)
    const stop = startHistory(history, look)
    await vi.advanceTimersByTimeAsync(30_000 + BEAT_AT_MS)
    expect(look).toHaveBeenCalledTimes(1)
    expect(history.record).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(ANSWER_MS)
    expect(history.record).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(59 * MINUTE_MS)
    const minutes = history.record.mock.calls.map(([at]) => Math.floor(at / MINUTE_MS))
    expect(new Set(minutes).size).toBe(60)
    expect(look.mock.calls.filter(([options]) => options.cloud)).toHaveLength((2 * 60) / CLOUD_EVERY)
    expect(history.tidy).toHaveBeenCalledTimes(1)
    stop()
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS)
    expect(history.record).toHaveBeenCalledTimes(60)
  })

  it('carries on after a write that fails', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const record = vi.fn().mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    const stop = startHistory({ record, tidy: vi.fn() }, () => nothing)
    await vi.advanceTimersByTimeAsync(3 * MINUTE_MS)
    expect(record.mock.calls.length).toBeGreaterThan(1)
    expect(quiet).toHaveBeenCalledTimes(1)
    stop()
    quiet.mockRestore()
  })
})
