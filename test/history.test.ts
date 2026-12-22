import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dayOf, type History, MINUTE_MS, MINUTES_KEPT_MS, openHistory, type SessionMoment } from '../src/server/history.ts'
import { ANSWER_MS, BEAT_AT_MS, CLOUD_EVERY, machinesInMinute, type Now, sessionsNow, startHistory } from '../src/server/history-recorder.ts'
import { type AgentThread, NO_THREADS } from '../src/shared/agent-threads.ts'
import type { MachineListing, MachineReading, MachineSession, MachineTick } from '../src/shared/machine-list.ts'
import type { AgentSession } from '../src/shared/types.ts'
import { pullRequest } from './support/pull.ts'

const GB = 1024 ** 3
const DAY = 24 * 60 * MINUTE_MS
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
    const history = { record: vi.fn(), tidy: vi.fn(), close: vi.fn() }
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
    const stop = startHistory({ record, tidy: vi.fn(), close: vi.fn() }, () => nothing)
    await vi.advanceTimersByTimeAsync(3 * MINUTE_MS)
    expect(record.mock.calls.length).toBeGreaterThan(1)
    expect(quiet).toHaveBeenCalledTimes(1)
    stop()
    quiet.mockRestore()
  })
})
