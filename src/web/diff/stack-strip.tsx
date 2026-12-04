import { failingChecks } from '../../shared/agents.ts'
import { ciLabel } from '../../shared/ci.ts'
import type { StackNeighbour } from '../../shared/diff.ts'
import { SEGMENT_LABEL, type SegmentState, segmentState } from '../../shared/segments.ts'
import type { ListName, PullRequest } from '../../shared/types.ts'
import { formatCount } from '../format.ts'
import { Icon } from '../icons.tsx'
import { PopBody, PopHead, useHoverCard } from '../menus.tsx'
import { prHref, usePrLinkHost } from '../pr-links.tsx'

export type ReviewMark = 'own' | 'reviewed' | 'changed' | 'unreviewed'

/** Where the viewer stands with a pull request: theirs, reviewed at its last commit, pushed to since, or not reviewed. */
export function reviewMark(pr: PullRequest, viewer: string | null): ReviewMark {
  if (viewer !== null && pr.author === viewer) return 'own'
  if (!pr.viewerReviewedAt) return 'unreviewed'
  return pr.committedAt && pr.committedAt > pr.viewerReviewedAt ? 'changed' : 'reviewed'
}

const MARK: Record<ReviewMark, { glyph: string; label: string }> = {
  own: { glyph: '', label: 'Yours' },
  reviewed: { glyph: '✓', label: 'Reviewed' },
  changed: { glyph: '↻', label: 'Pushed to since your review' },
  unreviewed: { glyph: '○', label: 'Not reviewed' },
}

/** Where reviewing a stack starts: the lowest pull request still waiting on you, or the bottom when none is. */
export function firstToReview(bottomFirst: PullRequest[], viewer: string | null): PullRequest | undefined {
  return (
    bottomFirst.find((pr) => {
      const mark = reviewMark(pr, viewer)
      return mark === 'unreviewed' || mark === 'changed'
    }) ?? bottomFirst[0]
  )
}

type ReviewState = { kind: 'draft' | 'changes' | 'approved' | 'waiting'; text: string }

/** Where a pull request's reviews stand, in a few words. */
export function reviewState(pr: PullRequest): ReviewState {
  if (pr.isDraft) return { kind: 'draft', text: 'Draft' }
  if (pr.changesRequested) return { kind: 'changes', text: 'Changes requested' }
  const approved = pr.reviewers.filter((reviewer) => reviewer.state === 'APPROVED').length
  if (pr.mergeMark === 'met' || (pr.requiredApprovals === 0 && approved > 0)) return { kind: 'approved', text: 'Approved' }
  if (pr.requiredApprovals > 1) return { kind: 'waiting', text: `${approved}/${pr.requiredApprovals} approved` }
  return { kind: 'waiting', text: pr.requiredApprovals === 0 ? 'No reviews' : 'Needs approval' }
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A title without its conventional-commit type, which every pull request in a stack tends to share. */
export function shortTitle(title: string): string {
  return title.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '') || title
}

/** The stack the open pull request is in, closest to the trunk first, to move along with [ and ]. */
export function StackStrip({
  line,
  below,
  current,
  viewer,
  pending,
  onOpen,
}: {
  line: PullRequest[]
  /** Pull requests under the stack that are not on the lists, closest to the trunk first. They open on GitHub. */
  below: StackNeighbour[]
  current: string
  viewer: string | null
  /** Comments written on a pull request and not yet sent. */
  pending: (key: string) => number
  onOpen: (key: string) => void
}) {
  const host = usePrLinkHost()
  const topToBottom = [...line].reverse()
  const bottom = below[0] ?? line[0]
  const trunk = line[0]?.defaultBranch
  // What the lowest pull request found sits on, when that is not the trunk and no open pull request was found for it.
  const gap = bottom && trunk && bottom.baseRef !== trunk ? bottom.baseRef : null
  return (
    <nav className="dv-stack" aria-label="Stack">
      <ol>
        {gap ? (
          <li className="dv-stack-gap" title={`Based on ${gap}, which has no open pull request`}>
            <span>{gap}</span>
          </li>
        ) : null}
        {below.map((pr) => (
          <li key={pr.key}>
            <a
              className="dv-stack-pr outside"
              href={prHref(pr.url, host)}
              target="_blank"
              rel="noreferrer"
              title={`#${pr.number} ${pr.title} by ${pr.author}. Not on your lists, so it opens on GitHub.`}
            >
              <span className="dv-stack-line">
                <span className="dv-stack-mark unreviewed" aria-label="Not on your lists">
                  ↗
                </span>
                <span className="dv-stack-number">#{pr.number}</span>
                <span className="dv-stack-title">{shortTitle(pr.title)}</span>
              </span>
              <span className="dv-stack-facts">
                <span className="dv-fact">{pr.isDraft ? 'Draft · ' : ''}Not on your lists</span>
              </span>
            </a>
          </li>
        ))}
        {line.map((pr) => (
          <StackTab key={pr.key} pr={pr} topToBottom={topToBottom} here={pr.key === current} viewer={viewer} unsent={pending(pr.key)} onOpen={onOpen} />
        ))}
      </ol>
      <span className="faint dv-hint">
        <kbd>[</kbd>
        <kbd>]</kbd>
      </span>
    </nav>
  )
}

export const CI_ICON: Record<PullRequest['ci'], 'tick' | 'cross' | null> = { green: 'tick', red: 'cross', yellow: 'cross', pending: null, none: null }

/**
 * One pull request in the stack: your mark, its number and title, then what a reviewer weighs before reading it:
 * CI, reviews, open threads and size. The line along its top is the state the list's stack segments show.
 */
function StackTab({
  pr,
  topToBottom,
  here,
  viewer,
  unsent,
  onOpen,
}: {
  pr: PullRequest
  topToBottom: PullRequest[]
  here: boolean
  viewer: string | null
  unsent: number
  onOpen: (key: string) => void
}) {
  const { hover, card } = useHoverCard(`stack-tab:${pr.key}`)
  const mine = reviewMark(pr, viewer)
  const mode: ListName = mine === 'own' ? 'mine' : 'review'
  const state = segmentState(pr, topToBottom, mode, viewer)
  const review = reviewState(pr)
  const ciIcon = CI_ICON[pr.ci]
  return (
    <li>
      <button
        type="button"
        className={`dv-stack-pr seg-${state}${here ? ' current' : ''}`}
        aria-current={here ? 'page' : undefined}
        aria-label={`#${pr.number} ${pr.title}`}
        onClick={() => {
          if (!here) onOpen(pr.key)
        }}
        {...hover}
      >
        <span className="dv-stack-line">
          <span className={`dv-stack-mark ${mine}`} aria-label={MARK[mine].label}>
            {MARK[mine].glyph}
          </span>
          <span className="dv-stack-number">#{pr.number}</span>
          <span className="dv-stack-title">{shortTitle(pr.title)}</span>
          {unsent > 0 ? (
            <span className="dv-stack-pending" title={`${unsent} comment${unsent === 1 ? '' : 's'} not sent yet`}>
              {unsent}
            </span>
          ) : null}
        </span>
        <span className="dv-stack-facts">
          <span className={`dv-fact ci-${pr.ci}`}>
            {ciIcon ? <Icon name={ciIcon} /> : <span className="dv-fact-dot" />}
            {pr.ci === 'none' ? 'No CI' : 'CI'}
          </span>
          {pr.conflict ? <span className="dv-fact conflict">Conflict</span> : null}
          <span className={`dv-fact review-${review.kind}`}>{review.text}</span>
          {pr.unresolvedCount > 0 ? (
            <span className="dv-fact threads" title={`${pr.unresolvedCount} unresolved`}>
              <Icon name="unresolved" />
              {pr.unresolvedCount}
            </span>
          ) : null}
          <span className="dv-fact size">
            <span className="add">+{formatCount(pr.additions)}</span>
            <span className="del">−{formatCount(pr.deletions)}</span>
          </span>
        </span>
      </button>
      {card(<StackCard pr={pr} mine={mine} state={state} mode={mode} />)}
    </li>
  )
}

function StackCard({ pr, mine, state, mode }: { pr: PullRequest; mine: ReviewMark; state: SegmentState; mode: ListName }) {
  const failing = failingChecks(pr)
  const review = reviewState(pr)
  return (
    <>
      <PopHead
        title={`#${pr.number} ${pr.title}`}
        sub={`${pr.author} · ${pr.repoName} · ${formatCount(pr.changedFiles)} file${pr.changedFiles === 1 ? '' : 's'}`}
      />
      <PopBody className="dv-stack-card">
        <dl>
          <dt>State</dt>
          <dd className={`seg-text ${state}`}>{capitalised(SEGMENT_LABEL[mode][state])}</dd>
          {mine !== 'own' ? (
            <>
              <dt>You</dt>
              <dd>{MARK[mine].label}</dd>
            </>
          ) : null}
          <dt>CI</dt>
          <dd>
            {ciLabel(pr.ci)}
            {failing.length > 0 ? <span className="faint"> · {failing.map((check) => check.name).join(', ')}</span> : null}
          </dd>
          <dt>Reviews</dt>
          <dd>
            {review.text}
            {pr.reviewers.length > 0 ? (
              <span className="faint">
                {' '}
                · {pr.reviewers.map((reviewer) => `${reviewer.login} ${reviewer.state === 'APPROVED' ? 'approved' : 'requested changes'}`).join(', ')}
              </span>
            ) : null}
          </dd>
          {pr.unresolvedCount > 0 ? (
            <>
              <dt>Threads</dt>
              <dd>
                {pr.unresolvedCount} unresolved
                {pr.awaitingYouCount > 0 ? <span className="faint"> · {pr.awaitingYouCount} waiting on you</span> : null}
              </dd>
            </>
          ) : null}
          {pr.conflict || pr.behind ? (
            <>
              <dt>Branch</dt>
              <dd>{pr.conflict ? 'Conflicts with its base' : 'Behind its base'}</dd>
            </>
          ) : null}
        </dl>
      </PopBody>
    </>
  )
}
