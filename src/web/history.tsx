import { type PointerEvent, type ReactNode, useEffect, useState } from 'react'
import { sourceLabel } from '../shared/agent-threads.ts'
import {
  type Doing,
  type HistoryDay,
  type HistoryDays,
  type HistoryPlace,
  type HistorySession,
  type HistorySpan,
  type HistoryUsage,
  USAGE_STEP_MS,
} from '../shared/history.ts'
import { formatTokens, tokensSaid, tokenTotal } from '../shared/tokens.ts'
import { Chart, Legend, type Series } from './activity.tsx'
import { api } from './api.ts'
import { hearing } from './changes.ts'
import { formatDuration, formatTime } from './format.ts'
import { PrLink } from './pr-links.tsx'

/** Agents shows one of two things: every session there is now, or what ran before. */
export type AgentsView = 'now' | 'history'

const MINUTE_MS = 60_000

const SPENT: Series<'working' | 'waiting'>[] = [
  { id: 'working', label: 'Working' },
  { id: 'waiting', label: 'Waiting for you' },
]
const SPANS: Series<Doing>[] = [...SPENT, { id: 'idle', label: 'Between turns' }]
const DOING: Record<Doing, string> = { working: 'Working', waiting: 'Waiting', idle: 'Between turns' }

const minutesSaid = (minutes: number) => formatDuration(minutes * MINUTE_MS)
/** Whole hours without their minutes, so an axis says `4h`. */
const spentSaid = (minutes: number) => (minutes === 0 ? '0' : minutes % 60 === 0 ? `${minutes / 60}h` : minutesSaid(minutes))

/** The lines under a day's minutes, on whole hours: three or four of them. */
export function hourLines(peak: number): number[] {
  const hours = peak / 60
  const step = [1, 2, 4, 6, 12, 24, 48].find((size) => hours <= size * 4) ?? Math.ceil(hours / 4 / 24) * 24
  const top = Math.max(1, Math.ceil(hours / step))
  return Array.from({ length: top + 1 }, (_, index) => index * step * 60)
}

/** A day's midnight in this browser, which is where its column stands. */
function midnightOf(day: string): number {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year!, month! - 1, date!).getTime()
}

/** `children` are the choices of the Now side. */
export function AgentsTabs({ view, onView, children }: { view: AgentsView; onView: (view: AgentsView) => void; children?: ReactNode }) {
  return (
    <div className="agents-tabs">
      <div className="segmented" role="group" aria-label="Agents">
        <button type="button" aria-pressed={view === 'now'} onClick={() => onView('now')}>
          Now
        </button>
        <button type="button" aria-pressed={view === 'history'} onClick={() => onView('history')}>
          History
        </button>
      </div>
      {view === 'now' ? children : null}
    </div>
  )
}

/** Reads something now and once a minute, which is how often it is written. What was read stands when a later read fails. */
function useEachMinute<T>(read: (() => Promise<T>) | null, of: string): { value: T | null; error: string | null } {
  const [state, setState] = useState<{ of: string; value: T | null; error: string | null }>({ of, value: null, error: null })
  useEffect(() => {
    if (!read) return
    let stopped = false
    const load = async () => {
      if (!hearing()) return
      try {
        const value = await read()
        if (!stopped) setState({ of, value, error: null })
      } catch (caught) {
        const error = caught instanceof Error ? caught.message : 'Could not read the history'
        if (!stopped) setState((current) => ({ of, value: current.of === of ? current.value : null, error }))
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), MINUTE_MS)
    document.addEventListener('visibilitychange', load)
    return () => {
      stopped = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [of, read === null])
  return state.of === of ? state : { value: null, error: null }
}

export function HistoryPage() {
  const { value: days, error } = useEachMinute(api.history, 'days')
  // Until another is picked, today, which moves on at midnight.
  const [chosen, setChosen] = useState<string | null>(null)
  const today = days?.days.at(-1)?.day ?? null
  const day = days?.days.some((item) => item.day === chosen) ? chosen : today
  const shown = useEachMinute(day && days?.since ? () => api.historyDay(day) : null, day ?? '')
  if (!days) {
    return error ? (
      <section className="act-page">
        <div className="empty">
          <h2>No history to show</h2>
          <p>{error}</p>
        </div>
      </section>
    ) : (
      <section className="act-page" aria-busy="true" />
    )
  }
  if (!days.since) {
    return (
      <section className="act-page">
        <div className="empty">
          <h2>Nothing on record yet</h2>
          <p>
            While PR Dash is running it writes down once a minute which agents are going and how busy each machine is. The first of it shows here in a minute.
          </p>
        </div>
      </section>
    )
  }
  return (
    <section className="act-page">
      <DaysChart days={days} day={day!} onDay={(next) => setChosen(next === today ? null : next)} />
      {shown.value ? (
        <Day shown={shown.value} today={day === today} />
      ) : (
        <div className="panel act-panel" aria-busy={shown.error === null}>
          {shown.error ? <p className="act-note">{shown.error}</p> : null}
        </div>
      )}
    </section>
  )
}

function DaysChart({ days, day, onDay }: { days: HistoryDays; day: string; onDay: (day: string) => void }) {
  const buckets = days.days.map((item) => ({ start: midnightOf(item.day), span: 'day' as const, working: item.working, waiting: item.waiting }))
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>Agent time each day</h2>
        <Legend series={SPENT} />
      </div>
      <Chart
        buckets={buckets}
        series={SPENT}
        range="6w"
        now={Date.now()}
        linesFor={hourLines}
        say={spentSaid}
        chosen={midnightOf(day)}
        onChoose={(start) => onDay(days.days[buckets.findIndex((bucket) => bucket.start === start)]!.day)}
      />
    </div>
  )
}

/** What the day came to, in a sentence. Agents side by side each count, so it can be more than a day. */
export function daySummary(day: HistoryDay): string {
  const sessions = day.places.flatMap((place) => place.sessions)
  if (sessions.length === 0) return 'No agents worked.'
  const sum = (of: 'working' | 'waiting') => sessions.reduce((total, session) => total + session[of], 0)
  const waited = sum('waiting')
  return `${sessions.length} session${sessions.length === 1 ? '' : 's'} worked for ${minutesSaid(sum('working'))}${sessions.length === 1 ? '' : ' between them'}${
    waited ? ` and waited for you for ${minutesSaid(waited)}` : ''
  }.`
}

function Day({ shown, today }: { shown: HistoryDay; today: boolean }) {
  const { from, to } = shown
  const [at, setAt] = useState<number | null>(null)
  const date = new Date(from).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  const across = (time: number) => `${((Math.min(to, Math.max(from, time)) - from) / (to - from)) * 100}%`

  // Every row's middle column is as wide as the axis's, so the pointer is at the same time in all of them.
  function follow(event: PointerEvent<HTMLElement>) {
    const track = event.currentTarget.querySelector('.history-track')?.getBoundingClientRect()
    if (!track || event.clientX < track.left || event.clientX > track.right || track.width === 0) return setAt(null)
    setAt(from + ((event.clientX - track.left) / track.width) * (to - from))
  }

  const cross = at === null ? null : <span className="history-cross" style={{ left: across(at) }} aria-hidden="true" />
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>{today ? `Today, ${date}` : date}</h2>
        <Legend series={SPANS} />
      </div>
      <p className="act-note">
        {daySummary(shown)}
        {shown.idle ? ` ${shown.idle} more ${shown.idle === 1 ? 'was' : 'were'} open without working.` : null}
      </p>
      {shown.places.length === 0 ? null : (
        <div className="history-day" onPointerMove={follow} onPointerLeave={() => setAt(null)}>
          <div className="history-row history-axis" aria-hidden="true">
            <span />
            <div className="history-track">
              {[0, 6, 12, 18, 24].map((hour) => {
                const time = hour === 24 ? to : new Date(from).setHours(hour)
                return (
                  <span key={hour} style={{ left: across(time) }}>
                    {String(hour).padStart(2, '0')}:00
                  </span>
                )
              })}
              {cross}
            </div>
            <span className="history-figure">{at === null ? '' : formatTime(new Date(at).toISOString())}</span>
          </div>
          {shown.places.map((place) => (
            <Place key={place.id} place={place} at={at} from={from} to={to} across={across} cross={cross} />
          ))}
        </div>
      )}
    </div>
  )
}

type Track = { at: number | null; from: number; to: number; across: (time: number) => string; cross: ReactNode }

function Place({ place, ...track }: { place: HistoryPlace } & Track) {
  return (
    <section className="history-place" aria-label={place.name}>
      <h3>{place.name}</h3>
      {place.usage.length > 0 ? (
        <>
          <Usage label="CPU" usage={place.usage} of={(point) => point.cpu} {...track} />
          <Usage label="Memory" usage={place.usage} of={(point) => point.memory} {...track} />
        </>
      ) : null}
      {place.sessions.map((session) => (
        <Session key={session.key} session={session} {...track} />
      ))}
      {place.sessions.length === 0 ? <p className="history-none">No agents worked here</p> : null}
    </section>
  )
}

const percent = (share: number) => `${Math.round(share * 100)}%`

/** The line of one resource through the day, broken where the machine was not heard from. */
export function usagePath(usage: HistoryUsage[], of: (point: HistoryUsage) => number, from: number, to: number): string {
  let last = -Infinity
  return usage
    .map((point) => {
      const x = (time: number) => (((time - from) / (to - from)) * 1000).toFixed(1)
      const y = (99 - Math.min(1, Math.max(0, of(point))) * 98).toFixed(1)
      const joined = point.at - last <= USAGE_STEP_MS
      last = point.at
      return `${joined ? 'L' : 'M'}${x(point.at)} ${y}L${x(point.at + USAGE_STEP_MS)} ${y}`
    })
    .join('')
}

function Usage({ label, usage, of, at, from, to, cross }: { label: string; usage: HistoryUsage[]; of: (point: HistoryUsage) => number } & Track) {
  const top = percent(Math.max(...usage.map(of)))
  const then = at === null ? null : usage.find((point) => point.at <= at && at < point.at + USAGE_STEP_MS)
  return (
    <div className="history-row history-usage">
      <span className="history-name">{label}</span>
      <div className="history-track" role="img" aria-label={`${label}, at most ${top}`}>
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          <path d={usagePath(usage, of, from, to)} />
        </svg>
        {cross}
      </div>
      <span className="history-figure">{at === null ? `peak ${top}` : then ? percent(of(then)) : '–'}</span>
    </div>
  )
}

const clock = (time: number) => formatTime(new Date(time).toISOString())
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

/** A session's day in words, for a reader that cannot see its bar and as what its bar says when pointed at. */
export function sessionSummary({ spans, working, waiting }: HistorySession): string {
  const first = spans[0]
  if (!first) return 'Its provider has not said how long it took.'
  const between = `${clock(first.from)} to ${clock(spans.at(-1)!.to)}`
  return `${between}: worked for ${minutesSaid(working)}${waiting ? `, waited for you for ${minutesSaid(waiting)}` : ''}`
}

const during = (spans: HistorySpan[], at: number) => spans.find((span) => span.from <= at && at < span.to)

function Session({ session, at, across, cross, from, to }: { session: HistorySession } & Track) {
  const { spans, source, repo, number } = session
  const then = at === null ? undefined : during(spans, at)
  return (
    <div className="history-row history-session">
      <div className="history-name">
        <span title={session.title}>{session.title}</span>
        <span className="history-sub">
          {sourceLabel(source)}
          {repo && number !== null ? (
            <>
              {' · '}
              <PrLink className="external" url={`https://github.com/${repo}/pull/${number}`}>
                #{number}
              </PrLink>
            </>
          ) : null}
          {session.reportedCostUsd === null ? null : ` · ${dollars.format(session.reportedCostUsd)}`}
          {session.tokens ? <span title={`The whole session, ${tokensSaid(session.tokens)}`}> · {formatTokens(tokenTotal(session.tokens))} tokens</span> : null}
        </span>
      </div>
      <div className="history-track" role="img" aria-label={sessionSummary(session)}>
        {spans.map((span) => (
          <i key={span.from} className={span.doing} style={{ left: across(span.from), width: `${((span.to - span.from) / (to - from)) * 100}%` }} />
        ))}
        {spans.length === 0 ? <i className="untimed" style={{ left: across(session.startedAt) }} title={sessionSummary(session)} /> : null}
        {cross}
      </div>
      <span className="history-figure">{at === null ? (spans.length ? minutesSaid(session.working) : '–') : then ? DOING[then.doing] : ''}</span>
    </div>
  )
}
