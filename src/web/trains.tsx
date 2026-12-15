import { type FormEvent, useState } from 'react'
import type { DeployStep, ShipRow, ShipStatus, TrainLine, TrainRun, TrainsSnapshot, TrainStage } from '../shared/trains.ts'
import { api } from './api.ts'
import { formatAgo, formatDuration, formatExact, formatTime } from './format.ts'
import { Icon } from './icons.tsx'
import { PrLink } from './pr-links.tsx'
import { RepoIcon } from './repo-mark.tsx'

const SHIP_LABELS: Record<ShipStatus, string> = {
  verifying: 'Checking on staging',
  failed: 'Staging checks failed',
  ready: 'Ready for the next train',
  waiting: 'In a train waiting for approval',
  deploying: 'Deploying',
  live: 'Live',
  unknown: 'Not known',
}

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
  return (
    <div className="queue-page releases-page">
      {trains.error ? <p className="queue-error">{trains.error}</p> : null}
      {trains.shipping.length > 0 ? <Shipping rows={trains.shipping} now={now} /> : null}
      {trains.lines.map((line) => (
        <Line key={line.repo} line={line} now={now} />
      ))}
      {trains.readAt ? <p className="releases-read">Read from GitHub {formatAgo(trains.readAt, now)}.</p> : null}
    </div>
  )
}

function Shipping({ rows, now }: { rows: ShipRow[]; now: number }) {
  return (
    <section>
      <h2 className="queue-label">Your merged pull requests</h2>
      <ol className="queue-rows ship-rows">
        {rows.map((row) => (
          <li key={row.key}>
            <div className="queue-row">
              <span className={`queue-dot ${SHIP_DOTS[row.status]}`} aria-hidden="true" />
              <PrLink className="queue-row-main" url={row.url}>
                <span className="queue-num">#{row.number}</span>
                <span className="queue-row-title">{row.title}</span>
              </PrLink>
              <span className="queue-repo">
                <RepoIcon repo={row.repo} />
                {row.repo.split('/')[1]}
              </span>
              <span className={`ship-status ${row.status}`} title={row.detail ?? undefined}>
                {SHIP_LABELS[row.status]}
                {row.train ? <span className="queue-tag">{row.train}</span> : null}
              </span>
              <span className="queue-when" title={`Merged ${formatExact(row.mergedAt)}`}>
                {formatAgo(row.mergedAt, now)}
              </span>
            </div>
            {row.detail && (row.status === 'failed' || row.status === 'unknown') ? <p className="ship-detail">{row.detail}</p> : null}
          </li>
        ))}
      </ol>
    </section>
  )
}

function lineSummary(line: TrainLine, now: number): string {
  const parts: string[] = []
  if (line.live) parts.push(`live ${line.live.tag ?? line.live.sha.slice(0, 7)}`)
  if (line.unshipped != null) parts.push(line.unshipped === 0 ? 'nothing waiting' : `${line.unshipped} ${line.unshipped === 1 ? 'commit' : 'commits'} not live`)
  if (line.nextCut) parts.push(`next train ${cutLabel(line.nextCut, now)}`)
  return parts.join(' · ')
}

function Line({ line, now }: { line: TrainLine; now: number }) {
  const current = line.current
  return (
    <section className="queue-repo-section">
      <h2 className="queue-repo-head">
        <span className={`queue-dot ${line.hold || line.error ? 'failed' : current ? 'live' : 'done'}`} aria-hidden="true" />
        <RepoIcon repo={line.repo} />
        {line.name}
        <span className="queue-repo-sum">{lineSummary(line, now)}</span>
      </h2>
      {line.error ? <p className="queue-error">{line.error}</p> : null}
      {line.hold ? (
        <p className="release-hold">
          <strong>Trains are held</strong> by {line.hold.by}
          {line.hold.at ? ` ${formatAgo(line.hold.at, now)}` : ''}
          {line.hold.reason ? `: ${line.hold.reason}` : ''}
          {line.nextCut ? '. Scheduled trains are skipped until someone releases it.' : '.'}
        </p>
      ) : null}
      {current ? (
        <article className="queue-now">
          <header>
            <div className="queue-now-title">
              <h3>
                <a href={current.url} target="_blank" rel="noreferrer">
                  {current.tag}
                </a>
              </h3>
              <p>
                {STAGE_LABELS[current.stage]} · cut {formatAgo(current.startedAt, now)} · {current.pulls.length}{' '}
                {current.pulls.length === 1 ? 'change' : 'changes'}
              </p>
            </div>
          </header>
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
        </article>
      ) : null}
      {line.recent.length > 0 ? <Recent runs={line.recent} now={now} /> : null}
    </section>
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
