import type { StackNeighbour } from '../../shared/diff.ts'
import type { PullRequest } from '../../shared/types.ts'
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
              <span className="dv-stack-mark unreviewed" aria-label="Not on your lists">
                ↗
              </span>
              <span className="dv-stack-number">#{pr.number}</span>
              <span className="dv-stack-title">{shortTitle(pr.title)}</span>
              {pr.isDraft ? <span className="dv-stack-draft">Draft</span> : null}
            </a>
          </li>
        ))}
        {line.map((pr) => {
          const state = reviewMark(pr, viewer)
          const mark = MARK[state]
          const here = pr.key === current
          const unsent = pending(pr.key)
          return (
            <li key={pr.key}>
              <button
                type="button"
                className={`dv-stack-pr${here ? ' current' : ''}`}
                aria-current={here ? 'page' : undefined}
                title={`#${pr.number} ${pr.title} · ${mark.label}`}
                onClick={() => {
                  if (!here) onOpen(pr.key)
                }}
              >
                <span className={`dv-stack-mark ${state}`} aria-label={mark.label}>
                  {mark.glyph}
                </span>
                <span className="dv-stack-number">#{pr.number}</span>
                <span className="dv-stack-title">{shortTitle(pr.title)}</span>
                {pr.isDraft ? <span className="dv-stack-draft">Draft</span> : null}
                {unsent > 0 ? (
                  <span className="dv-stack-pending" title={`${unsent} comment${unsent === 1 ? '' : 's'} not sent yet`}>
                    {unsent}
                  </span>
                ) : null}
              </button>
            </li>
          )
        })}
      </ol>
      <span className="faint dv-hint">
        <kbd>[</kbd>
        <kbd>]</kbd>
      </span>
    </nav>
  )
}
