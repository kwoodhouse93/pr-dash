import { type FormEvent, useEffect, useState } from 'react'
import type { DeployStep, ShipRow, ShipStatus, TrainDay, TrainLine, TrainRun, TrainsSnapshot, TrainStage } from '../shared/trains.ts'
import { api } from './api.ts'
import { formatAgo, formatClock, formatDuration, formatExact, formatTime } from './format.ts'
import { Icon } from './icons.tsx'
import { PrLink } from './pr-links.tsx'
import { RepoIcon } from './repo-mark.tsx'

const STAGE_LABELS: Record<TrainStage, string> = {
  waiting: 'Waiting for approval',
  deploying: 'Deploying',
  shipped: 'Shipped',
  stopped: 'Stopped',
  cancelled: 'Cancelled or replaced',
}

const STAGE_DOTS: Record<TrainStage, string> = { waiting: 'live', deploying: 'live', shipped: 'done', stopped: 'failed', cancelled: 'cancelled' }

const STEP_DOTS: Record<DeployStep['state'], string> = { waiting: '', running: 'live', done: 'done', skipped: 'cancelled', failed: 'failed' }

const weekdayTime = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })

/** When the next train is cut: the time, and how long until it when that is today. */
export function cutLabel(iso: string, now: number): string {
  const at = Date.parse(iso)
  if (new Date(at).toDateString() !== new Date(now).toDateString()) return weekdayTime.format(at)
  return `${formatTime(iso)}, in ${formatDuration(at - now)}`
}

/** A dot in the top bar when one of your pull requests is in a train that waits for approval, so someone needs to look. */
export function ReleasesButton({ trains, pressed, onClick }: { trains: TrainsSnapshot | null; pressed: boolean; onClick: () => void }) {
  const waiting = trains?.shipping.filter((row) => row.status === 'waiting').length ?? 0
  const deploying = trains?.lines.some((line) => line.current?.stage === 'deploying') ?? false
  const label = waiting > 0 ? `Releases · ${waiting} of your pull requests wait for approval` : deploying ? 'Releases · a train is deploying' : 'Releases'
  return (
    <button
      type="button"
      className="tool-btn"
      data-state={deploying ? 'active' : undefined}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon name="train" />
      {waiting > 0 ? <span className="pip waiting" /> : null}
    </button>
  )
}

/** A clock that ticks every second while `active`, so a deploy's timers move as you watch. */
function useTicker(active: boolean): number {
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return tick
}

export function ReleasesPage({ trains, now: pageNow, onSettings }: { trains: TrainsSnapshot | null; now: number; onSettings: () => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const deploying = trains?.lines.some((line) => line.current?.stage === 'deploying') ?? false
  const tick = useTicker(deploying)
  const now = deploying ? Math.max(pageNow, tick) : pageNow
  if (!trains) {
    return (
      <div className="queue-page releases-page">
        <div className="empty">
          <h2>Loading the trains</h2>
        </div>
      </div>
    )
  }
  if (!trains.source) {
    return (
      <div className="queue-page releases-page">
        <div className="empty">
          <h2>No release trains set up</h2>
          <p>Point the dashboard at your team's train config to see what is live, what is waiting and where your merged pull requests are.</p>
          <p>
            <button type="button" className="primary" onClick={onSettings}>
              Open Settings
            </button>
          </p>
        </div>
      </div>
    )
  }
  const opened = trains.lines.find((line) => line.repo === open) ?? null
  const needs = needsYou(trains, now)
  return (
    <div className="queue-page releases-page">
      {trains.error ? <p className="queue-error">{trains.error}</p> : null}
      {needs.length > 0 ? <NeedsYou needs={needs} /> : null}
      {trains.lines.length > 0 ? (
        <div className="release-cards">
          {trains.lines.map((line) => (
            <RepoCard key={line.repo} line={line} now={now} open={line.repo === open} onToggle={() => setOpen(line.repo === open ? null : line.repo)} />
          ))}
        </div>
      ) : null}
      {opened ? <TrainDetails line={opened} now={now} /> : null}
      <Shipping rows={trains.shipping} lines={trains.lines} now={now} />
      {trains.readAt ? <p className="releases-read">Read from GitHub {formatAgo(trains.readAt, now)}.</p> : null}
    </div>
  )
}

export type Need = { id: string; tone: 'busy' | 'bad'; text: string; detail: string | null; href: string | null; action: string | null }

/** What wants you now: a train with your work in it waiting for approval, your pull request failing staging, or a hold keeping yours back. */
export function needsYou(trains: TrainsSnapshot, now: number): Need[] {
  const needs: Need[] = []
  const numbers = (rows: ShipRow[]) => rows.map((row) => `#${row.number}`).join(', ')
  for (const line of trains.lines) {
    const current = line.current
    if (current?.stage === 'waiting') {
      const mine = trains.shipping.filter((row) => row.repo === line.repo && row.status === 'waiting' && row.train === current.tag)
      if (mine.length > 0) {
        needs.push({
          id: `waiting:${line.repo}`,
          tone: 'busy',
          text: `${current.tag} has waited ${formatDuration(now - Date.parse(current.startedAt))} for approval`,
          detail: `${line.name} · ${numbers(mine)} ${mine.length === 1 ? 'is' : 'are'} yours`,
          href: current.url,
          action: 'Review in GitHub',
        })
      }
    }
    if (line.hold) {
      const mine = trains.shipping.filter((row) => row.repo === line.repo && row.status === 'ready')
      if (mine.length > 0) {
        needs.push({
          id: `held:${line.repo}`,
          tone: 'bad',
          text: `${line.name} trains are held`,
          detail: `${numbers(mine)} of yours ${mine.length === 1 ? 'waits' : 'wait'}${line.hold.reason ? ` · ${line.hold.reason}` : ''}`,
          href: null,
          action: null,
        })
      }
    }
  }
  const failing = new Map<string, ShipRow[]>()
  for (const row of trains.shipping.filter((item) => item.status === 'failed')) {
    const id = `${row.repo}:${row.job ?? row.detail ?? ''}`
    failing.set(id, [...(failing.get(id) ?? []), row])
  }
  for (const [id, rows] of failing) {
    const newest = [...rows].sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
    const name = trains.lines.find((line) => line.repo === newest[0]!.repo)?.name ?? newest[0]!.repo.split('/')[1]
    const href = newest.find((row) => row.detailUrl)?.detailUrl ?? null
    needs.push({
      id: `failed:${id}`,
      tone: 'bad',
      text: `${newest[0]!.job ?? 'Staging checks'} ${newest[0]!.job ? 'is' : 'are'} failing on ${name}`,
      detail: rows.length === 1 ? `Holding back ${numbers(newest)}` : `Holding back ${rows.length} of yours: ${numbers(newest)}`,
      href,
      action: href ? (rows.length === 1 ? 'Open the job' : 'Open the latest job') : null,
    })
  }
  return needs
}

function NeedsYou({ needs }: { needs: Need[] }) {
  return (
    <section className="release-needs" aria-label="Needs you">
      {needs.map((need) => (
        <div key={need.id} className={`release-need ${need.tone}`}>
          <div>
            <strong>{need.text}</strong>
            {need.detail ? <span>{need.detail}</span> : null}
          </div>
          {need.href && need.action ? (
            <a className="ghost release-need-action" href={need.href} target="_blank" rel="noreferrer">
              {need.action}
            </a>
          ) : null}
        </div>
      ))}
    </section>
  )
}

/** A train run counts as a slot's when it starts this soon after it. A later one stands on its own. */
const SLOT_GRACE_MS = 30 * 60 * 1000

export type DayStop = { at: string; stage: TrainStage | null; tag: string | null; past: boolean; next: boolean }

/**
 * One stop for each of today's train times, in order: a slot, taking the train that started in it, or a train that
 * ran off schedule. `next` is the cut to come, or null when trains are held.
 */
export function dayStops(day: TrainDay, next: string | null, now: number): DayStop[] {
  const runs = [...day.runs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const taken = new Set<TrainDay['runs'][number]>()
  const stops: DayStop[] = day.slots.map((slot) => {
    const at = Date.parse(slot)
    const run = runs.find((item) => !taken.has(item) && Date.parse(item.at) >= at - 5 * 60 * 1000 && Date.parse(item.at) < at + SLOT_GRACE_MS)
    if (run) taken.add(run)
    return { at: slot, stage: run?.stage ?? null, tag: run?.tag ?? null, past: at <= now, next: slot === next }
  })
  for (const run of runs.filter((item) => !taken.has(item))) {
    stops.push({ at: run.at, stage: run.stage, tag: run.tag, past: true, next: false })
  }
  return stops.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

function DayStrip({ day, next, now }: { day: TrainDay; next: string | null; now: number }) {
  const stops = dayStops(day, next, now)
  const shipped = stops.filter((stop) => stop.stage === 'shipped').length
  return (
    <span className="release-day" role="img" aria-label={`Today: ${stops.length} trains scheduled or run, ${shipped} shipped`}>
      {stops.map((stop, index) => (
        <span key={stop.at} className={`release-day-stop${stop.next ? ' next' : ''}`}>
          {index > 0 ? <span className={`release-day-link${stop.past ? '' : ' ahead'}`} /> : null}
          <span
            className={stop.stage ? `queue-dot ${STAGE_DOTS[stop.stage]}` : stop.past ? 'release-day-speck' : 'queue-dot open'}
            title={stop.tag && stop.stage ? `${stop.tag} · ${STAGE_LABELS[stop.stage]}` : stop.past ? 'No train ran' : undefined}
          />
          <span className="release-day-time">{formatTime(stop.at)}</span>
        </span>
      ))}
    </span>
  )
}

type CardState = { dot: '' | 'done' | 'live' | 'failed'; title: string; note: string | null }

/** The one thing to know about a repository's trains right now. */
export function cardState(line: TrainLine): CardState {
  if (line.error) return { dot: 'failed', title: 'Could not read', note: line.error }
  if (line.hold) return { dot: 'failed', title: 'Held', note: `by ${line.hold.by}${line.hold.reason ? `: ${line.hold.reason}` : ''}` }
  const current = line.current
  if (current?.stage === 'waiting') return { dot: 'live', title: 'Waiting for approval', note: `${current.tag} · ${changes(current.pulls.length)}` }
  if (current) {
    const done = current.steps.filter((step) => step.state === 'done' || step.state === 'skipped').length
    const progress = current.steps.length > 0 ? `${done} of ${current.steps.length} steps` : changes(current.pulls.length)
    return { dot: 'live', title: 'Deploying', note: `${current.tag} · ${progress}` }
  }
  if (line.unshipped === 0) return { dot: 'done', title: 'Up to date', note: null }
  return {
    dot: '',
    title: 'No train running',
    note: line.unshipped == null ? null : `${line.unshipped} ${line.unshipped === 1 ? 'commit' : 'commits'} not live yet`,
  }
}

function changes(count: number): string {
  return `${count} ${count === 1 ? 'change' : 'changes'}`
}

function RepoCard({ line, now, open, onToggle }: { line: TrainLine; now: number; open: boolean; onToggle: () => void }) {
  const state = cardState(line)
  return (
    <button type="button" className="release-card" aria-expanded={open} onClick={onToggle}>
      <span className="release-card-repo">
        <RepoIcon repo={line.repo} />
        {line.name}
      </span>
      <span className="release-card-state">
        <span className={`queue-dot ${state.dot}`} aria-hidden="true" />
        {state.title}
      </span>
      {state.note ? <span className="release-card-note">{state.note}</span> : null}
      <span className="release-card-meta">
        {line.live ? (
          <span>
            Live {line.live.tag ?? line.live.sha.slice(0, 7)}
            {line.live.at ? `, ${formatAgo(line.live.at, now)}` : ''}
          </span>
        ) : null}
        {line.nextCut ? <span>{line.hold ? 'Next train held' : `Next train ${cutLabel(line.nextCut, now)}`}</span> : null}
      </span>
      {line.day ? <DayStrip day={line.day} next={line.hold ? null : line.nextCut} now={now} /> : null}
    </button>
  )
}

function TrainDetails({ line, now }: { line: TrainLine; now: number }) {
  const [history, setHistory] = useState(false)
  const current = line.current
  return (
    <section className="release-details" aria-label={`${line.name} trains`}>
      {current ? (
        <>
          <h2 className="queue-label">
            <a href={current.url} target="_blank" rel="noreferrer">
              {current.tag}
            </a>
            <span>cut {formatAgo(current.startedAt, now)}</span>
          </h2>
          {current.steps.length > 0 ? <Steps steps={current.steps} now={now} /> : null}
          {current.pulls.length > 0 ? (
            <ol className="queue-rows">
              {current.pulls.map((pull) => (
                <li key={pull.sha}>
                  <div className="queue-row">
                    {pull.number != null ? (
                      <PrLink className="queue-row-main" url={`https://github.com/${line.repo}/pull/${pull.number}`}>
                        <span className="queue-num">#{pull.number}</span>
                        <span className="queue-row-title">{pull.title}</span>
                      </PrLink>
                    ) : (
                      <a className="queue-row-main" href={`https://github.com/${line.repo}/commit/${pull.sha}`} target="_blank" rel="noreferrer">
                        <span className="queue-num">{pull.sha.slice(0, 7)}</span>
                        <span className="queue-row-title">{pull.title}</span>
                      </a>
                    )}
                    {pull.author ? <span className="queue-took">{pull.author}</span> : null}
                  </div>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      ) : (
        <p className="release-empty">No train is waiting or deploying.</p>
      )}
      {line.recent.length > 0 ? (
        <>
          <button type="button" className="ghost release-toggle" aria-expanded={history} onClick={() => setHistory((shown) => !shown)}>
            {history ? 'Hide recent trains' : `Recent trains (${line.recent.length})`}
          </button>
          {history ? <Recent runs={line.recent} now={now} /> : null}
        </>
      ) : null}
    </section>
  )
}

type ShipGroup = { id: string; title: string; statuses: ShipStatus[]; folded: boolean }

const SHIP_GROUPS: ShipGroup[] = [
  { id: 'train', title: 'In a train', statuses: ['waiting', 'deploying'], folded: false },
  { id: 'ready', title: 'Ready for the next train', statuses: ['ready'], folded: false },
  { id: 'staging', title: 'On staging', statuses: ['verifying', 'failed'], folded: false },
  { id: 'unknown', title: 'Not placed', statuses: ['unknown'], folded: false },
  { id: 'live', title: 'Live', statuses: ['live'], folded: true },
]

function Shipping({ rows, lines, now }: { rows: ShipRow[]; lines: TrainLine[]; now: number }) {
  const [unfolded, setUnfolded] = useState<string[]>([])
  if (rows.length === 0) {
    return (
      <section>
        <h2 className="queue-label">Your pull requests</h2>
        <p className="release-empty">None of yours merged in the last week.</p>
      </section>
    )
  }
  return (
    <section className="release-shipping">
      <h2 className="queue-label">Your pull requests</h2>
      {SHIP_GROUPS.map((group) => {
        const members = rows.filter((row) => group.statuses.includes(row.status))
        if (members.length === 0) return null
        const folded = group.folded && !unfolded.includes(group.id)
        return (
          <div key={group.id} className="release-group">
            <h3>
              {group.folded ? (
                <button
                  type="button"
                  className="release-group-toggle"
                  aria-expanded={!folded}
                  onClick={() => setUnfolded((ids) => (folded ? [...ids, group.id] : ids.filter((id) => id !== group.id)))}
                >
                  {group.title} <span>{members.length}</span>
                </button>
              ) : (
                <>
                  {group.title} <span>{members.length}</span>
                </>
              )}
            </h3>
            {folded ? null : (
              <ol className="queue-rows ship-rows">
                {members.map((row) => (
                  <li key={row.key}>
                    <div className="queue-row">
                      <span className={`queue-dot ${SHIP_DOTS[row.status]}`} aria-hidden="true" />
                      <PrLink className="queue-row-main" url={row.url}>
                        <span className="queue-num">#{row.number}</span>
                        <span className="queue-row-title">{row.title}</span>
                      </PrLink>
                      <ShipWhen when={shipWhen(row, lines.find((line) => line.repo === row.repo) ?? null, now)} status={row.status} />
                      <span className="queue-repo ship-repo" title={row.repo} role="img" aria-label={row.repo.split('/')[1]}>
                        <RepoIcon repo={row.repo} />
                      </span>
                      <span className="queue-when" title={`Merged ${formatExact(row.mergedAt)}`}>
                        {formatAgo(row.mergedAt, now)}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )
      })}
    </section>
  )
}

const SHIP_DOTS: Record<ShipStatus, string> = {
  verifying: 'live',
  failed: 'failed',
  ready: 'ready',
  waiting: 'live',
  deploying: 'live',
  live: 'done',
  unknown: '',
}

/** What a row says, a longer form for hovering over it, and where it leads. */
export type When = { text: string; hint: string | null; href: string | null }

/** When a pull request will be live, or what it waits on, in a few words. The card above names the train. */
export function shipWhen(row: ShipRow, line: TrainLine | null, now: number): When {
  const current = line?.current?.tag === row.train ? line?.current : null
  switch (row.status) {
    case 'verifying':
      return { text: row.since ? `Checks running, ${formatDuration(now - Date.parse(row.since))}` : 'Checks running', hint: row.detail, href: row.detailUrl }
    case 'failed':
      return { text: `${row.job?.split(' / ').at(-1) ?? 'checks'} failed`, hint: row.detail, href: row.detailUrl }
    case 'ready':
      if (line?.hold) return { text: 'Waits for the hold to lift', hint: null, href: null }
      return { text: line?.nextCut ? `Ships at ${cutLabel(line.nextCut, now)}` : 'Ships with the next train', hint: null, href: null }
    case 'waiting':
      return {
        text: current ? `Waiting ${formatDuration(now - Date.parse(current.startedAt))} for approval` : 'Waiting for approval',
        hint: row.train,
        href: current?.url ?? null,
      }
    case 'deploying': {
      const steps = current?.steps ?? []
      const done = steps.filter((step) => step.state === 'done' || step.state === 'skipped').length
      return { text: steps.length > 0 ? `Deploying, ${done} of ${steps.length} steps` : 'Deploying', hint: row.train, href: current?.url ?? null }
    }
    case 'live':
      return { text: 'Live', hint: null, href: null }
    default:
      return { text: row.detail ?? 'Not placed', hint: null, href: null }
  }
}

function ShipWhen({ when, status }: { when: When; status: ShipStatus }) {
  if (!when.href) {
    return (
      <span className={`ship-status ${status}`} title={when.hint ?? undefined}>
        {when.text}
      </span>
    )
  }
  return (
    <a className={`ship-status ${status}`} href={when.href} title={when.hint ?? undefined} target="_blank" rel="noreferrer">
      {when.text}
    </a>
  )
}

function Steps({ steps, now }: { steps: DeployStep[]; now: number }) {
  return (
    <ol className="queue-rail release-steps">
      {steps.map((step) => {
        const took = step.startedAt ? (step.finishedAt ? Date.parse(step.finishedAt) : now) - Date.parse(step.startedAt) : null
        return (
          <li key={step.title} className={STEP_DOTS[step.state]}>
            <span className={`queue-dot ${STEP_DOTS[step.state]}`} aria-hidden="true" />
            {step.url ? (
              <a href={step.url} target="_blank" rel="noreferrer">
                {step.title}
              </a>
            ) : (
              <span>{step.title}</span>
            )}
            {took != null && step.state !== 'skipped' ? (
              <span className="queue-took">{step.state === 'running' ? formatClock(took) : formatDuration(took)}</span>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

function Recent({ runs, now }: { runs: TrainRun[]; now: number }) {
  return (
    <ol className="queue-rows release-recent">
      {runs.map((run) => (
        <li key={run.id}>
          <div className="queue-row">
            <span className={`queue-dot ${STAGE_DOTS[run.stage]}`} aria-hidden="true" />
            <a className="queue-row-main" href={run.url} target="_blank" rel="noreferrer">
              <span className="queue-row-title">{run.tag}</span>
            </a>
            <span className="queue-took">{STAGE_LABELS[run.stage]}</span>
            <span className="queue-when" title={formatExact(run.updatedAt)}>
              {formatAgo(run.updatedAt, now)}
            </span>
          </div>
        </li>
      ))}
    </ol>
  )
}

/** The Settings row that says where the train config is kept. */
export function TrainSourceSetting({ trains, onTrains }: { trains: TrainsSnapshot | null; onTrains: (next: TrainsSnapshot) => void }) {
  const saved = trains?.source ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const value = draft ?? saved

  async function save(source: string | null) {
    setBusy(true)
    setError(null)
    try {
      onTrains(await api.setTrainSource(source))
      setDraft(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void save(value.trim() || null)
  }

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>Release trains</h2>
      </header>
      <form className="panel-row setting train-source" onSubmit={submit}>
        <div>
          <h3>Train config</h3>
          <p className="panel-note">
            A JSON file in a repository, as <code>owner/repo/path/to/trains.json</code>. Releases then shows each train and where your merged pull requests are.
            Read with this dashboard's GitHub token; nothing is started or approved from here.
          </p>
          {error ? <p className="queue-error">{error}</p> : null}
        </div>
        <div className="train-source-field">
          <input
            type="text"
            aria-label="Train config"
            placeholder="owner/repo/trains.json"
            spellCheck={false}
            value={value}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="primary" disabled={busy || value.trim() === saved}>
            {busy ? 'Checking…' : 'Save'}
          </button>
          {saved ? (
            <button type="button" className="ghost" disabled={busy} onClick={() => void save(null)}>
              Clear
            </button>
          ) : null}
        </div>
      </form>
    </section>
  )
}
