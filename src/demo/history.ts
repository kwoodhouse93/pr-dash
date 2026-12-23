import { type DayRecord, dayOf } from '../server/history.ts'
import { historyDay } from '../server/routes/history.ts'
import { sessionKey } from '../shared/agent-threads.ts'
import type { Doing, HistoryDay, HistoryDays, HistorySession, HistorySpan } from '../shared/history.ts'
import { USAGE_STEP_MS } from '../shared/history.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import { demoTokens } from './machine-feed.ts'

// An invented past for the demo's machines: the same few kinds of work each weekday, moved about by the date.

const HOUR = 60 * 60_000
const MINUTE = 60_000
const DAYS = 30

type Work = Pick<HistorySession, 'source' | 'title' | 'repo' | 'number'> & {
  machine: string | null
  /** When it starts, in hours, then what it does for how many minutes, as `working 52 waiting 24`. */
  at: number
  does: string
  cost?: number
}

const API = 'tailinitech/api'
const LEDGER = 'tailinitech/ledger'
const WORK: Work[] = [
  {
    machine: 'devbox-ada',
    source: 't3',
    title: 'Rate limit requests by API key',
    repo: API,
    number: 1284,
    at: 8.6,
    does: 'working 52 waiting 24 working 71 idle 65 working 38',
  },
  {
    machine: 'devbox-ada',
    source: 't3',
    title: 'Import ledger entries from CSV',
    repo: null,
    number: null,
    at: 10.2,
    does: 'working 96 waiting 47 working 64',
  },
  {
    machine: 'devbox-ada',
    source: 't3',
    title: 'Count API calls for each workspace',
    repo: API,
    number: 1290,
    at: 14.1,
    does: 'working 83 waiting 12 working 41',
  },
  {
    machine: 'devbox-milton',
    source: 'claude',
    title: 'Try the importer on last month’s statements',
    repo: null,
    number: null,
    at: 9.4,
    does: 'working 33 waiting 18 working 27 idle 110 working 45',
  },
  {
    machine: 'devbox-milton',
    source: 'codex',
    title: 'Speed up the statement parser',
    repo: null,
    number: null,
    at: 13.3,
    does: 'working 58 idle 20 working 36',
  },
  {
    machine: 'local',
    source: 't3',
    title: 'See the guest checkout form through review',
    repo: 'tailinitech/web',
    number: 812,
    at: 11.1,
    does: 'working 22 idle 88 working 17 idle 74 working 26',
  },
  { machine: null, source: 'inspect', title: 'Find why the refund tests are flaky', repo: LEDGER, number: null, at: 12.4, does: 'working 14', cost: 1.36 },
]

/** A number from 0 to 1 that is always the same for the same words. */
export function chance(words: string): number {
  let hash = 2166136261
  for (const letter of words) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619)
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507)
  return ((hash ^ (hash >>> 13)) >>> 0) / 2 ** 32
}

function midnight(day: string): number {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year!, month! - 1, date!).getTime()
}

function sessionsOn(day: string, now: number): (HistorySession & { machine: string | null })[] {
  const start = midnight(day)
  const weekend = [0, 6].includes(new Date(start).getDay())
  return WORK.flatMap(({ machine, at, does, cost, ...rest }) => {
    const today = start === midnight(dayOf(now))
    if (!today && chance(`${day} ${rest.title}`) > (weekend ? 0.2 : 0.8)) return []
    // Today is as written, so its picture is always the same but for how far it has got.
    const stretch = today ? 1 : 0.5 + chance(`${rest.title} ${day}`)
    let from = start + at * HOUR + (today ? 0 : (chance(`${day}${at}`) - 0.5) * 2 * HOUR)
    const startedAt = from
    const spans: HistorySpan[] = []
    for (const [, doing, minutes] of does.matchAll(/(\w+) (\d+)/g)) {
      const to = Math.min(now, from + Math.round(Number(minutes) * stretch) * MINUTE)
      if (to > from) spans.push({ from, to, doing: doing as HistorySpan['doing'] })
      from = to
    }
    if (spans.length === 0) return []
    const spent = (doing: HistorySpan['doing']) => Math.round(spans.reduce((sum, span) => sum + (span.doing === doing ? span.to - span.from : 0), 0) / MINUTE)
    return [
      {
        ...rest,
        machine,
        key: `${day} ${rest.title}`,
        startedAt,
        spans,
        working: spent('working'),
        waiting: spent('waiting'),
        reportedCostUsd: cost ?? null,
        tokens: cost ? null : demoTokens(rest.source === 'codex' ? 'gpt-6.1-sol' : 'claude-opus-5-6', spent('working')),
      },
    ]
  })
}

function recordOf(day: string, now: number): DayRecord {
  const from = midnight(day)
  const sessions = sessionsOn(day, now)
  // Up while the working day lasts. The Mac sleeps over lunch, which leaves a gap.
  const hours: Record<string, [number, number][]> = {
    'devbox-ada': [[8, 19]],
    'devbox-milton': [[9, 18]],
    local: [
      [8.5, 12.6],
      [13.4, 18.5],
    ],
  }
  const usage = new Map(
    Object.entries(hours).map(([machine, stretches]) => {
      const points = stretches.flatMap(([opens, shuts]) => {
        const count = Math.round(((shuts - opens) * HOUR) / USAGE_STEP_MS)
        return Array.from({ length: count }, (_, index) => from + opens * HOUR + index * USAGE_STEP_MS)
          .filter((at) => at < now)
          .map((at) => {
            const busy = sessions.filter(
              (item) => item.machine === machine && item.spans.some((span) => span.doing === 'working' && span.from <= at && at < span.to),
            )
            const noise = chance(`${machine}${at}`)
            return { at, cpu: 0.06 + busy.length * 0.24 + noise * 0.12, memory: 0.24 + busy.length * 0.17 + noise * 0.03 }
          })
      })
      return [machine, points]
    }),
  )
  return { from, to: from + 24 * HOUR, usage, sessions }
}

const daysTo = (now: number) =>
  Array.from({ length: DAYS }, (_, index) => {
    const date = new Date(now)
    return dayOf(new Date(date.getFullYear(), date.getMonth(), date.getDate() - (DAYS - 1 - index)).getTime())
  })

export function demoHistoryDays(now: number): HistoryDays {
  const days = daysTo(now).map((day) => {
    const sessions = sessionsOn(day, now)
    const sum = (of: 'working' | 'waiting') => sessions.reduce((total, session) => total + session[of], 0)
    return { day, sessions: sessions.length, working: sum('working'), waiting: sum('waiting') }
  })
  return { since: days[0]!.day, days }
}

export const demoHistoryDay = (day: string, machines: MachineListing[], now: number): HistoryDay => historyDay(day, recordOf(day, now), machines)

/** What the sessions going now were doing over the last hours, as `/api/agents/threads` gives it: each stretch in minutes, the last one ending now. */
export function demoRecent(at: number): Record<string, HistorySpan[]> {
  const stretches: Record<string, [Doing, number][]> = {
    [sessionKey('t3', 'env-studio', 'demo-ledger')]: [
      ['working', 17],
      ['idle', 5],
      ['working', 12],
      ['waiting', 6],
    ],
    [sessionKey('t3', 'env-studio', 'demo-confirmation')]: [
      ['working', 21],
      ['waiting', 9],
      ['working', 14],
      ['idle', 11],
      ['working', 19],
    ],
    [sessionKey('t3', null, 'demo-watch')]: [
      ['working', 38],
      ['idle', 52],
      ['working', 7],
      ['idle', 34],
      ['working', 5],
      ['idle', 44],
    ],
    [sessionKey('t3', 'env-studio', 'agent-conflict-1290')]: [
      ['working', 12],
      ['waiting', 78],
    ],
    [sessionKey('t3', null, 'agent-ci-806')]: [['working', 24]],
    [sessionKey('claude', null, 'demo-claude')]: [
      ['working', 9],
      ['idle', 13],
      ['working', 23],
      ['waiting', 3],
    ],
    [sessionKey('codex', null, 'demo-codex')]: [['working', 11]],
    [sessionKey('codex', null, 'demo-search')]: [['working', 6]],
  }
  return Object.fromEntries(
    Object.entries(stretches).map(([key, list]) => {
      let to = at - list.reduce((sum, [, minutes]) => sum + minutes, 0) * MINUTE
      const spans = list.map(([doing, minutes]): HistorySpan => {
        const from = to
        to += minutes * MINUTE
        return { from, to, doing }
      })
      return [key, spans]
    }),
  )
}
