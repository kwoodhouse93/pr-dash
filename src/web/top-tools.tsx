import type { ShownStatus } from '../shared/agent-threads.ts'
import { agentsSummary } from '../shared/agents.ts'
import { queueSummary, type QueueSnapshot } from '../shared/queue.ts'
import { Roll } from './motion.tsx'
import { Icon } from './icons.tsx'

// The buttons at the right of the header that say how things stand: the agents and the merge queue.

export function AgentsButton({ statuses, pressed, onClick }: { statuses: ShownStatus[]; pressed: boolean; onClick: () => void }) {
  const { running, label } = agentsSummary(statuses)
  return (
    <button
      type="button"
      className="tool-btn agents-tool"
      data-state={running > 0 ? 'active' : undefined}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon name="agents" />
      {running > 0 ? <Roll className="tool-count" value={running} /> : null}
    </button>
  )
}

export function QueueButton({ queue, pressed, onClick }: { queue: QueueSnapshot | null; pressed: boolean; onClick: () => void }) {
  const { count, held, state, label } = queueSummary(queue?.entries ?? [])
  return (
    <button type="button" className="tool-btn queue-tool" data-state={state} aria-pressed={pressed} aria-label={label} title={label} onClick={onClick}>
      <Icon name="queue" />
      {count > 0 ? <span className="tool-count">{count}</span> : null}
      {held > 0 ? <span className="pip held" /> : null}
    </button>
  )
}
