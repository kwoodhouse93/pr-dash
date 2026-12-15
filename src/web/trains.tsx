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

const STAGE_DOTS: Record<TrainStage, string> = { waiting: 'live', deploying: 'live', shipped: 'done', stopped: 'failed', cancelled: '' }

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
  for (const row of trains.shipping.filter((item) => item.status === 'failed')) {
    needs.push({
      id: `failed:${row.key}`,
      tone: 'bad',
      text: `#${row.number} failed staging checks`,
      detail: row.detail,
      href: row.detailUrl,
      action: row.detailUrl ? 'Open the job' : null,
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

/** Today's cuts as ticks on a line, the trains that started today as dots, and where now is. */
function DayStrip({ day, now }: { day: TrainDay; now: number }) {
  const times = [...day.slots, ...day.runs.map((run) => run.at)].map(Date.parse)
  const pad = 30 * 60 * 1000
  const start = Math.min(...times) - pad
  const end = Math.max(...times) + pad
  const at = (time: number) => `${((time - start) / (end - start)) * 100}%`
  const shipped = day.runs.filter((run) => run.stage === 'shipped').length
  return (
    <span className="release-day" role="img" aria-label={`Today: ${day.slots.length} trains scheduled, ${shipped} shipped`}>
      <span className="release-day-line" />
      {day.slots.map((slot) => (
        <span key={slot} className="release-day-slot" style={{ left: at(Date.parse(slot)) }}>
          <span>{formatTime(slot)}</span>
        </span>
      ))}
      {day.runs.map((run) => (
        <span
          key={`${run.tag}-${run.at}`}
          className={`release-day-run queue-dot ${STAGE_DOTS[run.stage]}`}
          style={{ left: at(Date.parse(run.at)) }}
          title={`${run.tag} · ${STAGE_LABELS[run.stage]}`}
        />
      ))}
      {now > start && now < end ? <span className="release-day-now" style={{ left: at(now) }} /> : null}
    </span>
  )
}

type CardState = { tone: 'quiet' | 'busy' | 'bad'; title: string; note: string | null }

/** The one thing to know about a repository's trains right now. */
export function cardState(line: TrainLine): CardState {
  if (line.error) return { tone: 'bad', title: 'Could not read', note: line.error }
  if (line.hold) return { tone: 'bad', title: 'Held', note: `by ${line.hold.by}${line.hold.reason ? `: ${line.hold.reason}` : ''}` }
  const current = line.current
  if (current?.stage === 'waiting') return { tone: 'busy', title: 'Waiting for approval', note: `${current.tag} · ${changes(current.pulls.length)}` }
  if (current) {
    const done = current.steps.filter((step) => step.state === 'done' || step.state === 'skipped').length
    const progress = current.steps.length > 0 ? `${done} of ${current.steps.length} steps` : changes(current.pulls.length)
    return { tone: 'busy', title: 'Deploying', note: `${current.tag} · ${progress}` }
  }
  if (line.unshipped === 0) return { tone: 'quiet', title: 'Up to date', note: null }
  return {
    tone: 'quiet',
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
    <button type="button" className={`release-card ${state.tone}`} aria-expanded={open} onClick={onToggle}>
      <span className="release-card-repo">
        <RepoIcon repo={line.repo} />
        {line.name}
      </span>
      <span className="release-card-state">{state.title}</span>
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
      {line.day ? <DayStrip day={line.day} now={now} /> : null}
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
                      <ShipTrack status={row.status} />
                      <PrLink className="queue-row-main" url={row.url}>
                        <span className="queue-num">#{row.number}</span>
                        <span className="queue-row-title">{row.title}</span>
                      </PrLink>
                      <ShipWhen when={shipWhen(row, lines.find((line) => line.repo === row.repo) ?? null, now)} status={row.status} />
                      <span className="queue-repo">
                        <RepoIcon repo={row.repo} />
                        {row.repo.split('/')[1]}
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

const TRACK = ['On staging', 'Ready for the next train', 'In a train', 'Live'] as const

/** Which of the four stops a pull request has reached, or -1 when its place is not known. */
export function trackStop(status: ShipStatus): number {
  if (status === 'verifying' || status === 'failed') return 0
  if (status === 'ready') return 1
  if (status === 'waiting' || status === 'deploying') return 2
  if (status === 'live') return 3
  return -1
}

function ShipTrack({ status }: { status: ShipStatus }) {
  const stop = trackStop(status)
  const reached = status === 'failed' ? 'failed' : status === 'live' || status === 'ready' ? 'done' : 'live'
  return (
    <span className="queue-segs ship-track" role="img" aria-label={stop === -1 ? 'Not placed' : TRACK[stop]}>
      {TRACK.map((name, index) => (
        <i key={name} className={index < stop ? 'done' : index === stop ? reached : undefined} />
      ))}
    </span>
  )
}

export type When = { text: string; href: string | null }

/** When a pull request will be live, or what it waits on, in a few words. */
export function shipWhen(row: ShipRow, line: TrainLine | null, now: number): When {
  const current = line?.current?.tag === row.train ? line?.current : null
  switch (row.status) {
    case 'verifying':
      return { text: row.since ? `Checks running, ${formatDuration(now - Date.parse(row.since))}` : 'Checks running', href: row.detailUrl }
    case 'failed':
      return { text: `Failed: ${row.detail ?? 'staging checks'}`, href: row.detailUrl }
    case 'ready':
      if (line?.hold) return { text: 'Waits for the hold to lift', href: null }
      return { text: line?.nextCut ? `Ships at ${cutLabel(line.nextCut, now)}` : 'Ships with the next train', href: null }
    case 'waiting':
      return {
        text: current ? `${row.train} · waiting ${formatDuration(now - Date.parse(current.startedAt))} for approval` : `${row.train} · waiting for approval`,
        href: current?.url ?? null,
      }
    case 'deploying': {
      const steps = current?.steps ?? []
      const done = steps.filter((step) => step.state === 'done' || step.state === 'skipped').length
      return { text: steps.length > 0 ? `${row.train} · deploying, ${done} of ${steps.length} steps` : `${row.train} · deploying`, href: current?.url ?? null }
    }
    case 'live':
      return { text: 'Live', href: null }
    default:
      return { text: row.detail ?? 'Not placed', href: null }
  }
}

function ShipWhen({ when, status }: { when: When; status: ShipStatus }) {
  if (!when.href) return <span className={`ship-status ${status}`}>{when.text}</span>
  return (
    <a className={`ship-status ${status}`} href={when.href} target="_blank" rel="noreferrer">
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
