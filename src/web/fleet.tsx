import { useState } from 'react'
import { BUSY_STEP_MS, type FleetDay, type FleetFix, type FleetMachine, type Slowed, type Timed } from '../shared/fleet.ts'
import { Chart, Legend, type Series } from './activity.tsx'
import { api } from './api.ts'
import { formatDuration, formatTime } from './format.ts'
import { hourLines, useEachMinute } from './history.tsx'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const SPENT: Series<'lost' | 'worked'>[] = [
  { id: 'lost', label: 'Lost to a busy machine' },
  { id: 'worked', label: 'Work' },
]
const CROWDS: Series<'one' | 'two' | 'more'>[] = [
  { id: 'one', label: 'One heavy job' },
  { id: 'two', label: 'Two' },
  { id: 'more', label: 'Three or more' },
]
const SHOWN = 8

const hoursSaid = (ms: number) => (ms >= 10 * HOUR_MS ? `${Math.round(ms / HOUR_MS)}h` : formatDuration(ms))
/** `47s`, then `2m 36s`, since a minute more or less matters here. */
export function timeSaid(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : seconds < 600 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s` : formatDuration(ms)
}

/** The Health side of the Machines page: how much agents waited because a machine was busy, on what, and what would win it back. */
export function FleetPage() {
  const { value, error } = useEachMinute(api.fleet, 'fleet')
  const [chosen, setChosen] = useState<string | null>(null)
  if (!value) {
    return (
      <section className="act-page" aria-busy={!error}>
        {error ? (
          <div className="empty">
            <h2>No health to show</h2>
            <p>{error}</p>
          </div>
        ) : null}
      </section>
    )
  }
  const { machines } = value
  const machine = machines.find((item) => item.id === chosen) ?? machines[0]
  if (!machine) {
    return (
      <section className="act-page">
        <div className="empty">
          <h2>Nothing heavy has run yet</h2>
          <p>Builds, tests and lints that agents run on your machines are timed here.</p>
        </div>
      </section>
    )
  }
  return (
    <section className="act-page fleet-page">
      {machines.length > 1 ? (
        <div className="segmented fleet-machines" role="group" aria-label="Machine">
          {machines.map((item) => (
            <button key={item.id} type="button" aria-pressed={item === machine} onClick={() => setChosen(item.id)}>
              {item.name}
            </button>
          ))}
        </div>
      ) : null}
      <Days key={machine.id} machine={machine} />
      {machine.slowed.length > 0 ? <Slowdowns slowed={machine.slowed} /> : null}
      {machine.fixes.length > 0 ? <Fixes machine={machine} /> : null}
    </section>
  )
}

/** The day most was lost on, or the last with anything on it. */
export function worstDay(days: FleetDay[]): FleetDay {
  const worst = days.reduce((most, day) => (day.lost > most.lost ? day : most))
  return worst.lost > 0 ? worst : (days.filter((day) => day.spent > 0).at(-1) ?? days.at(-1)!)
}

function Days({ machine: { days } }: { machine: FleetMachine }) {
  const [from, setFrom] = useState<number | null>(null)
  const day = days.find((item) => item.from === from) ?? worstDay(days)
  const sum = (of: 'spent' | 'lost') => days.reduce((total, item) => total + item[of], 0)
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>Agent time on builds and tests</h2>
        <Legend series={SPENT} />
      </div>
      <p className="act-note">
        <b>{hoursSaid(sum('lost'))}</b> lost of {hoursSaid(sum('spent'))}
      </p>
      <Chart
        buckets={days.map((item) => ({ start: item.from, span: 'day', lost: item.lost / MINUTE_MS, worked: (item.spent - item.lost) / MINUTE_MS }))}
        series={SPENT}
        range="6w"
        now={Date.now()}
        linesFor={hourLines}
        say={(minutes) => (minutes === 0 ? '0' : minutes % 60 === 0 ? `${minutes / 60}h` : formatDuration(minutes * MINUTE_MS))}
        chosen={day.from}
        onChoose={setFrom}
      />
      <Day day={day} />
    </div>
  )
}

/** The whole hours of a day that something ran in, at least six of them, as steps of it. */
export function hoursShown(busy: number[]): [from: number, to: number] {
  const hour = HOUR_MS / BUSY_STEP_MS
  const first = busy.findIndex((count) => count > 0)
  if (first === -1) return [0, busy.length]
  const last = busy.reduce((latest, count, index) => (count > 0 ? index : latest), first)
  const from = Math.floor(first / hour) * hour
  const to = Math.min(busy.length, Math.max(from + 6 * hour, Math.ceil((last + 1) / hour) * hour))
  return [Math.max(0, Math.min(from, to - 6 * hour)), to]
}

function Day({ day }: { day: FleetDay }) {
  const [from, to] = hoursShown(day.busy)
  const steps = day.busy.slice(from, to)
  const most = Math.max(...steps)
  const clock = (step: number) => formatTime(new Date(day.from + step * BUSY_STEP_MS).toISOString())
  const hour = HOUR_MS / BUSY_STEP_MS
  const every = steps.length / hour > 12 ? 3 : steps.length / hour > 6 ? 2 : 1
  return (
    <div className="fleet-day">
      <div className="act-panel-head">
        <h3>{new Date(day.from).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
        <Legend series={CROWDS} />
      </div>
      <div className="fleet-steps" role="img" aria-label={`At most ${most} heavy ${most === 1 ? 'job' : 'jobs'} at once`}>
        {steps.map((count, index) => (
          <i
            key={from + index}
            className={count > 2 ? 'more' : count === 2 ? 'two' : 'one'}
            style={{ height: most ? `${(count / Math.max(3, most)) * 100}%` : 0 }}
            title={count ? `${clock(from + index)}: ${count} at once` : undefined}
          />
        ))}
      </div>
      <div className="fleet-hours" aria-hidden="true">
        {steps.flatMap((_, index) =>
          index % (hour * every) === 0
            ? [
                <span key={index} style={{ left: `${(index / steps.length) * 100}%` }}>
                  {clock(from + index)}
                </span>,
              ]
            : [],
        )}
      </div>
    </div>
  )
}

function Slowdowns({ slowed }: { slowed: Slowed[] }) {
  const lines = slowed.slice(0, SHOWN)
  const longest = Math.max(...lines.flatMap(({ alone, one, more }) => [alone.ms, one?.ms ?? 0, more?.ms ?? 0]))
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>What slows down</h2>
        <Legend
          series={[
            { id: 'alone', label: 'Alone' },
            { id: 'one', label: 'With one other' },
            { id: 'more', label: 'With more' },
          ]}
        />
      </div>
      <ul className="fleet-slowed">
        {lines.map((line) => {
          const crowded = line.more ?? line.one!
          const place = ({ ms }: Timed) => `${(ms / longest) * 100}%`
          const dot = (id: 'alone' | 'one' | 'more', timed: Timed | null) =>
            timed ? <i className={id} style={{ left: place(timed) }} title={`${timeSaid(timed.ms)}, from ${timed.jobs} runs`} /> : null
          return (
            <li key={`${line.kind} ${line.project}`}>
              <span className="fleet-kind">
                {line.kind}
                {line.project ? <small> {line.project}</small> : null}
              </span>
              <span className="fleet-dots" aria-hidden="true">
                <span>
                  {dot('alone', line.alone)}
                  {dot('one', line.one)}
                  {dot('more', line.more)}
                </span>
              </span>
              <span className="fleet-times">
                {timeSaid(line.alone.ms)} → <b>{timeSaid(crowded.ms)}</b>
              </span>
              <span className="fleet-lost">{hoursSaid(line.lost)} lost</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

const FIXES: Record<FleetFix['id'], string> = { second: 'A second machine', double: 'Twice the size', turns: 'Heavy jobs taking turns' }
/** An estimate is no better than to the hour. */
const roughly = (ms: number) => (ms >= HOUR_MS ? `${Math.round(ms / HOUR_MS)}h` : `${Math.round(ms / (10 * MINUTE_MS)) * 10}m`)

function Fixes({ machine: { fixes, days, price } }: { machine: FleetMachine }) {
  const lost = days.reduce((sum, day) => sum + day.lost, 0)
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>What would help</h2>
        <span className="act-legend">Estimated from the same jobs run again</span>
      </div>
      <ul className="fleet-fixes">
        {fixes.map((fix) => {
          // Less than a twentieth is within what an estimate can be out by.
          const helps = fix.saved >= lost * 0.05
          return (
            <li key={fix.id}>
              <span>
                {FIXES[fix.id]}
                {helps && fix.atOnce ? <small> {fix.atOnce} at a time</small> : null}
              </span>
              <span className="act-repo-bar" aria-hidden="true">
                <i className="alone" style={{ width: `${helps ? (fix.saved / lost) * 100 : 0}%` }} />
              </span>
              <span className="fleet-saved">{helps ? <b>{roughly(fix.saved)} back</b> : 'No gain'}</span>
              <span className="fleet-lost">
                {fix.id === 'turns'
                  ? 'Free'
                  : price
                    ? `+${new Intl.NumberFormat('en-US', { style: 'currency', currency: price.currency }).format(price.perHour)}/h`
                    : ''}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
