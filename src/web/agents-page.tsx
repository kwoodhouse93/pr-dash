import { useEffect, useRef } from 'react'
import { type AgentThreads, NO_THREADS, sourceLabel } from '../shared/agent-threads.ts'
import { tokensSaid } from '../shared/tokens.ts'
import type { PullRequest } from '../shared/types.ts'
import { type AgentGroup, type AgentItem, type AgentLine, agentLines, type AgentsGroup, groupLines, statusLabel, timeOf } from './agent-lines.ts'
import { ColdIn, dollars, PullChip, Strip, usedBy } from './agent-parts.tsx'
import { withCode } from './agents.tsx'
import { useMovingRows } from './motion.tsx'
import { SessionPage } from './session-page.tsx'

const GROUPS: { id: AgentsGroup; label: string }[] = [
  { id: 'state', label: 'State' },
  { id: 'cold', label: 'Going cold' },
  { id: 'machine', label: 'Machine' },
  { id: 'pull', label: 'Pull request' },
]

/** What the page is grouped by. */
export function AgentsGroups({ group, onGroup }: { group: AgentsGroup; onGroup: (group: AgentsGroup) => void }) {
  return (
    <div className="segmented" role="group" aria-label="Group agents by">
      {GROUPS.map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={group === id} onClick={() => onGroup(id)}>
          {label}
        </button>
      ))}
    </div>
  )
}

/**
 * The page: every agent session on the lists and every other one its provider or its machine lists. A line says what
 * the session is doing, for how long, where, on what and with how many tokens. Clicking one opens the session, with
 * the rest beside it.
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
  const groups = groupLines(lines, group)
  if (shown)
    return (
      <SessionPage key={shown.key} line={shown} listed={listed !== undefined} groups={groups} known={known} now={now} onOpen={onOpen} onConnect={onConnect} />
    )
  return (
    <div className="queue-page agents-page">
      <div className="agent-line agent-heads" aria-hidden="true">
        <span className="agent-main" />
        <span className="agent-strip">Last 2 hours</span>
        <span className="agent-where">Where</span>
        <span className="agent-time">Time</span>
        <span className="agent-tokens">Tokens</span>
      </div>
      {/* One flat list, so a line that changes group is moved there and keeps its focus, where one in a box of its own would be made again. */}
      <div ref={list} className="agent-list">
        {groups.flatMap((shown) => [
          <GroupHead key={`group:${shown.id}`} group={shown} known={known} />,
          ...shown.lines.map((line) => (
            <Line
              key={line.id}
              line={line}
              group={shown.id}
              known={known}
              now={now}
              showPull={group !== 'pull'}
              // Coming back from a session returns to its line.
              focused={last.current?.key === line.key}
              onOpen={() => onOpen(line.key)}
            />
          )),
        ])}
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
  focused,
  onOpen,
}: {
  line: AgentLine
  /** The group it is under, by its id. */
  group: string
  known: Map<string, PullRequest>
  now: number
  showPull: boolean
  focused: boolean
  onOpen: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  // Only as the lines come back, not each time they change.
  useEffect(() => {
    if (focused) button.current?.focus()
  }, [])
  const time = timeOf(line, now)
  const { status, tokens, costUsd } = line
  return (
    <div className="agent-line" data-status={status} data-flip={line.id} data-group={group}>
      <i className={`agent-dot ${status}`} aria-hidden="true" />
      <div className="agent-main">
        <div className="agent-name">
          <button ref={button} type="button" className="agent-open" onClick={onOpen}>
            {line.title}
          </button>
          {showPull && line.pulls[0] ? <PullChip pull={line.pulls[0]} known={known} /> : null}
          {showPull && line.pulls.length > 1 ? <span className="agent-more">+{line.pulls.length - 1}</span> : null}
          {line.branch ? <code className="agent-branch">{line.branch}</code> : null}
          {line.cache ? <ColdIn cache={line.cache} now={now} /> : null}
        </div>
        <p className="agent-says">
          <span className="visually-hidden">{statusLabel(status)}: </span>
          {withCode(line.says)}
        </p>
      </div>
      <Strip spans={line.spans} now={now} />
      <div className="agent-where">
        {line.place ?? '–'}
        <small>{sourceLabel(line.source)}</small>
      </div>
      <div className="agent-time" title={time.title}>
        {time.main}
        {time.sub ? <small>{time.sub}</small> : null}
      </div>
      <div className="agent-tokens" title={tokens ? tokensSaid(tokens) : undefined}>
        {usedBy(line)}
        {tokens && costUsd !== null ? <small>{dollars(costUsd)}</small> : null}
      </div>
    </div>
  )
}
