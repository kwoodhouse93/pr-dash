import { Icon } from '../icons.tsx'
import { type ReactNode, useEffect, useState } from 'react'
import { anchorLabel, type DiffFile } from '../../shared/diff.ts'
import type { CodeTour, PlacedStep, TourState, TourStop, TourView } from '../../shared/tour.ts'
import type { AgentSession, PullRequest } from '../../shared/types.ts'
import { useAgentLaunch, useAgentName } from '../agent-launch.tsx'
import { AgentProgress, SessionLinks, statusDetail } from '../agents.tsx'
import { api } from '../api.ts'
import { formatAgo, formatExact } from '../format.ts'
import { Markdown } from '../markdown.tsx'
import { FileRow } from './tree.tsx'

/** The pull request's stored tour, read when it has one and again when a newer one is written. */
export function useStoredTour(pr: PullRequest): CodeTour | null {
  const [tour, setTour] = useState<CodeTour | null>(null)
  const written = pr.tour ? `${pr.tour.agentId}:${pr.tour.writtenAt}` : null
  useEffect(() => {
    if (!written) return setTour(null)
    let cancel = false
    api
      .tour(pr.key)
      .then(({ tour: read }) => {
        if (!cancel) setTour(read)
      })
      .catch(() => {
        // The page is still a review page without its tour; the next snapshot tries again.
      })
    return () => {
      cancel = true
    }
  }, [pr.key, written])
  return tour
}

/** The changed files in the tour's order, numbered, with the ones to skim at the end. */
export function TourFiles({
  order,
  active,
  viewed,
  talk,
  onPick,
}: {
  order: TourStop[]
  active: string | null
  viewed: (file: DiffFile) => boolean
  talk: Map<string, number>
  onPick: (path: string) => void
}) {
  const read = order.filter((stop) => !stop.skim)
  const skim = order.filter((stop) => stop.skim)
  const row = (stop: TourStop, mark: ReactNode) => (
    <li key={stop.file.path}>
      <FileRow
        file={stop.file}
        label={shortPath(stop.file.path)}
        mark={mark}
        active={stop.file.path === active}
        seen={viewed(stop.file)}
        talk={talk.get(stop.file.path) ?? 0}
        onPick={onPick}
      />
    </li>
  )
  return (
    <nav className="dv-tree" aria-label="Changed files in tour order">
      <ul className="dv-tree-root dv-tour-files">
        {read.map((stop, index) => row(stop, index + 1))}
        {skim.length > 0 ? <li className="dv-tour-skim">Skim</li> : null}
        {skim.map((stop) => row(stop, '·'))}
      </ul>
    </nav>
  )
}

/** The last two parts of a path, which is usually enough to tell files apart. */
function shortPath(path: string): string {
  return path.split('/').slice(-2).join('/')
}

/** The Tour tab: a way to start one, the agent at work, or the tour itself. */
export function TourPanel({
  pr,
  state,
  view,
  current,
  onPick,
  stackNeeding = [],
}: {
  pr: PullRequest
  state: TourState
  /** The other pull requests in the stack with no tour and none being written. */
  stackNeeding?: PullRequest[]
  /** The tour laid over the diff, once both have loaded. */
  view: TourView | null
  current: string | null
  onPick: (step: PlacedStep) => void
}) {
  const { launch, pending, error } = useAgentLaunch()
  const name = useAgentName(pr.repo)
  const starting = pending !== null
  const start = (label: string, primary = true) => (
    <button
      type="button"
      className={primary ? 'primary' : 'ghost'}
      disabled={starting}
      aria-busy={starting}
      onClick={() => void launch(pr, { kind: 'tour' }, { stay: true })}
    >
      {starting ? `Starting ${name}…` : label}
    </button>
  )
  const failure = error ? <p className="launch-error">{error}</p> : null

  if (state.kind === 'none') {
    return (
      <div className="dv-tour dv-tour-empty">
        <p>An agent reads the change and walks you through it in the order that makes sense of it, stopping on the lines that matter.</p>
        <div className="dv-tour-start">
          <button
            type="button"
            className="dv-tour-make"
            disabled={starting}
            aria-busy={starting}
            onClick={() => void launch(pr, { kind: 'tour' }, { stay: true })}
          >
            <Icon name="spark" />
            {starting ? `Starting ${name}…` : `Make a tour with ${name}`}
          </button>
          {stackNeeding.length > 0 ? (
            <button
              type="button"
              className="text-btn dv-tour-stack"
              disabled={starting}
              title={`Also tours ${stackNeeding.map((other) => `#${other.number}`).join(', ')}, one agent each`}
              onClick={async () => {
                // One agent for each pull request, started in turn.
                for (const other of [pr, ...stackNeeding]) await launch(other, { kind: 'tour' }, { stay: true })
              }}
            >
              or the whole stack · {stackNeeding.length + 1}
            </button>
          ) : null}
        </div>
        <p className="faint">It only reads. Nothing is committed or pushed.</p>
        {failure}
      </div>
    )
  }
  if (state.kind === 'running') {
    return (
      <div className="dv-tour dv-tour-empty">
        <Writing session={state.session} />
      </div>
    )
  }
  if (state.kind === 'failed') {
    return (
      <div className="dv-tour dv-tour-empty">
        <p>{state.reason}</p>
        <p className="agent-links">
          <SessionLinks session={state.session} />
        </p>
        {start('Try again')}
        {failure}
      </div>
    )
  }
  if (!view) return <p className="faint dv-message">Loading the tour…</p>

  const { tour, steps, stale } = view
  const missed = tour.steps.length - steps.length
  return (
    <div className="dv-tour">
      {stale ? (
        <div className="dv-stale">
          <p>
            {tour.headSha ? (
              <>
                Written for <code>{tour.headSha.slice(0, 7)}</code>. The branch has moved since, so a step may now sit on other code.
              </>
            ) : (
              'The agent did not say which commit it read, so a step may sit on other code.'
            )}
          </p>
        </div>
      ) : null}
      <Markdown className="dv-tour-summary" text={tour.summary} />
      <ol className="dv-tour-steps">
        {steps.map((step) => (
          <li key={step.id}>
            <button
              type="button"
              className={step.id === current ? 'current' : undefined}
              aria-current={step.id === current ? 'step' : undefined}
              onClick={() => onPick(step)}
            >
              <span className="dv-tour-number">{step.number}</span>
              <span className="dv-tour-step">
                <strong>{step.title}</strong>
                <span className="dv-tour-where">
                  {shortPath(step.path)}, {anchorLabel(step)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {missed > 0 ? (
        <p className="faint dv-tour-missed">
          {missed} step{missed === 1 ? '' : 's'} not shown: {missed === 1 ? 'its lines are' : 'their lines are'} not in the diff.
        </p>
      ) : null}
      <footer className="dv-tour-foot">
        {state.running ? (
          <Writing session={state.running} />
        ) : (
          <>
            <span className="faint" title={formatExact(state.meta.writtenAt)}>
              Written {formatAgo(state.meta.writtenAt)}
            </span>
            {start('New tour', false)}
          </>
        )}
      </footer>
      {failure}
    </div>
  )
}

function Writing({ session }: { session: AgentSession }) {
  return (
    <div className="dv-tour-writing">
      <p>{statusDetail(session)}</p>
      <AgentProgress session={session} />
      <p className="faint agent-links">
        Started {formatAgo(session.createdAt)}. <SessionLinks session={session} />
      </p>
    </div>
  )
}

/** A step of the tour, drawn under the last of its lines. */
export function StepCard({
  step,
  total,
  current,
  onStep,
  onComment,
}: {
  step: PlacedStep
  total: number
  current: boolean
  onStep: (id: string, by: -1 | 0 | 1) => void
  onComment: () => void
}) {
  return (
    <article className={`thread-card dv-step${current ? ' current' : ''}`} data-step={step.id} onClick={() => onStep(step.id, 0)}>
      <header className="dv-step-head">
        <span className="dv-tour-number">{step.number}</span>
        <strong>{step.title}</strong>
        <span className="faint">
          {step.number} of {total}
        </span>
      </header>
      {step.body ? <Markdown text={step.body} /> : null}
      <div className="thread-actions" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="ghost" disabled={step.number === 1} onClick={() => onStep(step.id, -1)}>
          Back
        </button>
        <button type="button" className="ghost" disabled={step.number === total} onClick={() => onStep(step.id, 1)}>
          Next
        </button>
        <button type="button" className="ghost" onClick={onComment}>
          Comment on this
        </button>
        <span className="faint dv-hint">
          <kbd>N</kbd> <kbd>P</kbd>
        </span>
      </div>
    </article>
  )
}
