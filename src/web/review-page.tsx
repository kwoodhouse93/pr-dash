import { type ReactNode, useEffect, useMemo } from 'react'
import type { FeedbackCounts } from '../shared/feedback.ts'
import type { PullRequest } from '../shared/types.ts'
import { useReviewPage } from './diff/open.ts'
import { DiffView } from './diff/view.tsx'
import { FeedbackProvider } from './feedback.tsx'
import { OpenReviewContext } from './pr-links.tsx'

/**
 * The review page, over whichever page is showing. Pull requests on either list open at once; any other is read
 * from GitHub first.
 */
export function ReviewPageProvider({
  prs,
  viewer,
  onFeedback,
  onRefreshPr,
  children,
}: {
  /** Both lists, so a pull request opens whichever page is showing. */
  prs: PullRequest[]
  viewer: string | null
  onFeedback: (key: string, counts: FeedbackCounts) => void
  onRefreshPr: (key: string) => Promise<void>
  children: ReactNode
}) {
  const prByKey = useMemo(() => new Map(prs.map((pr) => [pr.key, pr])), [prs])
  const review = useReviewPage(prByKey)
  useEffect(() => {
    document.documentElement.classList.toggle('opening-review', review.opening)
  }, [review.opening])
  const pr = review.pr
  return (
    <OpenReviewContext.Provider value={review.open}>
      {children}
      {pr ? (
        <FeedbackProvider viewer={viewer} onCounts={onFeedback}>
          <DiffView
            key={pr.key}
            pr={pr}
            outcome={review.outcome}
            stack={review.stack}
            below={review.below}
            switched={review.switched}
            loadDiff={review.loadDiff}
            onOpen={review.step}
            onClose={review.close}
            onReviewed={async () => {
              if (prByKey.has(pr.key)) await onRefreshPr(pr.key)
              else review.reload()
            }}
          />
        </FeedbackProvider>
      ) : null}
    </OpenReviewContext.Provider>
  )
}
