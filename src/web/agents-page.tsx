import { type ReactNode, type SyntheticEvent, useEffect, useId, useRef, useState } from 'react'
import { type AgentThreads, NO_THREADS, sourceLabel } from '../shared/agent-threads.ts'
import { formatTokens } from '../shared/tokens.ts'
import type { PullRequest } from '../shared/types.ts'
import {
  type AgentGroup,
  type AgentItem,
  type AgentLine,
  agentLines,
  type AgentsGroup,
  groupLines,
  needsYou,
  openFor,
  statusLabel,
  timeOf,
  whenOf,
} from './agent-lines.ts'
import { ColdIn, coldIn, coldSoon, dollars, PullChip, usedBy } from './agent-parts.tsx'
import { withCode } from './agents.tsx'
import { useMovingRows } from './motion.tsx'
import { SessionPage } from './session-page.tsx'

const GROUPS: { id: AgentsGroup; label: string }[] = [
  { id: 'state', label: 'By state' },
  { id: 'cold', label: 'Going cold' },
  { id: 'machine', label: 'By machine' },
  { id: 'pull', label: 'By pull request' },
]

/** What the page is grouped by. */
export function AgentsGroups({ group, onGroup }: { group: AgentsGroup; onGroup: (group: AgentsGroup) => void }) {
  return (
    <select className="select" aria-label="Group agents" value={group} onChange={(event) => onGroup(event.target.value as AgentsGroup)}>
      {GROUPS.map(({ id, label }) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  )
}

/** How many of the sessions that are over the page shows until it is asked for the rest. */
const SHOWN = 5

/**
 * The page: every agent session on the lists and every other one its provider or its machine lists. One that needs the
 * user says what it asks. The rest are a line each: what, where and since when, with more on hover. Clicking one opens
 * the session, with the others beside it.
 */
export function AgentsPage({
  items,
  pulls = [],
  running = NO_THREADS,
  group = 'state',
  now = Date.now(),
  open,
  onOpen,
  onConnect,
}: {
  items: AgentItem[]
  /** Every pull request on the lists, to say how the ones agents work on are doing. */
  pulls?: PullRequest[]
  running?: AgentThreads
  group?: AgentsGroup
  now?: number
  /** The session that is open, by its key. */
  open: string | null
  onOpen: (key: string | null) => void
  /** Goes to where PR Dash is connected to T3 Code. */
  onConnect: () => void
}) {
  const lines = agentLines(items, running, now)
  const listed = open === null ? undefined : lines.find((line) => line.key === open)
  // A thread leaves the list as it ends. One being read stays open, as it was last seen.
  const last = useRef<AgentLine | null>(null)
  const list = useRef<HTMLDivElement>(null)
  useMovingRows(list, group)
  const [all, setAll] = useState(false)
  if (listed) last.current = listed
  const shown = listed ?? (open !== null && last.current?.key === open ? last.current : null)
  if (lines.length === 0 && !shown) {
    return (
      <div className="queue-page agents-page">
        <div className="empty">
          <h2>No agents yet</h2>
          <p>Start one from a pull request: fix its checks, resolve a conflict, answer a review thread, or ask for anything else.</p>
        </div>
      </div>
    )
  }
  const known = new Map([...pulls, ...items.map((item) => item.pr)].map((pr) => [pr.key, pr]))
  const groups = groupLines(lines, group, now)
  if (shown)
    return (
      <SessionPage key={shown.key} line={shown} listed={listed !== undefined} groups={groups} known={known} now={now} onOpen={onOpen} onConnect={onConnect} />
    )
  return (
    <div className="queue-page agents-page">
      {/* One flat list, so a line that changes group is moved there and keeps its focus, where one in a box of its own would be made again. */}
      <div ref={list} className="agent-list">
        {groups.flatMap((shown) => {
          const folds = !all && (shown.id === 'idle' || shown.id === 'recent') && shown.lines.length > SHOWN + 1
          const rest = shown.lines.length - SHOWN
          return [
            <GroupHead key={`group:${shown.id}`} group={shown} known={known} />,
            ...(folds ? shown.lines.slice(0, SHOWN) : shown.lines).map((line) => (
              <Line
                key={line.id}
                line={line}
                group={shown.id}
                known={known}
                now={now}
                showPull={group !== 'pull'}
                showCold={group === 'cold'}
                // Coming back from a session returns to its line.
                focused={last.current?.key === line.key}
                onOpen={() => onOpen(line.key)}
              />
            )),
            folds ? (
              <button key="more" type="button" className="agents-more" onClick={() => setAll(true)}>
                Show {rest} more
              </button>
            ) : null,
          ]
        })}
      </div>
    </div>
  )
}

function GroupHead({ group: { id, title, pull, lines }, known }: { group: AgentGroup; known: Map<string, PullRequest> }) {
  const pr = pull ? known.get(`${pull.repo}#${pull.number}`) : null
  return (
    <h2 className="queue-repo-head" data-flip={`group:${id}`}>
      {pull ? <PullChip pull={pull} known={known} /> : title}
      {pr ? <span className="agent-group-title">{pr.title}</span> : null}
      <span className="queue-repo-sum">{lines.length}</span>
    </h2>
  )
}

function Line({
  line,
  group,
  known,
  now,
  showPull,
  showCold,
  focused,
  onOpen,
}: {
  line: AgentLine
  /** The group it is under, by its id. */
  group: string
  known: Map<string, PullRequest>
  now: number
  showPull: boolean
  /** Shows when it goes cold however far off that is, where it is otherwise left until it is soon. */
  showCold: boolean
  focused: boolean
  onOpen: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const more = useId()
  // Only as the lines come back, not each time they change.
  useEffect(() => {
    if (focused) button.current?.focus()
  }, [])
  const { status, says, cache } = line
  const needs = needsYou(line, now)
  const working = status === 'creating' || status === 'running'
  return (
    <div
      className="agent-line"
      data-status={status}
      data-needs={needs || undefined}
      data-flip={line.id}
      data-group={group}
      onMouseEnter={turnCard}
      onFocus={turnCard}
    >
      <i className={`agent-dot ${status}`} aria-hidden="true" />
      <div className="agent-main">
        <div className="agent-name">
          <button ref={button} type="button" className="agent-open" aria-describedby={more} onClick={onOpen}>
            {line.title}
          </button>
          <span className="visually-hidden">{statusLabel(status)}</span>
          {working && says !== 'Working' ? <span className="agent-now">{withCode(says)}</span> : null}
          {showPull && line.pulls[0] ? <PullChip pull={line.pulls[0]} known={known} /> : null}
          {showPull && line.pulls.length > 1 ? <span className="agent-more">+{line.pulls.length - 1}</span> : null}
          {cache && (showCold || coldSoon(cache, now)) ? <ColdIn cache={cache} now={now} size={showCold} /> : null}
        </div>
        {needs ? <p className="agent-says">{withCode(says)}</p> : null}
      </div>
      <span className="agent-where">{line.place}</span>
      <span className="agent-time" title={timeOf(line, now).title}>
        {whenOf(line, now)}
      </span>
      <Card id={more} line={line} says={!needs && !working && says !== statusLabel(status) ? says : null} now={now} />
    </div>
  )
}

const CARD_PX = 130

/** Puts a line's card above it where there is no room under it. */
function turnCard({ currentTarget: row }: SyntheticEvent<HTMLElement>) {
  const bottom = row.closest('.scroll')?.getBoundingClientRect().bottom ?? window.innerHeight
  row.toggleAttribute('data-up', row.getBoundingClientRect().bottom + CARD_PX > bottom)
}

/** What a line leaves out, shown while it is pointed at or has the focus. */
function Card({ id, line, says, now }: { id: string; line: AgentLine; says: string | null; now: number }) {
  const { tokens, costUsd, cache, branch } = line
  const time = openFor(line, now)
  const used = usedBy(line)
  const facts: [string, ReactNode][] = [['Runs in', sourceLabel(line.source)]]
  if (time) facts.push([line.endedAt === null ? 'Open for' : 'Took', time])
  if (used) facts.push([tokens ? 'Tokens' : 'Cost', used])
  if (tokens && costUsd !== null) facts.push(['Cost', dollars(costUsd)])
  if (cache) facts.push(['Goes cold in', coldIn(cache.until, now)], ['Then reads again', formatTokens(cache.tokens)])
  if (branch) facts.push(['Branch', <code key="branch">{branch}</code>])
  return (
    <div id={id} className="agent-card">
      {says ? <p>{withCode(says)}</p> : null}
      <dl>
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
