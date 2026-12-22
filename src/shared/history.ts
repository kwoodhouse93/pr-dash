import type { ThreadSource } from './agent-threads.ts'
import type { ModelTokens } from './machines.ts'

/** What a session was doing in a minute. Idle is open, between turns. */
export type Doing = 'working' | 'waiting' | 'idle'

/** How long agents were at it on one day, in minutes added up over every session. */
export type HistoryDayTotal = { day: string; sessions: number; working: number; waiting: number }

/** `/api/history`: the last 30 days, oldest first and today last. `since` is the first day there is anything for. */
export type HistoryDays = { since: string | null; days: HistoryDayTotal[] }

/** A stretch of one thing, in milliseconds since the epoch. */
export type HistorySpan = { from: number; to: number; doing: Doing }

export type HistorySession = {
  key: string
  source: ThreadSource
  title: string
  repo: string | null
  number: number | null
  /** Minutes of each on this day. */
  working: number
  waiting: number
  /** Empty for a cloud session whose provider has not said how long it took. */
  spans: HistorySpan[]
  startedAt: number
  /** What its provider says the whole session cost. */
  reportedCostUsd: number | null
  /** What the whole session had used when it was last seen, by model. Null where that is not known. */
  tokens: ModelTokens[] | null
}

/** A machine over a few minutes, as shares of the whole. */
export type HistoryUsage = { at: number; cpu: number; memory: number }

/** A machine, the cloud, or sessions whose machine is not known. */
export type HistoryPlace = { id: string; name: string; usage: HistoryUsage[]; sessions: HistorySession[] }

/** `/api/history/:day`. `from` and `to` are its midnights where PR Dash runs. */
export type HistoryDay = {
  day: string
  from: number
  to: number
  places: HistoryPlace[]
  /** Sessions that were open but neither worked nor waited, which are not listed. */
  idle: number
}

/** How much of a day each point of `usage` covers. */
export const USAGE_STEP_MS = 5 * 60_000
