import { useEffect, useState } from 'react'
import { canMergeSlice, canSquashMerge } from '../../shared/merge.ts'
import { stepLabel } from '../../shared/queue.ts'
import { SEGMENT_LABEL, segmentState } from '../../shared/segments.ts'
import type { PullRequest } from '../../shared/types.ts'
import type { StackBlock } from '../../shared/view.ts'
import { firstToReview } from '../diff/stack-strip.tsx'
import { useViewer } from '../feedback.tsx'
import { ClickCard, MenuItem, PopBody, PopHead, useMenuClose } from '../menus.tsx'
import { mergeLineOf, useStackLock, useTable } from './context.tsx'
import { foremost } from './merge.tsx'
import { StackThreadsItem, stackTargets } from './row-menu.tsx'
import { segmentForest, SegmentRun } from './segments.tsx'

function shownKeys(block: StackBlock): Set<string> {
  return new Set(block.rows.flatMap((row) => (row.type === 'pr' ? [row.pr.key] : [])))
}

/** Some of the stack is listed in another section, or left out of this view. */
export function isSplit(block: StackBlock): boolean {
  return block.stackKeys.length > shownKeys(block).size
}

/**
 * The whole stack as segments: those listed in this section filled, the rest outlined. Pressed, it opens a map of
 * the stack, with a way to each pull request and what can be done to the stack as a whole.
 * `current` is the pull request on the row, or null on a row that stands for several.
 */
export function StackMap({ id, block, current }: { id: string; block: StackBlock; current: string | null }) {
  const { mode, prByKey } = useTable()
  const viewer = useViewer()
  const here = shownKeys(block)
  const prs = block.stackKeys.flatMap((key) => {
    const pr = prByKey.get(key)
    return pr ? [pr] : []
  })
  if (prs.length <= here.size) return null
  // Bottom of the stack first, so the strip reads in the order the pull requests merge.
  const segments = prs
    .slice()
    .reverse()
    .map((pr) => ({ pr, state: segmentState(pr, mergeLineOf(block, pr.key, prByKey), mode, viewer), out: !here.has(pr.key) }))
  const label = `Stack of ${prs.length} pull requests, ${here.size} in this section. Bottom first: ${segments
    .map((segment) => `#${segment.pr.number} ${SEGMENT_LABEL[mode][segment.state]}${segment.out ? ', elsewhere' : ''}`)
    .join('; ')}`
  return (
    <ClickCard
      id={id}
      className="stack-map"
      align="end"
      ariaLabel={label}
      panelClassName="stack-map-menu"
      label={
        <span className="segments" aria-hidden="true">
          <SegmentRun nodes={segmentForest(segments, block.parents)} />
        </span>
      }
    >
      <StackMapBody block={block} prs={prs} here={here} current={current} />
    </ClickCard>
  )
}

/** Marks the rows a line of the map points at, wherever they are in the table. */
function pointAt(key: string | null) {
  for (const row of document.querySelectorAll('table.prs tr.map-target')) row.classList.remove('map-target')
  if (!key) return
  const quoted = CSS.escape(key)
  for (const row of document.querySelectorAll(`table.prs tr[data-row="${quoted}"], table.prs tr[data-keys~="${quoted}"]`)) {
    row.classList.add('map-target')
  }
}

function StackMapBody({ block, prs, here, current }: { block: StackBlock; prs: PullRequest[]; here: Set<string>; current: string | null }) {
  const { mode, prByKey, queueByKey, listed, onReveal, onOpenDiff, onMerge, onStackMerge, stackMethod } = useTable()
  const viewer = useViewer()
  const close = useMenuClose()
  const { locked, lock, unlock } = useStackLock()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => () => pointAt(null), [])

  const bottomFirst = stackTargets(block.stackKeys, block.parents, prByKey)
  const start = firstToReview(bottomFirst, viewer)
  // Merging from this section takes the top of what is listed here and everything below it.
  const top = block.rows.find((row) => row.type === 'pr')?.pr ?? null
  const mark = foremost(block.stackKeys, queueByKey)
  const ordered = top ? mergeLineOf(block, top.key, prByKey) : []
  const count = top ? canMergeSlice(ordered, top.key) : null
  const busy = pending || locked

  const queue = (run: () => Promise<void>) => {
    if (busy || !lock()) return
    setPending(true)
    setError(null)
    void run()
      .then(close, (caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not queue that merge'))
      .finally(() => {
        setPending(false)
        unlock()
      })
  }

  const mergeItem = () => {
    if (mode !== 'mine' || !top || top.isDraft) return null
    if (mark) return <MenuItem icon="queue" label={stepLabel(mark.status)} right="in the merge queue" disabled onClick={() => {}} />
    if (count != null) {
      return (
        <MenuItem
          icon="merge"
          label={pending ? 'Queuing…' : `Merge ${count} pull requests`}
          name={`Squash and merge #${top.number} and the ${count - 1} below it`}
          right={`up to #${top.number}`}
          disabled={busy}
          onClick={() => queue(() => onStackMerge(top.key, stackMethod))}
        />
      )
    }
    if (canSquashMerge(top)) {
      return <MenuItem icon="merge" label={pending ? 'Queuing…' : `Merge #${top.number}`} disabled={busy} onClick={() => queue(() => onMerge(top.key))} />
    }
    return (
      <MenuItem
        icon="merge"
        label={`Merge up to #${top.number}`}
        right="not ready"
        title="Not every pull request up to here can merge yet"
        disabled
        onClick={() => {}}
      />
    )
  }

  return (
    <>
      <PopHead title={`Stack of ${prs.length}`} sub={`${here.size} in this section · top first`} />
      <PopBody list>
        {prs.map((pr) => {
          const state = segmentState(pr, mergeLineOf(block, pr.key, prByKey), mode, viewer)
          const issues = pr.linearIssues.map((issue) => issue.identifier).join(', ') || 'No issue'
          const shown = listed(pr.key)
          const where =
            pr.key === current ? `This row · ${issues}` : here.has(pr.key) ? `In this section · ${issues}` : shown ? issues : `Not in this view · ${issues}`
          const line = (
            <>
              <span className="segments" aria-hidden="true">
                <i className={`seg ${state}`} />
              </span>
              <span className="stack-map-number">#{pr.number}</span>
              <span className="stack-map-text">
                <span className="stack-map-title">{pr.title}</span>
                <span className="stack-map-where">{where}</span>
              </span>
            </>
          )
          if (pr.key === current) {
            return (
              <div key={pr.key} className="stack-map-row current" aria-current="true">
                {line}
              </div>
            )
          }
          return (
            <button
              key={pr.key}
              type="button"
              className={`menu-item stack-map-row${here.has(pr.key) ? ' here' : ''}`}
              aria-label={`${shown ? 'Go to' : 'Review'} #${pr.number} ${pr.title}, ${where}`}
              onMouseEnter={() => pointAt(pr.key)}
              onMouseLeave={() => pointAt(null)}
              onFocus={() => pointAt(pr.key)}
              onBlur={() => pointAt(null)}
              onClick={() => {
                close()
                if (shown) onReveal(pr.key)
                else onOpenDiff(pr.key)
              }}
            >
              {line}
              <span className="menu-right">{shown ? 'Go' : 'Review'}</span>
            </button>
          )
        })}
        <div className="menu-rule" />
        {mergeItem()}
        {start ? (
          <MenuItem
            icon="file"
            label="Review stack"
            name={`Review the stack from #${start.number}`}
            right={`from #${start.number}`}
            onClick={() => {
              close()
              onOpenDiff(start.key)
            }}
          />
        ) : null}
        <StackThreadsItem stack={bottomFirst} onStarted={close} />
        {error ? <p className="merge-error">{error}</p> : null}
      </PopBody>
    </>
  )
}
