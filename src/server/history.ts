/**
 * What ran where and when, kept in a file of its own beside the dashboard's. It can be deleted at any time and loses
 * only the past. Being apart also means that writing to it every minute does not look like a change to the dashboard's
 * data, which would have every open page and the session placer read it all again. docs/history.md has the tables.
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ThreadSource } from '../shared/agent-threads.ts'
import type { Job, MachineUsage, ModelTokens, PlanLimits } from '../shared/machines.ts'
import type { CloudUsage, UsageTotal } from '../shared/usage.ts'
import type { GraphqlBudget, GraphqlSpend } from '../shared/budget.ts'
import { tokenTotal } from '../shared/tokens.ts'
import { type Doing, type HistoryDays, type HistorySession, type HistorySpan, type HistoryUsage, USAGE_STEP_MS } from '../shared/history.ts'
import { databasePath } from './db.ts'

/** A session as it is at one moment. */
export type SessionMoment = {
  /** The same for as long as the session lasts, and for no other: its provider, environment and id there. */
  key: string
  source: string
  /** The id of the machine it runs on. Null for a cloud agent, and where that is not known. */
  machine: string | null
  title: string
  repo: string | null
  number: number | null
  /** What it is doing, or null when it is over or is only counted by its provider, as a cloud agent is. */
  doing: Doing | null
  /** Its provider's word for where it has got to, such as `finished`. */
  status: string
  startedAt: number
  /** How long its provider says it took. */
  tookMs: number | null
  /** What its provider says it cost. This is never worked out from tokens, which a subscription may cover. */
  reportedCostUsd: number | null
  /** What it has used so far, by model. */
  tokens: ModelTokens[] | null
  memoryBytes: number | null
  cpu: number | null
}

/** A machine over one minute. `cpu` and `disk` are shares of the whole. */
export type MachineMinute = {
  machine: string
  minute: number
  cpu: number
  cpuPeak: number
  memoryUsed: number
  memoryTotal: number
  disk: number
}

/** One day as the file has it: machines by id, and sessions with the id of theirs. */
export type DayRecord = {
  from: number
  to: number
  usage: Map<string, HistoryUsage[]>
  sessions: (HistorySession & { machine: string | null })[]
}

export type History = {
  /** Writes what is so in this minute. A second call in the same minute counts no time twice. */
  record(at: number, sessions: SessionMoment[], machines: MachineMinute[]): void
  /** Adds the last few days up, then drops what is past its time. */
  tidy(at: number): void
  /** The last 30 days added up, today as it stands. */
  days(at: number): HistoryDays
  /** What each session was doing from then on, by its key. A cloud session has no minutes, so it is not there. */
  recent(from: number): Record<string, HistorySpan[]>
  /** What each session seen since then had used, by its key, where that is known. */
  tokens(from: number): Record<string, ModelTokens[]>
  /** What ran on a day whose minutes are still kept, by when it began. */
  day(day: string): DayRecord
  /** Adds what one GraphQL query cost to the hour GitHub counted it in. */
  spend(budget: GraphqlBudget, query: string, points: number): void
  /** What was spent in each of those hours that ended after then, the oldest first. */
  spending(from: number): GraphqlSpend[]
  /** Writes what a machine says was used in some hours, in place of what it said of them before, and what its plans allow. */
  use(machine: string, usage: MachineUsage): void
  /** The latest hour a machine has said anything was used in. */
  usedUntil(machine: string): number | null
  /** The heavy commands that were still going then or began since, by when they began, with each machine by its id. */
  jobs(from: number): (Job & { machine: string })[]
  /** What was used from then on, with each machine by its id. */
  used(from: number): UsageTotal[]
  /** The last that was heard of each plan since then. */
  plans(from: number): PlanLimits[]
  /** What each provider says of its sessions started since then. */
  reported(from: number): CloudUsage[]
  close(): void
}

export const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
/** How long each minute is kept, and each session. Daily totals are kept for ever. */
export const MINUTES_KEPT_MS = 30 * DAY_MS
export const SESSIONS_KEPT_MS = 365 * DAY_MS
/** Days that are added up again each time, since a cloud session is listed for three days after it ends and may change until then. */
const OPEN_DAYS = 4

const TABLES = `
  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL,
    machine TEXT,
    title TEXT NOT NULL,
    repo TEXT,
    number INTEGER,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    working_minutes INTEGER NOT NULL DEFAULT 0,
    waiting_minutes INTEGER NOT NULL DEFAULT 0,
    idle_minutes INTEGER NOT NULL DEFAULT 0,
    took_ms INTEGER,
    reported_cost_usd REAL,
    tokens TEXT,
    token_count INTEGER
  );
  CREATE INDEX IF NOT EXISTS sessions_by_start ON sessions (started_at);
  CREATE TABLE IF NOT EXISTS session_minutes (
    session INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    minute INTEGER NOT NULL,
    doing TEXT NOT NULL,
    memory_mb INTEGER,
    cpu REAL,
    PRIMARY KEY (session, minute)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS session_minutes_by_minute ON session_minutes (minute);
  CREATE TABLE IF NOT EXISTS machine_minutes (
    minute INTEGER NOT NULL,
    machine TEXT NOT NULL,
    cpu REAL NOT NULL,
    cpu_peak REAL NOT NULL,
    memory_mb INTEGER NOT NULL,
    memory_total_mb INTEGER NOT NULL,
    disk REAL NOT NULL,
    PRIMARY KEY (minute, machine)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS session_days (
    day TEXT NOT NULL,
    machine TEXT NOT NULL,
    source TEXT NOT NULL,
    repo TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    working_minutes INTEGER NOT NULL,
    waiting_minutes INTEGER NOT NULL,
    idle_minutes INTEGER NOT NULL,
    reported_cost_usd REAL,
    PRIMARY KEY (day, machine, source, repo)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS machine_days (
    day TEXT NOT NULL,
    machine TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    cpu REAL NOT NULL,
    cpu_peak REAL NOT NULL,
    memory_mb INTEGER NOT NULL,
    memory_peak_mb INTEGER NOT NULL,
    memory_total_mb INTEGER NOT NULL,
    PRIMARY KEY (day, machine)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS github_windows (
    reset_at INTEGER PRIMARY KEY,
    points_limit INTEGER NOT NULL,
    used INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS github_spend (
    reset_at INTEGER NOT NULL REFERENCES github_windows (reset_at) ON DELETE CASCADE,
    query TEXT NOT NULL,
    points INTEGER NOT NULL,
    PRIMARY KEY (reset_at, query)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS usage_hours (
    machine TEXT NOT NULL,
    hour INTEGER NOT NULL,
    session TEXT NOT NULL,
    model TEXT NOT NULL,
    tool TEXT NOT NULL,
    project TEXT NOT NULL,
    payer TEXT NOT NULL,
    input INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_long INTEGER NOT NULL,
    output INTEGER NOT NULL,
    PRIMARY KEY (machine, hour, session, model, tool, project, payer)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS jobs (
    machine TEXT NOT NULL,
    session TEXT NOT NULL,
    at INTEGER NOT NULL,
    ms INTEGER NOT NULL,
    kind TEXT NOT NULL,
    project TEXT NOT NULL,
    PRIMARY KEY (machine, session, at)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS plan_hours (
    payer TEXT NOT NULL,
    hour INTEGER NOT NULL,
    read_at INTEGER NOT NULL,
    limits TEXT NOT NULL,
    PRIMARY KEY (payer, hour)
  ) WITHOUT ROWID;
`

/** GitHub can give the end of one hour a second or so apart. Two of its hours are minutes apart. */
const SAME_WINDOW_MS = 30_000

const mb = (bytes: number) => Math.round(bytes / 1024 ** 2)
/** Missed minutes that a stretch carries on over, since the recorder can be a beat late. */
const BRIDGED = 2
const share = (value: number) => Math.round(value * 1000) / 1000

/** The day a moment falls on where PR Dash runs, as `2026-11-30`. */
export function dayOf(at: number): string {
  const date = new Date(at)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}

function midnightOf(day: string): number {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year!, month! - 1, date!).getTime()
}

// Noon of the day beside it is that day whether or not the clocks change between.
const dayAfter = (day: string) => dayOf(midnightOf(day) + 1.5 * DAY_MS)
const dayBefore = (day: string) => dayOf(midnightOf(day) - 0.5 * DAY_MS)

/** A day from its midnight to the next. */
const spanOf = (day: string) => ({ from: midnightOf(day), to: midnightOf(dayAfter(day)) })

/** Minutes in order, as stretches of the same thing. */
function spansOf(minutes: { minute: number; doing: Doing }[]): HistorySpan[] {
  const spans: HistorySpan[] = []
  for (const { minute, doing } of minutes) {
    const from = minute * MINUTE_MS
    const last = spans.at(-1)
    const joined = last && from - last.to <= BRIDGED * MINUTE_MS
    if (joined) last.to = from
    if (joined && last.doing === doing) last.to = from + MINUTE_MS
    else spans.push({ from, to: from + MINUTE_MS, doing })
  }
  return spans
}

export function historyPath(): string {
  return path.join(path.dirname(databasePath()), 'history.sqlite')
}

export function openHistory(file = historyPath()): History {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(TABLES)
  // A file from before tokens were counted.
  const columns = (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((column) => column.name)
  if (!columns.includes('tokens')) db.exec('ALTER TABLE sessions ADD COLUMN tokens TEXT; ALTER TABLE sessions ADD COLUMN token_count INTEGER')

  // What is found out later is kept: a session names its pull request once it has one, and may stop naming it when that closes.
  const writeSession = db.prepare(`
    INSERT INTO sessions (key, source, machine, title, repo, number, status, started_at, first_seen_at, last_seen_at, took_ms, reported_cost_usd, tokens, token_count)
    VALUES (:key, :source, :machine, :title, :repo, :number, :status, :startedAt, :at, :at, :tookMs, :cost, :tokens, :tokenCount)
    ON CONFLICT (key) DO UPDATE SET
      machine = COALESCE(excluded.machine, machine),
      title = excluded.title,
      number = CASE WHEN excluded.repo IS NULL THEN number ELSE excluded.number END,
      repo = COALESCE(excluded.repo, repo),
      status = excluded.status,
      last_seen_at = CASE WHEN :live THEN excluded.last_seen_at ELSE last_seen_at END,
      took_ms = COALESCE(excluded.took_ms, took_ms),
      tokens = CASE WHEN excluded.token_count >= COALESCE(token_count, 0) THEN excluded.tokens ELSE tokens END,
      token_count = max(COALESCE(excluded.token_count, 0), COALESCE(token_count, 0)),
      reported_cost_usd = COALESCE(excluded.reported_cost_usd, reported_cost_usd)
    RETURNING id
  `)
  const writeMinute = db.prepare('INSERT OR IGNORE INTO session_minutes (session, minute, doing, memory_mb, cpu) VALUES (?, ?, ?, ?, ?)')
  const addMinute = {
    working: db.prepare('UPDATE sessions SET working_minutes = working_minutes + 1 WHERE id = ?'),
    waiting: db.prepare('UPDATE sessions SET waiting_minutes = waiting_minutes + 1 WHERE id = ?'),
    idle: db.prepare('UPDATE sessions SET idle_minutes = idle_minutes + 1 WHERE id = ?'),
  }
  const writeMachine = db.prepare(`
    INSERT OR IGNORE INTO machine_minutes (minute, machine, cpu, cpu_peak, memory_mb, memory_total_mb, disk) VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const latestDay = db.prepare('SELECT max(day) AS day FROM (SELECT max(day) AS day FROM session_days UNION ALL SELECT max(day) FROM machine_days)')
  const clearSessionDay = db.prepare('DELETE FROM session_days WHERE day = ?')
  // A session with minutes counts on each day it has them. One without, as in the cloud, counts on the day it started, for as long as its provider says it took.
  const sessionDay = `
    WITH spent AS (
      SELECT session AS id, sum(doing = 'working') AS working, sum(doing = 'waiting') AS waiting, sum(doing = 'idle') AS idle
      FROM session_minutes WHERE minute >= :from / 60000 AND minute < :to / 60000 GROUP BY session
    ), counted AS (
      SELECT id, working, waiting, idle FROM spent
      UNION ALL
      SELECT id, CAST(round(COALESCE(took_ms, 0) / 60000.0) AS INTEGER), 0, 0 FROM sessions
      WHERE started_at >= :from AND started_at < :to AND working_minutes + waiting_minutes + idle_minutes = 0
    )
    SELECT :day AS day, COALESCE(s.machine, ''), s.source, COALESCE(s.repo, ''), count(*) AS sessions, sum(c.working) AS working, sum(c.waiting) AS waiting,
      sum(c.idle) AS idle, sum(CASE WHEN s.started_at >= :from THEN s.reported_cost_usd END) AS cost
    FROM counted c JOIN sessions s ON s.id = c.id
    GROUP BY 2, 3, 4
  `
  const addSessionDay = db.prepare(`
    INSERT INTO session_days (day, machine, source, repo, sessions, working_minutes, waiting_minutes, idle_minutes, reported_cost_usd)
    ${sessionDay}
  `)
  const addMachineDay = db.prepare(`
    INSERT OR REPLACE INTO machine_days (day, machine, minutes, cpu, cpu_peak, memory_mb, memory_peak_mb, memory_total_mb)
    SELECT :day, machine, count(*), round(avg(cpu), 3), max(cpu_peak), CAST(round(avg(memory_mb)) AS INTEGER), max(memory_mb), max(memory_total_mb)
    FROM machine_minutes WHERE minute >= :from / 60000 AND minute < :to / 60000 GROUP BY machine
  `)
  const hasMinutes = db.prepare(`
    SELECT 1 FROM session_minutes WHERE minute >= ? AND minute < ? UNION ALL SELECT 1 FROM machine_minutes WHERE minute >= ? AND minute < ? LIMIT 1
  `)
  const dropSessionMinutes = db.prepare('DELETE FROM session_minutes WHERE minute < ?')
  const dropMachineMinutes = db.prepare('DELETE FROM machine_minutes WHERE minute < ?')
  const dropSessions = db.prepare('DELETE FROM sessions WHERE last_seen_at < ? AND started_at < ?')

  const readDays = db.prepare(`
    SELECT day, sum(sessions) AS sessions, sum(working_minutes) AS working, sum(waiting_minutes) AS waiting FROM session_days WHERE day >= ? GROUP BY day
  `)
  const readDayNow = db.prepare(`SELECT sum(sessions) AS sessions, sum(working) AS working, sum(waiting) AS waiting FROM (${sessionDay})`)
  const firstDay = db.prepare(`
    SELECT min(at) AS at FROM (SELECT min(first_seen_at) AS at FROM sessions UNION ALL SELECT min(minute) * ${MINUTE_MS} FROM machine_minutes)
  `)
  const firstTotal = db.prepare('SELECT min(day) AS day FROM (SELECT min(day) AS day FROM session_days UNION ALL SELECT min(day) FROM machine_days)')
  const readUsage = db.prepare(`
    SELECT machine, minute / ${USAGE_STEP_MS / MINUTE_MS} AS step, avg(cpu) AS cpu, avg(CAST(memory_mb AS REAL) / max(memory_total_mb, 1)) AS memory
    FROM machine_minutes WHERE minute >= :from / ${MINUTE_MS} AND minute < :to / ${MINUTE_MS} GROUP BY 1, 2 ORDER BY 1, 2
  `)
  const readMinutes = db.prepare(`
    SELECT session, minute, doing FROM session_minutes WHERE minute >= :from / ${MINUTE_MS} AND minute < :to / ${MINUTE_MS} ORDER BY session, minute
  `)
  const readRecent = db.prepare(`
    SELECT s.key, m.minute, m.doing FROM session_minutes m JOIN sessions s ON s.id = m.session WHERE m.minute >= ? ORDER BY m.session, m.minute
  `)
  const readTokens = db.prepare('SELECT key, tokens FROM sessions WHERE last_seen_at >= ? AND tokens IS NOT NULL')
  const readSessions = db.prepare(`
    SELECT id, key, source, machine, title, repo, number, started_at AS startedAt, took_ms AS tookMs, reported_cost_usd AS reportedCostUsd, tokens
    FROM sessions
    WHERE id IN (SELECT session FROM session_minutes WHERE minute >= :from / ${MINUTE_MS} AND minute < :to / ${MINUTE_MS})
      OR (started_at >= :from AND started_at < :to AND working_minutes + waiting_minutes + idle_minutes = 0)
  `)

  const findWindow = db.prepare('SELECT reset_at AS resetAt FROM github_windows WHERE abs(reset_at - ?) < ? LIMIT 1')
  const writeWindow = db.prepare(`
    INSERT INTO github_windows (reset_at, points_limit, used) VALUES (?, ?, ?)
    ON CONFLICT (reset_at) DO UPDATE SET points_limit = excluded.points_limit, used = max(used, excluded.used)
  `)
  const addSpend = db.prepare(`
    INSERT INTO github_spend (reset_at, query, points) VALUES (?, ?, ?) ON CONFLICT (reset_at, query) DO UPDATE SET points = points + excluded.points
  `)
  const readWindows = db.prepare('SELECT reset_at AS resetAt, points_limit AS "limit", used FROM github_windows WHERE reset_at > ? ORDER BY reset_at')
  const readSpend = db.prepare('SELECT query, points FROM github_spend WHERE reset_at = ?')
  const dropWindows = db.prepare('DELETE FROM github_windows WHERE reset_at < ?')

  const dropUsed = db.prepare('DELETE FROM usage_hours WHERE machine = ? AND hour = ? AND session = ?')
  const writeUsed = db.prepare(`
    INSERT INTO usage_hours (machine, hour, session, model, tool, project, payer, input, cache_read, cache_write, cache_write_long, output)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  // Two machines signed in to one account may each have heard of its plan at a different time.
  const writePlan = db.prepare(`
    INSERT INTO plan_hours (payer, hour, read_at, limits) VALUES (?, ?, ?, ?)
    ON CONFLICT (payer, hour) DO UPDATE SET read_at = excluded.read_at, limits = excluded.limits WHERE excluded.read_at > read_at
  `)
  const lastUsed = db.prepare('SELECT max(hour) AS hour FROM usage_hours WHERE machine = ?')
  const readUsed = db.prepare(`
    SELECT payer, tool, NULLIF(project, '') AS project, machine, model, sum(input) AS input, sum(cache_read) AS cacheRead,
      sum(cache_write) AS cacheWrite, sum(cache_write_long) AS cacheWriteLong, sum(output) AS output
    FROM usage_hours WHERE hour >= ? GROUP BY payer, tool, usage_hours.project, machine, model
  `)
  const readPlans = db.prepare('SELECT limits, max(read_at) FROM plan_hours WHERE read_at >= ? GROUP BY payer ORDER BY payer')
  const readReported = db.prepare(`
    SELECT source, count(*) AS sessions, sum(reported_cost_usd) AS costUsd, sum(NULLIF(token_count, 0)) AS tokens
    FROM sessions WHERE started_at >= ? GROUP BY source ORDER BY source
  `)
  const writeJob = db.prepare('INSERT OR REPLACE INTO jobs (machine, session, at, ms, kind, project) VALUES (?, ?, ?, ?, ?, ?)')
  const readJobs = db.prepare("SELECT machine, session, at, ms, kind, NULLIF(project, '') AS project FROM jobs WHERE at + ms >= ? ORDER BY at")
  const dropOldJobs = db.prepare('DELETE FROM jobs WHERE at < ?')
  const dropOldUsed = db.prepare('DELETE FROM usage_hours WHERE hour < ?')
  const dropOldPlans = db.prepare('DELETE FROM plan_hours WHERE hour < ?')

  function together(write: () => void) {
    db.exec('BEGIN IMMEDIATE')
    try {
      write()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    use(machine, { rows, limits, jobs = [] }) {
      together(() => {
        for (const row of rows) dropUsed.run(machine, row.hour, row.session)
        for (const row of rows)
          writeUsed.run(
            machine,
            row.hour,
            row.session,
            row.model,
            row.tool,
            row.project ?? '',
            row.payer,
            row.input,
            row.cacheRead,
            row.cacheWrite,
            row.cacheWriteLong,
            row.output,
          )
        for (const plan of limits) writePlan.run(plan.payer, Math.floor(plan.readAt / HOUR_MS) * HOUR_MS, plan.readAt, JSON.stringify(plan))
        for (const job of jobs) writeJob.run(machine, job.session, job.at, job.ms, job.kind, job.project ?? '')
      })
    },
    jobs: (from) => readJobs.all(from) as (Job & { machine: string })[],
    used: (from) => readUsed.all(from) as UsageTotal[],
    plans: (from) => (readPlans.all(from) as { limits: string }[]).map((row) => JSON.parse(row.limits) as PlanLimits),
    reported: (from) => readReported.all(from) as CloudUsage[],
    usedUntil: (machine) => (lastUsed.get(machine) as { hour: number | null }).hour,
    spend({ limit, remaining, resetAt }, query, points) {
      const known = findWindow.get(resetAt, SAME_WINDOW_MS) as { resetAt: number } | undefined
      const window = known?.resetAt ?? resetAt
      together(() => {
        writeWindow.run(window, limit, limit - remaining)
        addSpend.run(window, query, points)
      })
    },
    spending(from) {
      return (readWindows.all(from) as { resetAt: number; limit: number; used: number }[]).map(({ resetAt, limit, used }) => ({
        resetAt: new Date(resetAt).toISOString(),
        limit,
        used,
        queries: Object.fromEntries((readSpend.all(resetAt) as { query: string; points: number }[]).map((row) => [row.query, row.points])),
      }))
    },
    record(at, sessions, machines) {
      const minute = Math.floor(at / MINUTE_MS)
      together(() => {
        for (const item of sessions) {
          const { id } = writeSession.get({
            key: item.key,
            source: item.source,
            machine: item.machine,
            title: item.title,
            repo: item.repo,
            number: item.number,
            status: item.status,
            startedAt: item.startedAt,
            at,
            tookMs: item.tookMs,
            cost: item.reportedCostUsd,
            tokens: item.tokens && JSON.stringify(item.tokens),
            tokenCount: item.tokens && tokenTotal(item.tokens),
            live: item.doing ? 1 : 0,
          }) as { id: number }
          if (!item.doing) continue
          const memory = item.memoryBytes === null ? null : mb(item.memoryBytes)
          const written = writeMinute.run(id, minute, item.doing, memory, item.cpu === null ? null : share(item.cpu))
          if (written.changes > 0) addMinute[item.doing].run(id)
        }
        for (const item of machines)
          writeMachine.run(item.minute, item.machine, share(item.cpu), share(item.cpuPeak), mb(item.memoryUsed), mb(item.memoryTotal), share(item.disk))
      })
    },
    tidy(at) {
      const last = (latestDay.get() as { day: string | null }).day
      const open = new Date(at).setHours(0, 0, 0, 0) - (OPEN_DAYS - 1) * DAY_MS
      // After a while away, from the last day added up, which may have been cut short.
      const from = Math.min(open, last ? midnightOf(last) : open)
      together(() => {
        for (let day = dayOf(from); day <= dayOf(at); ) {
          const span = { day, ...spanOf(day) }
          const start = span.from
          // An older day whose minutes have been dropped keeps the total it has.
          if (start >= open || hasMinutes.get(start / MINUTE_MS, span.to / MINUTE_MS, start / MINUTE_MS, span.to / MINUTE_MS)) {
            clearSessionDay.run(day)
            addSessionDay.run(span)
            addMachineDay.run(span)
          }
          day = dayAfter(day)
        }
        // By whole days, so that no day is ever added up from a part of itself.
        const minutesFrom = midnightOf(dayOf(at - MINUTES_KEPT_MS)) / MINUTE_MS
        dropSessionMinutes.run(minutesFrom)
        dropMachineMinutes.run(minutesFrom)
        dropWindows.run(at - MINUTES_KEPT_MS)
        dropOldJobs.run(at - SESSIONS_KEPT_MS)
        dropOldUsed.run(at - SESSIONS_KEPT_MS)
        dropOldPlans.run(at - SESSIONS_KEPT_MS)
        dropSessions.run(at - SESSIONS_KEPT_MS, at - SESSIONS_KEPT_MS)
      })
    },
    days(at) {
      const today = dayOf(at)
      const yesterday = dayBefore(today)
      const start = dayOf(at - MINUTES_KEPT_MS + DAY_MS)
      const known = new Map((readDays.all(start) as { day: string; sessions: number; working: number; waiting: number }[]).map((row) => [row.day, { ...row }]))
      // The totals are up to an hour behind, so the two days that may still be moving are added up afresh.
      for (const day of [yesterday, today]) {
        const row = readDayNow.get({ day, ...spanOf(day) }) as { sessions: number | null; working: number | null; waiting: number | null }
        known.set(day, { day, sessions: row.sessions ?? 0, working: row.working ?? 0, waiting: row.waiting ?? 0 })
      }
      const days: HistoryDays['days'] = []
      for (let day = start; day <= today; day = dayAfter(day)) days.push(known.get(day) ?? { day, sessions: 0, working: 0, waiting: 0 })
      const seen = (firstDay.get() as { at: number | null }).at
      const total = (firstTotal.get() as { day: string | null }).day
      const firsts = [...(seen === null ? [] : [dayOf(seen)]), ...(total === null ? [] : [total])]
      return { since: firsts.sort()[0] ?? null, days }
    },
    tokens: (from) =>
      Object.fromEntries((readTokens.all(from) as { key: string; tokens: string }[]).map(({ key, tokens }) => [key, JSON.parse(tokens) as ModelTokens[]])),
    recent(from) {
      const minutes = new Map<string, { minute: number; doing: Doing }[]>()
      for (const row of readRecent.all(Math.floor(from / MINUTE_MS)) as { key: string; minute: number; doing: Doing }[]) {
        const list = minutes.get(row.key)
        if (list) list.push(row)
        else minutes.set(row.key, [row])
      }
      return Object.fromEntries([...minutes].map(([key, list]) => [key, spansOf(list)]))
    },
    day(day) {
      const span = spanOf(day)
      const usage = new Map<string, HistoryUsage[]>()
      for (const row of readUsage.all(span) as { machine: string; step: number; cpu: number; memory: number }[]) {
        const points = usage.get(row.machine) ?? []
        points.push({ at: row.step * USAGE_STEP_MS, cpu: share(row.cpu), memory: share(row.memory) })
        usage.set(row.machine, points)
      }
      const minutes = new Map<number, { minute: number; doing: Doing }[]>()
      for (const row of readMinutes.all(span) as { session: number; minute: number; doing: Doing }[]) {
        const list = minutes.get(row.session)
        if (list) list.push(row)
        else minutes.set(row.session, [row])
      }
      const rows = readSessions.all(span) as (Omit<HistorySession, 'working' | 'waiting' | 'spans' | 'source' | 'tokens'> & {
        tokens: string | null
        id: number
        source: string
        machine: string | null
        tookMs: number | null
      })[]
      const sessions = rows.map(({ id, tookMs, source, key, machine, title, repo, number, startedAt, reportedCostUsd, tokens }) => {
        const during = minutes.get(id)
        const ended = startedAt + (tookMs ?? 0)
        const spans: HistorySpan[] = during ? spansOf(during) : tookMs ? [{ from: startedAt, to: Math.min(ended, span.to), doing: 'working' }] : []
        const count = (doing: Doing) => during?.filter((item) => item.doing === doing).length ?? 0
        return {
          key,
          source: source as ThreadSource,
          machine,
          title,
          repo,
          number,
          startedAt,
          reportedCostUsd,
          tokens: tokens === null ? null : (JSON.parse(tokens) as ModelTokens[]),
          spans,
          working: during ? count('working') : Math.round((tookMs ?? 0) / MINUTE_MS),
          waiting: count('waiting'),
        }
      })
      const began = (session: HistorySession) => session.spans[0]?.from ?? session.startedAt
      return { ...span, usage, sessions: sessions.sort((left, right) => began(left) - began(right)) }
    },
    close: () => db.close(),
  }
}
