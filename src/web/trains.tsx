import { type FormEvent, useState } from 'react'
import type { DeployStep, ShipRow, ShipStatus, TrainLine, TrainRun, TrainsSnapshot, TrainStage } from '../shared/trains.ts'
import { api } from './api.ts'
import { formatAgo, formatDuration, formatExact, formatTime } from './format.ts'
import { Icon } from './icons.tsx'
import { PrLink } from './pr-links.tsx'
import { RepoIcon } from './repo-mark.tsx'

const SHIP_DOTS: Record<ShipStatus, string> = {
  verifying: '',
  failed: 'failed',
  ready: 'ready',
  waiting: 'live',
  deploying: 'live',
  live: 'done',
  unknown: '',
}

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

export function ReleasesPage({ trains, now, onSettings }: { trains: TrainsSnapshot | null; now: number; onSettings: () => void }) {
  const [open, setOpen] = useState<string | null>(null)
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
  return (
    <div className="queue-page releases-page">
      {trains.error ? <p className="queue-error">{trains.error}</p> : null}
      {trains.lines.length > 0 ? (
        <div className="release-cards">
          {trains.lines.map((line) => (
            <RepoCard key={line.repo} line={line} now={now} open={line.repo === open} onToggle={() => setOpen(line.repo === open ? null : line.repo)} />
          ))}
        </div>
      ) : null}
      {opened ? <TrainDetails line={opened} now={now} /> : null}
      <Shipping rows={trains.shipping} now={now} />
      {trains.readAt ? <p className="releases-read">Read from GitHub {formatAgo(trains.readAt, now)}.</p> : null}
    </div>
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

function Shipping({ rows, now }: { rows: ShipRow[]; now: number }) {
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
                      <span className={`ship-status ${row.status}`} title={row.detail ?? undefined}>
                        {shipNote(row)}
                      </span>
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

/** What a row adds to its group's heading: the train it is in, or why it is stuck. */
function shipNote(row: ShipRow): string | null {
  if (row.status === 'waiting') return `${row.train} · waiting for approval`
  if (row.status === 'deploying') return `${row.train} · deploying`
  if (row.status === 'failed') return `Failed: ${row.detail ?? 'staging checks'}`
  if (row.status === 'unknown') return row.detail
  return null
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
            {took != null && step.state !== 'skipped' ? <span className="queue-took">{formatDuration(took)}</span> : null}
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
