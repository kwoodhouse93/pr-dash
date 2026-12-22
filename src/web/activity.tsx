import { useMemo, useState } from 'react'
import {
  AGENT_OUTCOMES,
  formatSpan,
  summarizeActivity,
  summarizeAgents,
  TASK_NAMES,
  type Activity,
  type ActivityRange,
  type AgentSummary,
  type ActivitySummary,
  type Outcomes,
} from '../shared/activity.ts'
import { providerLabel } from '../shared/agents.ts'

/** Activity shows one of two things: what became of pull requests, or the agents started on them. */
export type ActivityView = 'pulls' | 'agents'

const VIEWS: { id: ActivityView; label: string }[] = [
  { id: 'pulls', label: 'Pull requests' },
  { id: 'agents', label: 'Agents' },
]

/** One thing a chart or a bar counts. `id` is also the class that colours it. */
export type Series<Id extends string> = { id: Id; label: string }

const PULL_SERIES: Series<'merged' | 'reviewed'>[] = [
  { id: 'merged', label: 'Merged' },
  { id: 'reviewed', label: 'Reviewed' },
]

const RANGES: { id: ActivityRange; label: string; phrase: string }[] = [
  { id: '6w', label: '6 weeks', phrase: 'last 6 weeks' },
  { id: '3m', label: '3 months', phrase: 'last 3 months' },
  { id: 'year', label: 'Year', phrase: 'last year' },
]

function day(time: number, year = false): string {
  return new Date(time).toLocaleDateString('en-GB', year ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' })
}

function against(now: number, was: number): string {
  if (now === was) return 'Level with this time last week'
  return `${Math.abs(now - was)} ${now > was ? 'up' : 'down'} on this time last week`
}

/** The axis top and the lines under it: round numbers, three or four of them. */
function scale(peak: number): number[] {
  const step = peak <= 15 ? 5 : peak <= 30 ? 10 : Math.ceil(peak / 3 / 10) * 10
  const top = Math.max(1, Math.ceil(peak / step)) * step
  return Array.from({ length: top / step + 1 }, (_, index) => index * step)
}

/** Which columns carry a date under them: each Monday on the short range, otherwise the first of each month. */
function labelled(buckets: { start: number; span: 'day' | 'week' }[], range: ActivityRange): Set<number> {
  const starts = new Set<number>()
  let month = -1
  for (const bucket of buckets) {
    const date = new Date(bucket.start)
    if (range === '6w') {
      if (date.getDay() === 1) starts.add(bucket.start)
    } else if (date.getMonth() !== month && (bucket.span === 'week' || date.getDay() === 1)) {
      // The first column only names its month when it starts one, so a label is never a part month.
      if (month !== -1 || date.getDate() <= 7) starts.add(bucket.start)
      month = date.getMonth()
    }
  }
  return starts
}

/**
 * A column for each day or week, with the series stacked from the first at the bottom. `linesFor` gives the axis for the
 * tallest column and `say` puts an amount in words. With `onChoose` each column is a button, and `chosen` is the one pressed.
 */
export function Chart<Id extends string>({
  buckets,
  series,
  range,
  now,
  linesFor = scale,
  say = String,
  chosen,
  onChoose,
}: {
  buckets: (Record<Id, number> & { start: number; span: 'day' | 'week' })[]
  series: Series<Id>[]
  range: ActivityRange
  now: number
  linesFor?: (peak: number) => number[]
  say?: (amount: number) => string
  chosen?: number
  onChoose?: (start: number) => void
}) {
  const Column = onChoose ? 'button' : 'div'
  const lines = linesFor(Math.max(...buckets.map((bucket) => series.reduce((sum, { id }) => sum + bucket[id], 0))))
  const top = lines.at(-1)!
  const labels = labelled(buckets, range)
  const current = buckets.at(-1)?.start
  return (
    <div className="act-chart" data-range={range}>
      <div className="act-plot">
        {lines.map((value) => (
          <span key={value} className="act-line" style={{ bottom: `${(value / top) * 100}%` }}>
            <span>{say(value)}</span>
          </span>
        ))}
        <div className="act-cols">
          {buckets.map((bucket, index) => {
            const when =
              bucket.span === 'week'
                ? `Week of ${day(bucket.start)}`
                : new Date(bucket.start).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
            const live = bucket.start === current && bucket.start <= now
            return (
              <Column
                key={bucket.start}
                {...(onChoose ? { type: 'button' as const, 'aria-pressed': chosen === bucket.start, onClick: () => onChoose(bucket.start) } : {})}
                className={`act-col${live ? ' now' : ''}${index > buckets.length * 0.6 ? ' late' : ''}`}
                tabIndex={0}
                aria-label={`${when}: ${series.map(({ id, label }) => `${say(bucket[id])} ${label.toLowerCase()}`).join(', ')}`}
              >
                {[...series]
                  .reverse()
                  .map(({ id }) => (bucket[id] > 0 ? <i key={id} className={id} style={{ height: `${(bucket[id] / top) * 100}%` }} /> : null))}
                <span className="act-tip" aria-hidden="true">
                  <b>{when}</b>
                  {series.map(({ id, label }) => (
                    <span key={id}>
                      <i className={id} />
                      {say(bucket[id])} {label.toLowerCase()}
                    </span>
                  ))}
                </span>
                {labels.has(bucket.start) ? (
                  <span className="act-date">
                    {range === '6w' ? day(bucket.start) : new Date(bucket.start).toLocaleDateString('en-GB', { month: 'short' })}
                  </span>
                ) : null}
              </Column>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export function Legend<Id extends string>({ series }: { series: Series<Id>[] }) {
  return (
    <p className="act-legend">
      {series.map(({ id, label }) => (
        <span key={id}>
          <i className={id} aria-hidden="true" />
          {label}
        </span>
      ))}
    </p>
  )
}

/** A named bar for each row, split by series, all to the scale of the longest. */
function Bars<Id extends string>({
  rows,
  series,
  phrase,
}: {
  rows: (Record<Id, number> & { id: string; name: string })[]
  series: Series<Id>[]
  phrase: string
}) {
  const total = (row: Record<Id, number>) => series.reduce((sum, { id }) => sum + row[id], 0)
  const most = Math.max(1, ...rows.map(total))
  if (rows.length === 0) return <p className="act-note">Nothing in the {phrase}.</p>
  return (
    <ul className="act-repos">
      {rows.map((row) => (
        <li
          key={row.id}
          title={`${row.name}: ${series
            .filter(({ id }) => row[id] > 0)
            .map(({ id, label }) => `${row[id]} ${label.toLowerCase()}`)
            .join(', ')}`}
        >
          <span className="act-repo-name">{row.name}</span>
          <span className="act-repo-bar" aria-hidden="true">
            {series.map(({ id }) => (row[id] > 0 ? <i key={id} className={id} style={{ width: `${(row[id] / most) * 100}%` }} /> : null))}
          </span>
          <span className="act-repo-count">{total(row)}</span>
        </li>
      ))}
    </ul>
  )
}

function Records({ records }: { records: ActivitySummary['records'] }) {
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>Records</h2>
      </div>
      <ul className="act-records">
        {records.map((record) => (
          <li key={record.id}>
            <span>
              {record.label}
              <em>{record.url ? <a href={record.url}>{record.detail}</a> : record.detail}</em>
            </span>
            <b>{record.value}</b>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Tile({ label, kind, value, detail }: { label: string; kind?: string; value: string; detail: string }) {
  return (
    <div className="act-tile">
      <p className="act-tile-label">
        {kind ? <i className={kind} aria-hidden="true" /> : null}
        {label}
      </p>
      <p className="act-tile-value">{value}</p>
      <p className="act-tile-detail">{detail}</p>
    </div>
  )
}

function Pulls({ summary, range, phrase, now }: { summary: ActivitySummary; range: ActivityRange; phrase: string; now: number }) {
  return (
    <>
      <div className="act-tiles">
        <Tile label="Merged" kind="merged" value={String(summary.week.merged)} detail={against(summary.week.merged, summary.lastWeek.merged)} />
        <Tile label="Reviewed" kind="reviewed" value={String(summary.week.reviewed)} detail={against(summary.week.reviewed, summary.lastWeek.reviewed)} />
        <Tile
          label="Ready to merged"
          value={summary.readyToMerged == null ? 'None yet' : formatSpan(summary.readyToMerged)}
          detail={summary.readyToMerged == null ? `No merges timed in the ${phrase}` : `Median, ${phrase}`}
        />
        <Tile
          label="Review turnaround"
          value={summary.readyToReviewed == null ? 'None yet' : formatSpan(summary.readyToReviewed)}
          detail={summary.readyToReviewed == null ? `No reviews timed in the ${phrase}` : `Median from ready to your first review, ${phrase}`}
        />
      </div>

      <div className="panel act-panel">
        <div className="act-panel-head">
          <h2>{range === 'year' ? 'Each week' : 'Each day'}</h2>
          <Legend series={PULL_SERIES} />
        </div>
        <Chart buckets={summary.buckets} series={PULL_SERIES} range={range} now={now} />
      </div>

      <div className="act-pair">
        <Records records={summary.records} />
        <div className="panel act-panel">
          <div className="act-panel-head">
            <h2>By repository</h2>
            <p className="act-note">{phrase}</p>
          </div>
          <Bars rows={summary.repos.map((repo) => ({ ...repo, id: repo.repo, name: repo.repoName }))} series={PULL_SERIES} phrase={phrase} />
        </div>
      </div>
    </>
  )
}

function Agents({
  summary,
  range,
  phrase,
  now,
  environments,
}: {
  summary: AgentSummary
  range: ActivityRange
  phrase: string
  now: number
  environments: Record<string, string>
}) {
  const place = (provider: Parameters<typeof providerLabel>[0], environmentId: string | null) =>
    environmentId ? `${providerLabel(provider)} on ${environments[environmentId] ?? 'another machine'}` : providerLabel(provider)
  const bars: { title: string; rows: (Outcomes & { id: string; name: string })[] }[] = [
    { title: 'By task', rows: summary.tasks.map((row) => ({ ...row, id: row.task, name: TASK_NAMES[row.task] })) },
    {
      title: 'Where they ran',
      rows: summary.places.map((row) => ({ ...row, id: `${row.provider} ${row.environmentId ?? ''}`, name: place(row.provider, row.environmentId) })),
    },
    { title: 'By repository', rows: summary.repos.map((row) => ({ ...row, id: row.repo, name: row.repoName })) },
  ]
  return (
    <>
      <div className="act-tiles">
        <Tile label="Started" kind="agents" value={String(summary.week)} detail={against(summary.week, summary.lastWeek)} />
        <Tile
          label="Finished"
          kind="finished"
          value={summary.finishedShare == null ? 'None yet' : `${Math.round(summary.finishedShare * 100)}%`}
          detail={summary.finishedShare == null ? `None has ended in the ${phrase}` : `Of those that ended, ${phrase}`}
        />
        <Tile
          label="Time to finish"
          value={summary.timeToFinish == null ? 'None yet' : formatSpan(summary.timeToFinish)}
          detail={summary.timeToFinish == null ? `None finished in the ${phrase}` : `Median, ${phrase}`}
        />
        <Tile
          label="Pull requests helped"
          value={String(summary.helped)}
          detail={summary.helped === 0 ? `No agents in the ${phrase}` : `${summary.helpedMerged} of them since merged, ${phrase}`}
        />
      </div>

      <div className="panel act-panel">
        <div className="act-panel-head">
          <h2>{range === 'year' ? 'Each week' : 'Each day'}</h2>
          <Legend series={AGENT_OUTCOMES} />
        </div>
        <Chart buckets={summary.buckets} series={AGENT_OUTCOMES} range={range} now={now} />
      </div>

      <div className="act-pair">
        <Records records={summary.records} />
        <div className="act-stack">
          {bars.map(({ title, rows }) => (
            <div key={title} className="panel act-panel">
              <div className="act-panel-head">
                <h2>{title}</h2>
                <p className="act-note">{phrase}</p>
              </div>
              <Bars rows={rows} series={AGENT_OUTCOMES} phrase={phrase} />
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

/**
 * Your merges and reviews over time, or the agents you started. `activity` is null until it has loaded.
 * `environments` names the T3 Code environments that are known, by id.
 */
export function ActivityPage({
  activity,
  now,
  view,
  onView,
  environments = {},
}: {
  activity: Activity | null
  now: number
  view: ActivityView
  onView: (view: ActivityView) => void
  environments?: Record<string, string>
}) {
  const [range, setRange] = useState<ActivityRange>('6w')
  // The day decides every figure here, so the clock only matters when it changes the hour.
  const hour = Math.floor(now / 3_600_000)
  const pulls = useMemo(() => (activity ? summarizeActivity(activity, now, range) : null), [activity, hour, range])
  const agents = useMemo(() => (activity ? summarizeAgents(activity, now, range) : null), [activity, hour, range])
  if (!pulls || !agents) return <section className="act-page" aria-busy="true" />
  const phrase = RANGES.find((item) => item.id === range)!.phrase
  const since = view === 'agents' ? agents.since : pulls.since
  return (
    <section className="act-page">
      <div className="act-bar">
        <div className="segmented" role="group" aria-label="Activity of">
          {VIEWS.map((item) => (
            <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => onView(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        {since == null ? null : (
          <div className="segmented" role="group" aria-label="Range">
            {RANGES.map((item) => (
              <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => setRange(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {since == null ? (
        <div className="empty">
          <h2>Nothing on record yet</h2>
          <p>
            {view === 'agents'
              ? 'Agents you start from the dashboard are counted here from now on.'
              : 'Your merges and the reviews you submit are counted here from now on.'}
          </p>
        </div>
      ) : (
        <>
          <div className="act-head">
            <h2>This week</h2>
            <p className="act-since">
              {view === 'agents'
                ? `${agents.total} agent${agents.total === 1 ? '' : 's'} started since ${day(since, true)}`
                : `${pulls.total.merged} merged and ${pulls.total.reviewed} reviewed since ${day(since, true)}`}
            </p>
          </div>
          {view === 'agents' ? (
            <Agents summary={agents} range={range} phrase={phrase} now={now} environments={environments} />
          ) : (
            <Pulls summary={pulls} range={range} phrase={phrase} now={now} />
          )}
        </>
      )}
    </section>
  )
}
