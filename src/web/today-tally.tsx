import type { ReactNode } from 'react'
import { AgentCandles, MergeTrees } from './christmas.tsx'
import { Roll } from './motion.tsx'
import type { ActivityView } from './activity.tsx'

/** The most marks drawn beside a count. The number says the rest. */
const TICKS_SHOWN = 12

type TodayTallyProps = {
  /** Your pull requests merged today. */
  merged: { key: string; number: number }[]
  /** The numbers of the pull requests you reviewed today. */
  reviewed: number[]
  /** How many agents you started today. */
  agents: number
  /** At Christmas, merges are drawn as trees and agents as candles. */
  trees: boolean
  candles: boolean
  onOpen: (view: ActivityView) => void
}

/** What you have done today, at the right of every page's top bar. Each side opens its own side of Activity. Nothing shows until there is something to count. */
export function TodayTally({ merged, reviewed, agents, trees, candles, onOpen }: TodayTallyProps) {
  const pulls = merged.length + reviewed.length
  if (pulls + agents === 0) return null
  return (
    <div className="tally">
      {pulls > 0 ? (
        <button type="button" aria-label="Pull request activity" onClick={() => onOpen('pulls')}>
          {merged.length > 0 ? (
            <Part title={`Your pull requests merged today: ${merged.map((pr) => `#${pr.number}`).join(', ')}`} count={merged.length} word="merged">
              {trees ? <MergeTrees count={merged.length} /> : null}
            </Part>
          ) : null}
          {reviewed.length > 0 ? (
            <Part
              name="reviewed"
              title={`Pull requests you reviewed today: ${reviewed.map((number) => `#${number}`).join(', ')}`}
              count={reviewed.length}
              word="reviewed"
            />
          ) : null}
        </button>
      ) : null}
      {agents > 0 ? (
        <button type="button" aria-label="Agent activity" onClick={() => onOpen('agents')}>
          <Part name="agents" title={`Agents you started today: ${agents}`} count={agents} word={agents === 1 ? 'agent' : 'agents'}>
            {candles ? <AgentCandles count={agents} /> : null}
          </Part>
        </button>
      ) : null}
      <span className="tally-today">today</span>
    </div>
  )
}

/** One count. `children` is drawn in place of its ticks. */
function Part({ name = '', title, count, word, children }: { name?: string; title: string; count: number; word: string; children?: ReactNode }) {
  return (
    <span className={`tally-part ${name}`.trim()} title={title}>
      {children ?? (
        <span className="ticks" aria-hidden="true">
          {Array.from({ length: Math.min(count, TICKS_SHOWN) }, (_, index) => (
            <i key={index} />
          ))}
        </span>
      )}
      <span>
        <Roll value={count} /> {word}
      </span>
    </span>
  )
}
