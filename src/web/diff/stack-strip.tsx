import type { PullRequest } from '../../shared/types.ts'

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
export function StackStrip({ line, current, viewer, onOpen }: { line: PullRequest[]; current: string; viewer: string | null; onOpen: (key: string) => void }) {
  const bottom = line[0]
  // The branch under the lowest pull request on the lists is itself a pull request nobody here is shown.
  const gap = bottom && bottom.baseRef !== bottom.defaultBranch ? bottom.baseRef : null
  return (
    <nav className="dv-stack" aria-label="Stack">
      <ol>
        {gap ? (
          <li className="dv-stack-gap" title={`Based on ${gap}, which is not a pull request on your lists`}>
            <span>{gap}</span>
          </li>
        ) : null}
        {line.map((pr) => {
          const state = reviewMark(pr, viewer)
          const mark = MARK[state]
          const here = pr.key === current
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
