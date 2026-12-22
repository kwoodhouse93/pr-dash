import { type ReactNode, useId, useState } from 'react'
import { type AgentThreads, inTerminal, NO_THREADS, sourceLabel } from '../shared/agent-threads.ts'
import type { HistorySpan } from '../shared/history.ts'
import { formatTokens, tokenParts, tokensSaid, tokenTotal } from '../shared/tokens.ts'
import type { PullRequest } from '../shared/types.ts'
import { type AgentGroup, type AgentItem, type AgentLine, agentLines, type AgentsGroup, going, groupLines, statusLabel, timeOf } from './agent-lines.ts'
import { SessionDetail, SessionLinks, withCode } from './agents.tsx'
import { formatExact } from './format.ts'
import { Fold } from './motion.tsx'
import { PrLink } from './pr-links.tsx'

const GROUPS: { id: AgentsGroup; label: string }[] = [
  { id: 'state', label: 'State' },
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
 * the session is doing, for how long, where, on what and with how many tokens, and opens to the rest.
 */
export function AgentsPage({
  items,
  pulls = [],
  running = NO_THREADS,
  group = 'state',
  now = Date.now(),
}: {
  items: AgentItem[]
  /** Every pull request on the lists, to say how the ones agents work on are doing. */
  pulls?: PullRequest[]
  running?: AgentThreads
  group?: AgentsGroup
  now?: number
}) {
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  function toggle(id: string) {
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }
  const lines = agentLines(items, running, now)
  if (lines.length === 0) {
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
  return (
    <div className="queue-page agents-page">
      <div className="agent-line agent-heads" aria-hidden="true">
        <span className="agent-main" />
        <span className="agent-strip">Last 2 hours</span>
        <span className="agent-where">Where</span>
        <span className="agent-time">Time</span>
        <span className="agent-tokens">Tokens</span>
      </div>
      {groupLines(lines, group).map((shown) => (
        <section key={shown.id}>
          <GroupHead group={shown} known={known} />
          {shown.lines.map((line) => (
            <Line key={line.id} line={line} known={known} now={now} showPull={group !== 'pull'} open={open.has(line.id)} onToggle={() => toggle(line.id)} />
          ))}
        </section>
      ))}
    </div>
  )
}

function GroupHead({ group: { title, pull, lines }, known }: { group: AgentGroup; known: Map<string, PullRequest> }) {
  const pr = pull ? known.get(`${pull.repo}#${pull.number}`) : null
  return (
    <h2 className="queue-repo-head">
      {pull ? <PullChip pull={pull} known={known} /> : title}
      {pr ? <span className="agent-group-title">{pr.title}</span> : null}
      <span className="queue-repo-sum">{lines.length}</span>
    </h2>
  )
}

/** A pull request by its short name, with a dot for its checks when it is on a list here. */
function PullChip({ pull: { repo, number }, known }: { pull: AgentLine['pulls'][number]; known: Map<string, PullRequest> }) {
  const pr = known.get(`${repo}#${number}`)
  return (
    <span className="agent-pull" title={pr?.title}>
      <PrLink url={`https://github.com/${repo}/pull/${number}`}>
        {pr ? <i className={pr.ci} aria-hidden="true" /> : null}
        {repo.split('/')[1]} #{number}
      </PrLink>
    </span>
  )
}

const WINDOW_MS = 2 * 60 * 60_000

/** What a session was doing over the last two hours. */
function Strip({ spans, now }: { spans: HistorySpan[]; now: number }) {
  const from = now - WINDOW_MS
  const shown = spans.filter((span) => span.to > from)
  return (
    <span className="agent-strip" aria-hidden="true">
      {shown.map((span) => {
        const left = Math.max(0, span.from - from) / WINDOW_MS
        return <i key={span.from} className={span.doing} style={{ left: `${left * 100}%`, width: `${((span.to - from) / WINDOW_MS - left) * 100}%` }} />
      })}
    </span>
  )
}

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function Line({
  line,
  known,
  now,
  showPull,
  open,
  onToggle,
}: {
  line: AgentLine
  known: Map<string, PullRequest>
  now: number
  showPull: boolean
  open: boolean
  onToggle: () => void
}) {
  const bodyId = useId()
  const time = timeOf(line, now)
  const { status, tokens, costUsd } = line
  // A count of tokens is what a session used. Without one, what its provider says it cost is the nearest thing.
  const used = tokens ? formatTokens(tokenTotal(tokens)) : costUsd === null ? null : dollars.format(costUsd)
  return (
    <section className="agent-section" data-open={open || undefined}>
      <div className="agent-line" data-status={status}>
        <i className={`agent-dot ${status}`} aria-hidden="true" />
        <div className="agent-main">
          <div className="agent-name">
            <button type="button" className="agent-open" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
              {line.title}
            </button>
            {showPull && line.pulls[0] ? <PullChip pull={line.pulls[0]} known={known} /> : null}
            {showPull && line.pulls.length > 1 ? <span className="agent-more">+{line.pulls.length - 1}</span> : null}
            {line.branch ? <code className="agent-branch">{line.branch}</code> : null}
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
          {used}
          {tokens && costUsd !== null ? <small>{dollars.format(costUsd)}</small> : null}
        </div>
      </div>
      <Fold open={open}>
        <div className="agent-detail" id={bodyId}>
          <Detail line={line} known={known} />
        </div>
      </Fold>
    </section>
  )
}

function Detail({ line, known }: { line: AgentLine; known: Map<string, PullRequest> }) {
  const { item, thread } = line
  const facts = <Facts line={line} known={known} />
  if (item) return <SessionDetail item={item} waiting={line.status === 'waiting'} about={facts} />
  if (!thread) return null
  const { activity } = thread
  return (
    <>
      {activity?.note && activity.note !== line.says ? <p>{activity.note}</p> : null}
      {facts}
      {inTerminal(thread.provider) ? null : (
        <div className="agent-links">
          <SessionLinks
            session={{ provider: thread.provider, agentId: thread.threadId, environmentId: thread.environmentId, url: thread.url, status: 'running' }}
          />
        </div>
      )}
    </>
  )
}

/** What is known of a session that its line has no room for. */
function Facts({ line, known }: { line: AgentLine; known: Map<string, PullRequest> }) {
  const { tokens, costUsd, item, pulls } = line
  const parts = tokens ? tokenParts(tokens) : null
  const started = new Date(line.startedAt).toISOString()
  const facts: [string, ReactNode][] = [
    ...(going(line.status) ? [] : ([['State', statusLabel(line.status)]] as [string, ReactNode][])),
    ...pulls.map((pull): [string, ReactNode] => {
      const pr = known.get(`${pull.repo}#${pull.number}`)
      return [
        'Pull request',
        <PrLink key={pull.number} className="external" url={`https://github.com/${pull.repo}/pull/${pull.number}`}>
          {pull.repo}#{pull.number}
          {pr ? ` ${pr.title}` : ''}
        </PrLink>,
      ]
    }),
    ...(item?.session.branch ? ([['Pushed to', <code key="branch">{item.session.branch}</code>]] as [string, ReactNode][]) : []),
    ['Started', formatExact(started)],
    ...(tokens && parts
      ? ([
          [parts.models.length > 1 ? 'Models' : 'Model', parts.models.join(', ')],
          ['Tokens', `${formatTokens(parts.read)} read, ${formatTokens(parts.cached)} from the cache, ${formatTokens(parts.written)} written`],
        ] as [string, ReactNode][])
      : []),
    ...(costUsd === null ? [] : ([['Cost', dollars.format(costUsd)]] as [string, ReactNode][])),
  ]
  return (
    <dl className="agent-facts">
      {facts.map(([name, value], index) => (
        <div key={`${name}${index}`}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
