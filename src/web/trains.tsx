import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import type {
  DeployStep,
  NextTrain,
  ShipRow,
  ShipStatus,
  StagedPull,
  TrainDay,
  TrainHold,
  TrainLine,
  TrainPull,
  TrainRun,
  TrainsSnapshot,
  TrainStage,
} from '../shared/trains.ts'
import { api } from './api.ts'
import { formatAgo, formatClock, formatDuration, formatExact, formatTime } from './format.ts'
import { Icon } from './icons.tsx'
import { CloseButton } from './menus.tsx'
import { PrLink } from './pr-links.tsx'
import { RepoIcon } from './repo-mark.tsx'
import { toastError, toastSuccess } from './toasts.tsx'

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

type ReleasesPageProps = {
  trains: TrainsSnapshot | null
  /** Your GitHub login, to mark your changes in a train. */
  viewer: string | null
  now: number
  onSettings: () => void
  /** Takes the trains as they stand after an action. */
  onTrains: (trains: TrainsSnapshot) => void
}

export function ReleasesPage({ trains, viewer, now: pageNow, onSettings, onTrains }: ReleasesPageProps) {
  const [open, setOpen] = useState<string | null>(null)
  // The line is kept as it was when the dialog opened, so a newer train never takes the place of the one being asked about.
  const [asking, setAsking] = useState<{ ask: DialogAsk; line: TrainLine } | null>(null)
  const [rerunning, setRerunning] = useState<number | null>(null)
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
  const ask = (next: Ask) => {
    if (next.kind !== 'rerun') {
      const line = trains.lines.find((item) => item.repo === next.repo)
      if (line) setAsking({ ask: next, line })
      return
    }
    setRerunning(next.runId)
    api
      .rerunChecks(next.repo, next.runId)
      .then((snapshot) => {
        onTrains(snapshot)
        toastSuccess('Running the failed staging jobs again')
      })
      .catch((error: unknown) => toastError(error instanceof Error ? error.message : String(error), { heading: 'Could not run them again' }))
      .finally(() => setRerunning(null))
  }
  return (
    <div className="queue-page releases-page">
      {trains.kept && trains.readAt ? <p className="release-kept">Last read {formatAgo(trains.readAt, now)}. Checking GitHub for changes…</p> : null}
      {trains.error ? <p className="queue-error">{trains.error}</p> : null}
      {needs.length > 0 ? <NeedsYou needs={needs} rerunning={rerunning} onAsk={ask} /> : null}
      {trains.lines.length > 0 ? (
        <div className="release-cards">
          {trains.lines.map((line) => (
            <RepoCard key={line.repo} line={line} now={now} open={line.repo === open} onToggle={() => setOpen(line.repo === open ? null : line.repo)} />
          ))}
        </div>
      ) : null}
      {opened ? <TrainDetails line={opened} viewer={viewer} now={now} onAsk={ask} /> : null}
      <Shipping rows={trains.shipping} lines={trains.lines} now={now} />
      {asking ? (
        <ActionDialog
          ask={asking.ask}
          line={asking.line}
          now={now}
          passed={passedBy(asking.ask, asking.line, trains)}
          onClose={() => setAsking(null)}
          onDone={(snapshot, message) => {
            onTrains(snapshot)
            setAsking(null)
            toastSuccess(message)
          }}
        />
      ) : null}
    </div>
  )
}

/** Something you can ask of the trains from the page. */
export type Ask = DialogAsk | { kind: 'rerun'; repo: string; runId: number }

type DialogAsk = { kind: 'approve' | 'reject' | 'cut' | 'hold' | 'lift'; repo: string }

/**
 * Why what a dialog asks about `line` no longer makes sense with the trains as they are now, or null while it does.
 * A repository that could not be read says nothing either way, so GitHub is left to answer.
 */
export function passedBy(ask: DialogAsk, line: TrainLine, trains: TrainsSnapshot): string | null {
  const latest = trains.lines.find((item) => item.repo === line.repo)
  if (!latest || latest.error) return null
  switch (ask.kind) {
    case 'approve':
    case 'reject':
      return latest.current?.id === line.current?.id && latest.current?.stage === 'waiting'
        ? null
        : `${line.current?.tag ?? 'This train'} is no longer waiting for approval.`
    case 'cut':
      if (latest.hold) return `${line.name} trains are held.`
      if (latest.cut?.state === 'cutting') return `A train for ${line.name} is already being cut.`
      return latest.current && latest.current.id !== line.current?.id ? `${latest.current.tag} has just been cut.` : null
    case 'hold':
      return latest.hold ? `${line.name} trains are already held.` : null
    case 'lift':
      return latest.hold ? null : 'The hold has already been lifted.'
  }
}

type Dialog = { title: string; body: ReactNode; confirm: string; danger: boolean; reason: { label: string; hint: string | null; required: boolean } | null }

/** Who holds trains and for how long, such as "by grace, 1h 30m ago". */
function heldBy(hold: TrainHold, now: number): string {
  return `by ${hold.by}${hold.at ? `, ${formatDuration(now - Date.parse(hold.at))} ago` : ''}`
}

function PullList({ pulls }: { pulls: TrainPull[] }) {
  if (pulls.length === 0) return null
  return (
    <ul className="release-dialog-pulls">
      {pulls.map((pull) => (
        <li key={pull.sha}>
          <span className="queue-num">{pull.number != null ? `#${pull.number}` : pull.sha.slice(0, 7)}</span> {pull.title}
          {pull.author ? <span className="queue-took"> {pull.author}</span> : null}
        </li>
      ))}
    </ul>
  )
}

function dialogFor(ask: DialogAsk, line: TrainLine, now: number): Dialog {
  const current = line.current
  const count = current?.pulls.length ?? 0
  switch (ask.kind) {
    case 'approve':
      return {
        title: `Approve ${current?.tag ?? 'this train'}?`,
        body: (
          <>
            <p>{current && count > 0 ? `Deploys ${count} ${line.name} ${count === 1 ? 'change' : 'changes'}` : `Deploys ${line.name}`} to production.</p>
            <PullList pulls={current?.pulls ?? []} />
          </>
        ),
        confirm: 'Approve and deploy',
        danger: false,
        reason: { label: 'Comment', hint: null, required: false },
      }
    case 'reject':
      return {
        title: `Reject ${current?.tag ?? 'this train'}?`,
        body: <p>Nothing is deployed. Its {count > 0 ? changes(count) : 'changes'} can still go out on a later train.</p>,
        confirm: 'Reject train',
        danger: true,
        reason: { label: 'Reason', hint: null, required: false },
      }
    case 'cut': {
      const ready = line.next?.ready ?? []
      return {
        title: `Cut ${line.name} train now?`,
        body: (
          <>
            <p>Takes the newest commit that passed staging checks. It waits for approval before it deploys.</p>
            {current?.stage === 'waiting' ? (
              <p>
                It replaces {current.tag}, which is waiting for approval{count > 0 ? `, and carries its ${changes(count)} too` : ''}.
              </p>
            ) : null}
            <PullList pulls={ready} />
          </>
        ),
        confirm: 'Cut train',
        danger: false,
        reason: null,
      }
    }
    case 'hold':
      return {
        title: `Hold ${line.name} trains?`,
        body: <p>No new trains until someone lifts the hold.</p>,
        confirm: 'Hold trains',
        danger: true,
        reason: { label: 'Reason', hint: 'Shown to everyone', required: true },
      }
    case 'lift':
      return {
        title: `Lift hold on ${line.name}?`,
        body: (
          <>
            {line.hold ? (
              <div className="release-dialog-hold">
                {line.hold.reason ? <p>{line.hold.reason}</p> : null}
                <span>Held {heldBy(line.hold, now)}</span>
              </div>
            ) : null}
            <p>Trains can run again.</p>
          </>
        ),
        confirm: 'Lift hold',
        danger: false,
        reason: null,
      }
  }
}

/** Asks GitHub, and says what was done. */
async function perform(ask: DialogAsk, line: TrainLine, reason: string): Promise<[TrainsSnapshot, string]> {
  switch (ask.kind) {
    case 'approve':
    case 'reject': {
      if (!line.current) throw new Error('There is no train to review.')
      const { id, tag } = line.current
      const approved = ask.kind === 'approve'
      return [await api.approveTrain(line.repo, id, approved ? 'approved' : 'rejected', reason), `${approved ? 'Approved' : 'Rejected'} ${tag}`]
    }
    case 'cut':
      return [await api.cutTrain(line.repo), `Asked GitHub to cut a train for ${line.name}`]
    case 'hold':
      return [await api.holdTrains(line.repo, 'set', reason), `Asked GitHub to hold ${line.name} trains`]
    case 'lift':
      return [await api.holdTrains(line.repo, 'release', ''), `Asked GitHub to lift the hold on ${line.name}`]
  }
}

function ActionDialog({
  ask,
  line,
  now,
  passed,
  onClose,
  onDone,
}: {
  ask: DialogAsk
  line: TrainLine
  now: number
  /** Why this can no longer be asked, or null while it can. */
  passed: string | null
  onClose: () => void
  onDone: (trains: TrainsSnapshot, message: string) => void
}) {
  const dialog = dialogFor(ask, line, now)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [busy, onClose])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    perform(ask, line, reason)
      .then(([snapshot, message]) => onDone(snapshot, message))
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
        setBusy(false)
      })
  }
  const workflow =
    ask.kind === 'cut'
      ? { name: 'Cut workflow', href: line.cutUrl }
      : ask.kind === 'hold' || ask.kind === 'lift'
        ? { name: 'Hold workflow', href: line.holdUrl }
        : null
  const problem = error ?? (busy ? null : passed)
  const blocked = busy || passed != null || (dialog.reason?.required === true && reason.trim() === '')
  return (
    <div className="modal-back" onMouseDown={busy ? undefined : onClose}>
      <form
        className="modal release-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="release-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={submit}
      >
        <header className="modal-head">
          <h3 id="release-dialog-title">{dialog.title}</h3>
          <CloseButton onClose={onClose} />
        </header>
        {dialog.body}
        {dialog.reason ? (
          <label className="bot-field">
            <span>
              {dialog.reason.label}
              {dialog.reason.required ? null : <span className="release-dialog-optional"> optional</span>}
            </span>
            <textarea
              value={reason}
              placeholder={dialog.reason.hint ?? undefined}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              required={dialog.reason.required}
            />
          </label>
        ) : null}
        {problem ? (
          <p className="repo-error" role="alert">
            {problem}
          </p>
        ) : null}
        <div className="modal-actions">
          {workflow?.href ? (
            <a className="external release-dialog-link" href={workflow.href} target="_blank" rel="noreferrer">
              {workflow.name}
            </a>
          ) : null}
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className={dialog.danger ? 'danger' : 'primary'} disabled={blocked}>
            {busy ? 'Asking GitHub…' : dialog.confirm}
          </button>
        </div>
      </form>
    </div>
  )
}

export type Need = { id: string; tone: 'busy' | 'bad'; text: string; detail: string | null; href: string | null; action: string | null; ask: Ask | null }

/** What wants you now: a train with your work in it waiting for approval, your pull request failing staging, a hold keeping yours back, or something you asked for that did not happen. */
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
          ask: current.canApprove ? { kind: 'approve', repo: line.repo } : null,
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
          ask: line.holdUrl && !isChanging(line) ? { kind: 'lift', repo: line.repo } : null,
        })
      }
    }
    if (line.holdChange?.late) {
      const { action, at } = line.holdChange
      needs.push({
        id: `hold-late:${line.repo}`,
        tone: 'bad',
        text: action === 'set' ? `${line.name} trains are not held yet` : `The hold on ${line.name} is not lifted yet`,
        detail: `Asked ${formatDuration(now - Date.parse(at))} ago. The hold workflow may have failed.`,
        href: line.holdUrl,
        action: 'Open the workflow',
        ask: null,
      })
    }
    if (line.cut && line.cut.state !== 'cutting') {
      const failed = line.cut.state === 'failed'
      needs.push({
        id: `cut:${line.repo}`,
        tone: failed ? 'bad' : 'busy',
        text: failed ? `The ${line.name} train could not be cut` : `No ${line.name} train was cut`,
        detail: failed ? 'The cut workflow failed.' : 'The cut workflow found nothing it could ship. Its run says why.',
        href: line.cut.url,
        action: 'Open the run',
        ask: null,
      })
    }
  }
  const failing = new Map<string, ShipRow[]>()
  for (const row of trains.shipping.filter((item) => item.status === 'failed')) {
    const id = `${row.repo}:${row.job ?? row.detail ?? ''}`
    failing.set(id, [...(failing.get(id) ?? []), row])
  }
  for (const [id, rows] of failing) {
    const newest = [...rows].sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
    const line = trains.lines.find((item) => item.repo === newest[0]!.repo)
    const name = line?.name ?? newest[0]!.repo.split('/')[1]
    const href = newest.find((row) => row.detailUrl)?.detailUrl ?? null
    needs.push({
      id: `failed:${id}`,
      tone: 'bad',
      text: `${newest[0]!.job ?? 'Staging checks'} ${newest[0]!.job ? 'is' : 'are'} failing on ${name}`,
      detail: rows.length === 1 ? `Holding back ${numbers(newest)}` : `Holding back ${rows.length} of yours: ${numbers(newest)}`,
      href,
      action: href ? (rows.length === 1 ? 'Open the job' : 'Open the latest job') : null,
      // The newest commit's run, not this pull request's: once it passes, the commits before it count as verified too.
      ask: line?.rerunId != null ? { kind: 'rerun', repo: line.repo, runId: line.rerunId } : null,
    })
  }
  return needs
}

const ASK_LABELS: Record<Ask['kind'], string> = {
  approve: 'Approve',
  reject: 'Reject',
  cut: 'Cut train now',
  hold: 'Hold trains',
  lift: 'Lift hold',
  rerun: 'Run again',
}

/** Does what it says, or opens a dialog first, which a chevron shows. */
function AskButton({ ask, primary, busy = false, onAsk }: { ask: Ask; primary: boolean; busy?: boolean; onAsk: (ask: Ask) => void }) {
  return (
    <button type="button" className={`release-need-action ${primary ? 'primary' : 'ghost'}`} disabled={busy} onClick={() => onAsk(ask)}>
      {busy ? 'Starting…' : ASK_LABELS[ask.kind]}
      {ask.kind === 'rerun' ? null : <Icon name="chevron" />}
    </button>
  )
}

function NeedsYou({ needs, rerunning, onAsk }: { needs: Need[]; rerunning: number | null; onAsk: (ask: Ask) => void }) {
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
          {need.ask ? <AskButton ask={need.ask} primary busy={need.ask.kind === 'rerun' && rerunning === need.ask.runId} onAsk={onAsk} /> : null}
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

/** Every card has a note, so the timelines of cards side by side line up. */
type CardState = { dot: '' | 'done' | 'live' | 'failed'; title: string; note: string }

/** Whether a hold was just asked for or lifted here and GitHub is still at it. */
function isChanging(line: TrainLine): boolean {
  return line.holdChange != null && !line.holdChange.late
}

/** Whether a train can be cut now: one is not already being cut, trains are not held, and something is ready to go, as far as is known. */
export function canCut(line: TrainLine): boolean {
  if (!line.cutUrl || line.hold || isChanging(line) || line.cut?.state === 'cutting') return false
  return line.next ? line.next.ready.length > 0 : line.unshipped !== 0
}

/** The one thing to know about a repository's trains right now. */
export function cardState(line: TrainLine, now: number): CardState {
  if (line.error) return { dot: 'failed', title: 'Could not read', note: line.error }
  if (isChanging(line)) return { dot: 'live', title: line.holdChange?.action === 'set' ? 'Holding' : 'Lifting hold', note: 'Waiting for GitHub' }
  if (line.hold) return { dot: 'failed', title: 'Held', note: heldBy(line.hold, now) }
  const current = line.current
  if (line.cut?.state === 'cutting' && current?.stage !== 'deploying') return { dot: 'live', title: 'Cutting a train', note: 'Waiting for GitHub' }
  if (current?.stage === 'waiting') return { dot: 'live', title: 'Waiting for approval', note: `${current.tag} · ${changes(current.pulls.length)}` }
  if (current) {
    const done = current.steps.filter((step) => step.state === 'done' || step.state === 'skipped').length
    const progress = current.steps.length > 0 ? `${done} of ${current.steps.length} steps` : changes(current.pulls.length)
    return { dot: 'live', title: 'Deploying', note: `${current.tag} · ${progress}` }
  }
  if (line.unshipped === 0) return { dot: 'done', title: 'Up to date', note: 'All changes are live' }
  return {
    dot: '',
    title: 'No train running',
    note: line.unshipped == null ? 'Changes not counted' : `${line.unshipped} ${line.unshipped === 1 ? 'commit' : 'commits'} not live yet`,
  }
}

function changes(count: number): string {
  return `${count} ${count === 1 ? 'change' : 'changes'}`
}

function RepoCard({ line, now, open, onToggle }: { line: TrainLine; now: number; open: boolean; onToggle: () => void }) {
  const state = cardState(line, now)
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
      <span className="release-card-note">{state.note}</span>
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

function TrainDetails({ line, viewer, now, onAsk }: { line: TrainLine; viewer: string | null; now: number; onAsk: (ask: Ask) => void }) {
  const [history, setHistory] = useState(false)
  const [upcoming, setUpcoming] = useState(false)
  const current = line.current
  const next = line.next && line.next.ready.length + line.next.staging.length > 0 ? line.next : null
  return (
    <section className="release-details" aria-label={`${line.name} trains`}>
      {line.hold || isChanging(line) ? <HoldNotice line={line} now={now} onAsk={onAsk} /> : null}
      <div className="release-details-head">
        {current ? (
          <h2 className="queue-label">
            <a href={current.url} target="_blank" rel="noreferrer">
              {current.tag}
            </a>
            <span>cut {formatAgo(current.startedAt, now)}</span>
          </h2>
        ) : next ? (
          <h2 className="queue-label">
            Next train
            <span>{nextLabel(line, next, viewer, now)}</span>
          </h2>
        ) : (
          <p className="release-empty">No train is waiting or deploying.</p>
        )}
        <TrainActions line={line} onAsk={onAsk} />
      </div>
      {current ? (
        <>
          {current.steps.length > 0 ? <Steps steps={current.steps} now={now} /> : null}
          <PullRows pulls={current.pulls} repo={line.repo} viewer={viewer} now={now} />
        </>
      ) : null}
      {next && current ? (
        <button type="button" className="ghost release-toggle" aria-expanded={upcoming} onClick={() => setUpcoming((shown) => !shown)}>
          {upcoming ? 'Hide next train' : `Next train (${next.ready.length})${next.staging.length > 0 ? ` · ${next.staging.length} on staging` : ''}`}
        </button>
      ) : null}
      {next && (upcoming || !current) ? (
        <div className="release-next">
          <PullRows pulls={next.ready} repo={line.repo} viewer={viewer} now={now} />
          {next.staging.length > 0 ? (
            <div className="release-group">
              <h3>
                On staging <span>{next.staging.length}</span>
              </h3>
              <PullRows pulls={next.staging} repo={line.repo} viewer={viewer} now={now} />
            </div>
          ) : null}
        </div>
      ) : null}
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

/** When the next train is cut and what it would carry, such as "14:15, in 1h 41m · 5 changes, 2 yours". */
function nextLabel(line: TrainLine, next: NextTrain, viewer: string | null, now: number): string {
  const when = line.hold ? 'held' : line.nextCut ? cutLabel(line.nextCut, now) : null
  const yours = next.ready.filter((pull) => isYours(pull, viewer)).length
  const carries = next.ready.length === 0 ? 'nothing ready yet' : `${changes(next.ready.length)}${yours > 0 ? `, ${yours} yours` : ''}`
  return when ? `${when} · ${carries}` : carries
}

function isYours(pull: TrainPull, viewer: string | null): boolean {
  return viewer != null && pull.author === viewer
}

/** The changes in a train, each with its author and, for one still on staging, how its checks are going. */
function PullRows({ pulls, repo, viewer, now }: { pulls: (TrainPull | StagedPull)[]; repo: string; viewer: string | null; now: number }) {
  if (pulls.length === 0) return null
  return (
    <ol className="queue-rows">
      {pulls.map((pull) => {
        const check = 'check' in pull ? pull.check : null
        return (
          <li key={pull.sha}>
            <div className="queue-row">
              {pull.number != null ? (
                <PrLink className="queue-row-main" url={`https://github.com/${repo}/pull/${pull.number}`}>
                  <span className="queue-num">#{pull.number}</span>
                  <span className="queue-row-title">{pull.title}</span>
                </PrLink>
              ) : (
                <a className="queue-row-main" href={`https://github.com/${repo}/commit/${pull.sha}`} target="_blank" rel="noreferrer">
                  <span className="queue-num">{pull.sha.slice(0, 7)}</span>
                  <span className="queue-row-title">{pull.title}</span>
                </a>
              )}
              {check ? (
                <ShipWhen
                  when={{ text: check.state === 'failed' ? failedText(check.job) : runningText(check.since, now), hint: check.reason, href: check.url }}
                  status={check.state === 'failed' ? 'failed' : 'verifying'}
                />
              ) : null}
              {isYours(pull, viewer) ? (
                <span className="queue-took release-yours">You</span>
              ) : pull.author ? (
                <span className="queue-took">{pull.author}</span>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** The hold on a repository's trains in full, above the train it may have under way. */
function HoldNotice({ line, now, onAsk }: { line: TrainLine; now: number; onAsk: (ask: Ask) => void }) {
  const { hold } = line
  const state = isChanging(line) ? cardState(line, now) : null
  const since = hold?.at ? `${formatDuration(now - Date.parse(hold.at))} ago` : null
  return (
    <div className="release-hold">
      <span className={`queue-dot ${state?.dot ?? 'failed'}`} aria-hidden="true" />
      <div>
        <p>
          {state?.title ?? `Held by ${hold?.by}`} <span>{state?.note ?? since}</span>
        </p>
        {hold?.reason ? <p>{hold.reason}</p> : null}
      </div>
      {hold && line.holdUrl && !state ? <AskButton ask={{ kind: 'lift', repo: line.repo }} primary={false} onAsk={onAsk} /> : null}
    </div>
  )
}

function TrainActions({ line, onAsk }: { line: TrainLine; onAsk: (ask: Ask) => void }) {
  const kinds: DialogAsk['kind'][] = []
  if (line.current?.stage === 'waiting' && line.current.canApprove) kinds.push('approve', 'reject')
  if (canCut(line)) kinds.push('cut')
  if (line.holdUrl && !line.hold && !isChanging(line)) kinds.push('hold')
  const cutting = line.cut?.state === 'cutting' ? line.cut : null
  if (kinds.length === 0 && !cutting) return null
  return (
    <div className="release-actions">
      {cutting ? (
        <a className="ghost release-need-action" href={cutting.url} target="_blank" rel="noreferrer">
          Cutting a train…
        </a>
      ) : null}
      {kinds.map((kind) => (
        <AskButton key={kind} ask={{ kind, repo: line.repo }} primary={kind === 'approve'} onAsk={onAsk} />
      ))}
    </div>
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

function runningText(since: string | null, now: number): string {
  return since ? `Checks running, ${formatDuration(now - Date.parse(since))}` : 'Checks running'
}

function failedText(job: string | null): string {
  return `${job?.split(' / ').at(-1) ?? 'checks'} failed`
}

/** When a pull request will be live, or what it waits on, in a few words. The card above names the train. */
export function shipWhen(row: ShipRow, line: TrainLine | null, now: number): When {
  const current = line?.current?.tag === row.train ? line?.current : null
  switch (row.status) {
    case 'verifying':
      return { text: runningText(row.since, now), hint: row.detail, href: row.detailUrl }
    case 'failed':
      return { text: failedText(row.job), hint: row.detail, href: row.detailUrl }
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
            A JSON file in one of your repositories, as <code>owner/repo/path/to/trains.json</code>.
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
      <div className="panel-row train-format">
        <div>
          <h3>What the file holds</h3>
          <p className="panel-note">One entry for each repository that ships on trains.</p>
          <dl>
            {TRAIN_FIELDS.map(([name, about]) => (
              <div key={name}>
                <dt>
                  <code>{name}</code>
                </dt>
                <dd>{about}</dd>
              </div>
            ))}
          </dl>
        </div>
        <pre aria-label="Example train config">{TRAIN_EXAMPLE}</pre>
      </div>
    </section>
  )
}

/** The train config's fields, as Settings explains them, needed ones first. */
const TRAIN_FIELDS: [string, string][] = [
  ['defaultBranch', 'Needed. Where pull requests merge.'],
  ['prodBranch', 'Needed. What is in production.'],
  ['releaseWorkflow', 'Needed. The workflow a train runs as.'],
  ['slots', 'Weekday train times, as HH:MM.'],
  ['skip', 'Slots to miss, like "Fri 16:00".'],
  ['verify', 'The workflow, and jobs, a commit must pass.'],
  ['holdWorkflow', 'Sets and lifts holds. No hold buttons without it.'],
  ['holdVariable', 'Where a hold is kept. RELEASE_HOLD if left out.'],
  ['progress', 'The jobs or steps to show a deploy as.'],
  ['name', "What to call it. The repository's name if left out."],
  ['timezone', 'Top of the file, for the slots. UTC if left out.'],
]

const TRAIN_EXAMPLE = `{
  "timezone": "Europe/London",
  "repos": {
    "acme/web": {
      "defaultBranch": "main",
      "prodBranch": "production",
      "releaseWorkflow": "release.yml",
      "slots": ["10:00", "14:00", "16:00"],
      "skip": ["Fri 16:00"],
      "verify": { "workflow": "staging.yml" },
      "holdWorkflow": "hold.yml"
    }
  }
}`
