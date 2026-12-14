import { type CSSProperties, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Rail } from '../../shared/rails.ts'
import { SEGMENT_LABEL, segmentState } from '../../shared/segments.ts'
import type { LinearIssue, PullRequest } from '../../shared/types.ts'
import { blockRails, type Bucket, type StackBlock, type ViewRow } from '../../shared/view.ts'
import { firstToReview } from '../diff/stack-strip.tsx'
import { Feedback, feedbackTarget, useViewer } from '../feedback.tsx'
import { isLinearIdentifier, IssueControls } from '../issue-controls.tsx'
import { RepoIcon } from '../repo-mark.tsx'
import { PrLink } from '../pr-links.tsx'
import { Agents } from './agents-cell.tsx'
import { Conflict, lowestBehindKey, UpToDate } from './branch.tsx'
import { ApprovalNeeded } from '../approval-pill.tsx'
import { Age, Authors, CopyNumber, OpenLinks, Size, When } from './cells.tsx'
import { CiControl } from './ci.tsx'
import {
  COLUMNS,
  mergeLineOf,
  motionClass,
  MotionContext,
  pressedControl,
  shownLevel,
  type StackLock,
  StackLockContext,
  useHolds,
  useStackLock,
  useTable,
} from './context.tsx'
import { foremost, MergeControls, QueueStatus } from './merge.tsx'
import { ReviewControl } from './review.tsx'
import { RowMenu } from './row-menu.tsx'
import { branchCount, segmentForest, SegmentRun } from './segments.tsx'
import { isSplit, StackMap } from './stack-map.tsx'

type Spine = 'start' | 'mid' | 'end' | 'only'

function spineClass(spine: Spine | null, tone: 'a' | 'b' | null): string {
  if (!spine) return ''
  return ` spine-${spine}${tone ? ` tone-${tone}` : ''}`
}

function spineAt(index: number, total: number): Spine {
  if (total <= 1) return 'only'
  if (index === 0) return 'start'
  if (index === total - 1) return 'end'
  return 'mid'
}

export function BlockRows({ bucket, block, tone }: { bucket: Bucket; block: StackBlock; tone: 'a' | 'b' | null }) {
  const shared = useTable()
  const openId = `${bucket.id}:${block.id}`
  const open = shared.expanded.has(openId)
  const lockRef = useRef(false)
  const [locked, setLocked] = useState(false)
  const stackLock: StackLock = {
    locked,
    lock: () => {
      if (lockRef.current) return false
      lockRef.current = true
      setLocked(true)
      return true
    },
    unlock: () => {
      lockRef.current = false
      setLocked(false)
    },
  }
  // For a moment after a stack is opened, its rows play their way in.
  const [unfolding, setUnfolding] = useState(false)
  const wasOpen = useRef(open)
  useLayoutEffect(() => {
    if (open === wasOpen.current) return
    wasOpen.current = open
    if (!open || !block.collapsible) return
    setUnfolding(true)
    const timer = window.setTimeout(() => setUnfolding(false), 600 + block.rows.length * 45)
    return () => window.clearTimeout(timer)
  }, [open])
  const unfoldAt = (index: number) => (unfolding ? Math.min(index, 14) : null)
  const visible = block.rows.flatMap((row) => (row.type === 'pr' ? [row.pr] : []))
  const stackTone = block.collapsible ? tone : null
  // A line that stands for hidden pull requests can show them here, dimmed, until it is pressed again.
  const [shownGaps, setShownGaps] = useState<ReadonlySet<string>>(() => new Set())
  const drawn = useMemo(() => drawnRows(block, shownGaps, shared.prByKey), [block, shownGaps, shared.prByKey])
  // The rail runs through the pull requests and the lines still folded. A line that was opened stands aside.
  const railed = useMemo(() => drawn.filter((item) => !(item.kind === 'gap' && item.open)), [drawn])
  const layout = useMemo(
    () => blockRails({ ...block, rows: railed.map((item) => (item.kind === 'pr' ? { type: 'pr' as const, pr: item.pr } : item.row)) }),
    [block, railed],
  )
  // A stack with branches draws a lane for each one. A straight stack keeps the single spine.
  const forked = stackTone != null && layout.lanes > 1
  const toggleGap = (id: string) =>
    setShownGaps((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const rows =
    !block.collapsible || open ? (
      drawn.map((item, index) => {
        const at = railed.indexOf(item)
        if (item.kind === 'gap') {
          const { row } = item
          let spine: Spine | null = null
          let rail: Rail | null = null
          let node = true
          if (at >= 0) {
            spine = stackTone ? spineAt(at, railed.length) : null
            rail = forked ? (layout.rails[at] ?? null) : null
          } else {
            // An opened line has no mark of its own. Between two pull requests the rail passes it by.
            node = false
            const next = railed.indexOf(drawn[index + 1]!)
            const below = forked && next >= 0 ? layout.rails[next] : null
            spine = stackTone && row.place === 'between' ? 'mid' : null
            rail = below ? { lane: below.lane, up: false, down: false, joins: [], through: below.up ? [...below.through, below.lane] : below.through } : null
          }
          const count = `${row.count} pull request${row.count === 1 ? '' : 's'}`
          return (
            <tr
              key={row.id}
              className={`ellipsis${rail ? ' forked' : ''}${spineClass(spine, stackTone)}${unfoldClass(unfoldAt(index))}`}
              style={unfoldStyle(unfoldAt(index))}
              data-flip={`${bucket.id}:${row.id}`}
            >
              <Grip spine={spine} rail={rail} hollow node={node} />
              <td />
              <td colSpan={COLUMNS - 2}>
                <button type="button" className="gap-toggle" aria-expanded={item.open} onClick={() => toggleGap(row.id)}>
                  {item.open ? `Hide ${count} ${row.place}` : `… ${count} ${row.place}`} · {row.reason}
                </button>
              </td>
            </tr>
          )
        }
        const spine = stackTone ? spineAt(at, railed.length) : null
        const rail = forked ? (layout.rails[at] ?? null) : null
        return (
          <DataRow
            key={item.ghost ? `ghost:${item.pr.id}` : item.pr.id}
            pr={item.pr}
            flip={`${bucket.id}:${item.ghost ? 'ghost:' : ''}${item.pr.key}`}
            unfold={unfoldAt(index)}
            block={block}
            child={block.collapsible}
            spine={spine}
            rail={rail}
            tone={stackTone}
            toggle={block.collapsible && !item.ghost && item.pr.id === visible[0]?.id ? openId : null}
            hideIssue={item.ghost ? undefined : (bucket.issueId ?? undefined)}
            ghost={item.ghost}
          />
        )
      })
    ) : (
      <SummaryRow
        key={block.id}
        block={block}
        visible={visible}
        flip={`${bucket.id}:${block.summary.topKey}`}
        openId={openId}
        spine="only"
        tone={stackTone}
        hideIssue={bucket.issueId ?? undefined}
      />
    )
  return <StackLockContext.Provider value={stackLock}>{rows}</StackLockContext.Provider>
}

type GapRow = Extract<ViewRow, { type: 'ellipsis' }>
type Drawn = { kind: 'pr'; pr: PullRequest; ghost: boolean } | { kind: 'gap'; row: GapRow; open: boolean }

/** The rows of an open stack, with the pull requests of each opened line set beside it: under it, or over it when it is below. */
function drawnRows(block: StackBlock, shownGaps: ReadonlySet<string>, prByKey: Map<string, PullRequest>): Drawn[] {
  return block.rows.flatMap((row): Drawn[] => {
    if (row.type === 'pr') return [{ kind: 'pr', pr: row.pr, ghost: false }]
    const open = shownGaps.has(row.id)
    const gap: Drawn = { kind: 'gap', row, open }
    if (!open) return [gap]
    const ghosts = row.keys.flatMap((key): Drawn[] => {
      const pr = prByKey.get(key)
      return pr ? [{ kind: 'pr', pr, ghost: true }] : []
    })
    return row.place === 'below' ? [...ghosts, gap] : [gap, ...ghosts]
  })
}

/** The first row of a stack that just opened only draws its rail. The rows under it come in one after another. */
function unfoldClass(index: number | null): string {
  return index === null ? '' : index === 0 ? ' unfold-top' : ' unfold'
}

function unfoldStyle(index: number | null): CSSProperties | undefined {
  return index === null ? undefined : ({ '--i': index } as CSSProperties)
}

function DataRow({
  pr,
  flip,
  unfold,
  block,
  child,
  spine,
  rail,
  tone,
  toggle,
  hideIssue,
  ghost = false,
}: {
  pr: PullRequest
  /** The row's name for sliding it to a new place. */
  flip: string
  /** Its place in a stack that has just been opened, or null. */
  unfold: number | null
  block: StackBlock
  child: boolean
  spine: Spine | null
  rail: Rail | null
  tone: 'a' | 'b' | null
  /** The stack this row opens and shuts, when it is the first row of one. */
  toggle: string | null
  hideIssue?: string
  /** Shown from a line that stands for pull requests listed elsewhere, so it is dimmed. */
  ghost?: boolean
}) {
  const { mode, prByKey, showRepo, queueByKey, onToggle, onOpenDiff } = useTable()
  const holds = useHolds()
  const { locked } = useStackLock()
  const mark = queueByKey.get(pr.key) ?? null
  const ci = shownLevel([pr], holds)
  const motion = useContext(MotionContext)
  return (
    <tr
      className={`${child ? 'child' : ''} ${ci === 'red' ? 'fail' : ''} ${toggle ? 'stack' : ''}${ghost ? ' ghost' : ''}${pr.isDraft ? ' draft' : ''}${mark ? ' held' : ''}${locked ? ' pending' : ''}${rail ? ' forked' : ''}${spineClass(spine, tone)}${unfoldClass(unfold)}${motionClass([pr.key], motion)}`}
      style={unfoldStyle(unfold)}
      data-row={pr.key}
      data-flip={flip}
      onClick={(event) => {
        if (!toggle) return
        if (pressedControl(event.target)) return
        onToggle(toggle)
      }}
    >
      <Grip spine={spine} rail={rail} />
      <CopyNumber repoName={pr.repoName} number={pr.number} />
      <td className="title-block">
        <div className="title-line">
          {pr.isDraft ? <span className="pill draft">Draft</span> : null}
          {pr.fromFork ? (
            <span className="pill" title="The branch is on a fork. Agents and rebasing work only on branches in the repository.">
              Fork
            </span>
          ) : null}
          <PrLink url={pr.url} title={pr.title} reviewKey={pr.key}>
            {pr.title}
          </PrLink>
          <ApprovalNeeded prs={[pr]} />
          <StackMap id={`stack-map:${flip}`} block={block} current={pr.key} />
        </div>
        <Subline menuScope={pr.id} issues={hideIssue ? [] : pr.linearIssues} />
      </td>
      {mode === 'review' ? (
        <td className="author">
          <Authors people={[{ login: pr.author, avatarUrl: pr.authorAvatarUrl ?? null }]} />
        </td>
      ) : null}
      {showRepo ? (
        <td className="repo">
          <RepoIcon repo={pr.repo} label />
        </td>
      ) : null}
      <Size additions={pr.additions} deletions={pr.deletions} files={pr.changedFiles} onOpen={() => onOpenDiff(pr.key)} />
      <Age id={`age:${pr.id}`} readyAt={pr.isDraft ? null : (pr.readyAt ?? pr.createdAt)} createdAt={pr.createdAt} />
      <When iso={pr.updatedAt} />
      <td>
        <CiControl id={`ci:${pr.id}`} prs={[pr]} />
      </td>
      {pr.conflict ? (
        <Conflict id={`conflict:${pr.id}`} prs={[pr]} />
      ) : (
        <UpToDate id={`uptodate:${pr.id}`} targetKey={pr.behind ? pr.key : null} stackKeys={block.stackKeys} parents={block.parents} />
      )}
      <td>
        <ReviewControl id={`review:${pr.id}`} prs={[pr]} />
      </td>
      <td>
        <Feedback mode={mode} targets={[feedbackTarget(pr)]} />
      </td>
      <Agents id={`agents:${pr.id}`} prs={[pr]} />
      {mode === 'mine' ? (
        <td className="merge">
          {motion.leaving.has(pr.key) ? <span className="pill queue merged">Merged</span> : null}
          <MergeControls pr={pr} ordered={mergeLineOf(block, pr.key, prByKey)} mark={mark} />
        </td>
      ) : null}
      <OpenLinks url={pr.url} repo={pr.repo} number={pr.number} />
      <RowMenu
        id={`menu:${pr.id}`}
        primaryKey={pr.key}
        prs={[pr]}
        stackKeys={block.stackKeys}
        parents={block.parents}
        defaultWholeStack={false}
        queued={mark !== null}
      />
    </tr>
  )
}

function SummaryRow({
  block,
  visible,
  flip,
  openId,
  spine,
  tone,
  hideIssue,
}: {
  block: StackBlock
  visible: PullRequest[]
  flip: string
  openId: string
  spine: Spine
  tone: 'a' | 'b' | null
  hideIssue?: string
}) {
  const { mode, prByKey, showRepo, queueByKey, onToggle, onOpenDiff } = useTable()
  const holds = useHolds()
  const summary = block.summary
  const ci = shownLevel(visible, holds)
  const issues = hideIssue ? [] : sharedIssues(visible)
  const top = prByKey.get(summary.topKey) ?? null
  const ordered = mergeLineOf(block, summary.topKey, prByKey)
  const mark = foremost(block.stackKeys, queueByKey)
  const { locked } = useStackLock()
  const viewer = useViewer()
  // Bottom of the stack first, so the strip reads in the order the pull requests merge.
  const segments = visible
    .slice()
    .reverse()
    .map((pr) => ({ pr, state: segmentState(pr, mergeLineOf(block, pr.key, prByKey), mode, viewer) }))
  const forest = segmentForest(segments, block.parents)
  const branches = branchCount(forest)
  const readyCount = segments.filter((segment) => segment.state === 'ready').length
  const allDraft = summary.draftCount === visible.length
  const motion = useContext(MotionContext)
  const stackStart = firstToReview(
    segments.map((segment) => segment.pr),
    viewer,
  )
  // A stack split across sections shows all of itself at the end of the line instead.
  const split = isSplit(block)
  return (
    <tr
      className={`stack ${ci === 'red' ? 'fail' : ''}${allDraft ? ' draft' : ''}${mark ? ' held' : ''}${locked ? ' pending' : ''}${spineClass(spine, tone)}${motionClass(
        visible.map((pr) => pr.key),
        motion,
      )}`}
      data-row={openId}
      data-keys={visible.map((pr) => pr.key).join(' ')}
      data-flip={flip}
      onClick={(event) => {
        if (pressedControl(event.target)) return
        onToggle(openId)
      }}
    >
      <Grip spine={spine} />
      <CopyNumber repoName={summary.repoName} number={summary.number} />
      <td className="title-block">
        <div className="title-line">
          {summary.draftCount > 0 ? (
            <span className="pill draft">{summary.draftCount === visible.length ? 'Draft' : `${summary.draftCount} draft`}</span>
          ) : null}
          {split ? null : (
            <span
              className="segments"
              role="img"
              title={`${readyCount} of ${segments.length} ${mode === 'review' ? 'approved by you' : 'ready to merge'}`}
              aria-label={`${segments.length} pull requests, bottom of the stack first: ${segments.map((segment) => SEGMENT_LABEL[mode][segment.state]).join(', ')}`}
            >
              <SegmentRun nodes={forest} />
            </span>
          )}
          <PrLink url={summary.url} title={summary.title} reviewKey={stackStart?.key}>
            {summary.title}
          </PrLink>
          {branches > 1 ? <span className="pill">{branches} branches</span> : null}
          <ApprovalNeeded prs={visible} />
          <StackMap id={`stack-map:${flip}`} block={block} current={visible.length === 1 ? visible[0]!.key : null} />
        </div>
        <Subline menuScope={block.id} issues={issues} />
      </td>
      {mode === 'review' ? (
        <td className="author">
          <Authors people={summary.authors ?? []} />
        </td>
      ) : null}
      {showRepo ? (
        <td className="repo">
          <RepoIcon repo={summary.repo} label />
        </td>
      ) : null}
      <Size additions={summary.additions} deletions={summary.deletions} files={summary.changedFiles} onOpen={() => stackStart && onOpenDiff(stackStart.key)} />
      <Age id={`age:${block.id}`} readyAt={summary.readyAt} createdAt={summary.createdAt} />
      <When iso={summary.updatedAt} />
      <td>
        <CiControl id={`ci:${block.id}`} prs={visible} />
      </td>
      {summary.conflict ? (
        <Conflict id={`conflict:${block.id}`} prs={visible} />
      ) : (
        <UpToDate id={`uptodate:${block.id}`} targetKey={lowestBehindKey(block.stackKeys, visible)} stackKeys={block.stackKeys} parents={block.parents} />
      )}
      <td>
        <ReviewControl id={`review:${block.id}`} prs={visible} summary={summary} />
      </td>
      <td>
        <Feedback mode={mode} targets={visible.map(feedbackTarget)} />
      </td>
      <Agents id={`agents:${block.id}`} prs={visible} />
      {mode === 'mine' ? (
        <td className="merge">
          {top && !summary.partial ? <MergeControls pr={top} ordered={ordered} mark={mark} progress /> : mark ? <QueueStatus mark={mark} progress /> : null}
        </td>
      ) : null}
      <OpenLinks url={summary.url} repo={summary.repo} number={summary.number} />
      <RowMenu id={`menu:${block.id}`} primaryKey={summary.topKey} prs={visible} stackKeys={block.stackKeys} parents={block.parents} defaultWholeStack />
    </tr>
  )
}

function lane(index: number, span = 0): CSSProperties {
  return { '--lane': index, '--span': span } as CSSProperties
}

/** `rail` is set on a stack with branches. `hollow` is a line that stands for pull requests not shown. `node` false draws no mark. */
function Grip({ spine, rail = null, hollow = false, node = true }: { spine: Spine | null; rail?: Rail | null; hollow?: boolean; node?: boolean }) {
  return (
    <td className="grip">
      {spine === 'only' ? <span className="stack-mark" aria-hidden="true" /> : null}
      {rail ? (
        <span className="rails" aria-hidden="true">
          {rail.through.map((index) => (
            <i key={`through-${index}`} className="rail through" style={lane(index)} />
          ))}
          {rail.up ? <i className="rail up" style={lane(rail.lane)} /> : null}
          {rail.down ? <i className="rail down" style={lane(rail.lane)} /> : null}
          {rail.joins.map((index) => (
            <i key={`join-${index}`} className="rail join" style={lane(rail.lane, index - rail.lane)} />
          ))}
          {node ? <i className={`rail node${hollow ? ' hollow' : ''}`} style={lane(rail.lane)} /> : null}
        </span>
      ) : null}
    </td>
  )
}

function sharedIssues(prs: PullRequest[]): LinearIssue[] {
  const issues = prs.flatMap((pr) => pr.linearIssues)
  const ids = [...new Set(issues.map((issue) => issue.identifier))]
  if (ids.length === 1) return issues.filter((issue) => issue.identifier === ids[0]).slice(0, 1)
  if (ids.length > 1) {
    return [{ identifier: `${ids.length} issues`, title: null, url: null, projectId: null, projectName: null }]
  }
  return []
}

function Subline({ menuScope, issues }: { menuScope: string; issues: LinearIssue[] }) {
  const { linearConfigured, onUpdateIssue } = useTable()
  const { locked } = useStackLock()
  if (issues.length === 0) return null
  return (
    <div className="subline">
      {issues.map((issue) => (
        <span key={issue.identifier} className="issue-ref">
          {linearConfigured && isLinearIdentifier(issue.identifier) ? (
            <IssueControls menuKey={`${menuScope}:${issue.identifier}`} issue={issue} disabled={locked} onUpdate={onUpdateIssue} />
          ) : null}
          {issue.url ? (
            <a href={issue.url} target="_blank" rel="noreferrer">
              {issue.identifier}
              {issue.title ? ` · ${issue.title}` : ''}
            </a>
          ) : (
            <span>
              {issue.identifier}
              {issue.title ? ` · ${issue.title}` : ''}
            </span>
          )}
        </span>
      ))}
    </div>
  )
}
