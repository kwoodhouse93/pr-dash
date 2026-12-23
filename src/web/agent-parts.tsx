import type { HistorySpan } from '../shared/history.ts'
import { formatTokens, tokenTotal } from '../shared/tokens.ts'
import type { PullRequest } from '../shared/types.ts'
import type { AgentLine } from './agent-lines.ts'
import { PrLink } from './pr-links.tsx'

/** A pull request by its short name, with a dot for its checks when it is on a list here. */
export function PullChip({ pull: { repo, number }, known }: { pull: AgentLine['pulls'][number]; known: Map<string, PullRequest> }) {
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

/** Less than this left is worth hurrying for. */
const SOON_MS = 10 * 60_000
export const coldSoon = (cache: AgentLine['cache'], now: number): boolean => cache !== null && cache.until - now < SOON_MS
export const coldIn = (until: number, now: number) => `${Math.max(1, Math.floor((until - now) / 60_000))}m`

/** How long Claude stays ready for the next reply, as a ring that empties. With `size`, how much it would read again after too. */
export function ColdIn({ cache, now, size: sized }: { cache: NonNullable<AgentLine['cache']>; now: number; size: boolean }) {
  const { at, until, tokens } = cache
  const left = until - now
  const minutes = coldIn(until, now)
  const size = formatTokens(tokens)
  return (
    <span
      className="agent-cold"
      data-soon={coldSoon(cache, now) ? '' : undefined}
      title={`Goes cold in ${minutes}. A reply after that reads ${size} tokens again.`}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        <circle cx="8" cy="8" r="6" pathLength="1" strokeDasharray={`${Math.min(1, left / (until - at))} 1`} />
      </svg>
      <span className={sized ? 'visually-hidden' : undefined}>Cold in</span>
      {minutes}
      {sized ? <small>{size}</small> : null}
    </span>
  )
}

const WINDOW_MS = 2 * 60 * 60_000
/** Whether a session did anything in the time the strip covers. */
export const hasStrip = (spans: HistorySpan[], now: number): boolean => spans.some((span) => span.to > now - WINDOW_MS)

/** What a session was doing over the last two hours. */
export function Strip({ spans, now }: { spans: HistorySpan[]; now: number }) {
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

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
export const dollars = (amount: number) => usd.format(amount)

/** A count of tokens is what a session used. Without one, what its provider says it cost is the nearest thing. */
export function usedBy({ tokens, costUsd }: Pick<AgentLine, 'tokens' | 'costUsd'>): string | null {
  return tokens ? formatTokens(tokenTotal(tokens)) : costUsd === null ? null : dollars(costUsd)
}
