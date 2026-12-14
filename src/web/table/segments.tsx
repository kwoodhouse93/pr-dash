import { useContext } from 'react'
import { stepLabel } from '../../shared/queue.ts'
import { SEGMENT_LABEL, type SegmentState } from '../../shared/segments.ts'
import { downstackKeys, type Parents } from '../../shared/stacks.ts'
import type { PullRequest } from '../../shared/types.ts'
import { MotionContext, useTable } from './context.tsx'

/** `out` is a pull request listed in another section, or not in this view. */
export type SegmentNode = { pr: PullRequest; state: SegmentState; out?: boolean; above: SegmentNode[] }

/** The shown pull requests as a tree, bottom first. One hidden in between does not break the line. */
export function segmentForest(bottomFirst: { pr: PullRequest; state: SegmentState; out?: boolean }[], parents: Parents): SegmentNode[] {
  const nodes = new Map<string, SegmentNode>(bottomFirst.map((item) => [item.pr.key, { ...item, above: [] }]))
  const roots: SegmentNode[] = []
  // Top first, so the branch that is listed first is also drawn first.
  for (const item of bottomFirst.slice().reverse()) {
    const node = nodes.get(item.pr.key)!
    const below = downstackKeys(parents, item.pr.key)
      .slice(1)
      .find((key) => nodes.has(key))
    if (below) nodes.get(below)!.above.push(node)
    else roots.push(node)
  }
  return roots
}

export function branchCount(nodes: SegmentNode[]): number {
  return nodes.reduce((total, node) => total + (node.above.length ? branchCount(node.above) : 1), 0)
}

/** One segment for each pull request. Where the stack branches, each branch gets its own line. */
export function SegmentRun({ nodes }: { nodes: SegmentNode[] }) {
  const { mode, queueByKey: marks } = useTable()
  const { leaving } = useContext(MotionContext)
  if (nodes.length === 0) return null
  if (nodes.length > 1) {
    return (
      <span className="seg-fork">
        {nodes.map((node) => (
          <span key={node.pr.id} className="segments">
            <SegmentRun nodes={[node]} />
          </span>
        ))}
      </span>
    )
  }
  const node = nodes[0]!
  // While the stack is in the merge queue, the segment being merged pulses and the ones that have landed are green.
  const step = marks.get(node.pr.key)?.status
  const queued = step === 'merged' || step === 'restacked' ? ' q-done' : step === 'merging' || step === 'rebasing' || step === 'waiting' ? ' q-live' : ''
  return (
    <>
      <i
        className={`seg ${node.state}${node.out ? ' out' : ''}${queued}${leaving.has(node.pr.key) ? ' leaving' : ''}`}
        title={`#${node.pr.number} · ${step ? stepLabel(step) : SEGMENT_LABEL[mode][node.state]}${node.out ? ' · not in this section' : ''}`}
      />
      <SegmentRun nodes={node.above} />
    </>
  )
}
