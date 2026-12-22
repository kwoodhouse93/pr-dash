import { type ReactNode, useEffect, useMemo } from 'react'
import type { FeedbackCounts } from '../shared/feedback.ts'
import type { AgentRouting, PullRequest } from '../shared/types.ts'
import { AgentProvider, type StartAgent } from './agent-launch.tsx'
import { useReviewPage } from './diff/open.ts'
import { unsentOn } from './diff/store.ts'
import { DiffView } from './diff/view.tsx'
import { FeedbackProvider } from './feedback.tsx'
import { OpenReviewContext } from './pr-links.tsx'
import { toastUnsent } from './toasts.tsx'

/**
 * The review page, over whichever page is showing. Pull requests on either list open at once; any other is read
 * from GitHub first.
 */
export function ReviewPageProvider({
  prs,
  viewer,
  onFeedback,
  onRefreshPr,
  agentRouting,
  t3Origin,
  onStartAgent,
  children,
}: {
  /** Both lists, so a pull request opens whichever page is showing. */
  prs: PullRequest[]
  viewer: string | null
  onFeedback: (key: string, counts: FeedbackCounts) => void
  onRefreshPr: (key: string) => Promise<void>
  /** For the agent buttons on review threads. */
  agentRouting: AgentRouting | undefined
  t3Origin: string | null
  onStartAgent: StartAgent
  children: ReactNode
}) {
  const prByKey = useMemo(() => new Map(prs.map((pr) => [pr.key, pr])), [prs])
  const review = useReviewPage(prByKey)
  useEffect(() => {
    document.documentElement.classList.toggle('opening-review', review.opening)
  }, [review.opening])
  const pr = review.pr
  const { stack, close } = review
  const opener = useMemo(
    () => ({
      open: review.open,
      shown: pr?.key ?? null,
      close: () => {
        if (pr) toastUnsent(unsentOn(stack.length > 0 ? stack : [pr]))
        close()
      },
    }),
    [review.open, pr, stack, close],
  )
  return (
    <OpenReviewContext.Provider value={opener}>
      {children}
      {pr ? (
        <FeedbackProvider viewer={viewer} onCounts={onFeedback}>
          <AgentProvider start={onStartAgent} routing={agentRouting} t3Origin={t3Origin}>
            <DiffView
              key={pr.key}
              pr={pr}
              outcome={review.outcome}
              focus={review.focus}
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
          </AgentProvider>
        </FeedbackProvider>
      ) : null}
    </OpenReviewContext.Provider>
  )
}
