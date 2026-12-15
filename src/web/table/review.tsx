import { approvedByLogin } from '../../shared/approval.ts'
import { botStateLabel } from '../../shared/bots.ts'
import { checkPassed, checkPhase } from '../../shared/ci.ts'
import type { StackSummary } from '../../shared/stacks.ts'
import type { BotReview, Check, MergeMark, PullRequest, Reviewer } from '../../shared/types.ts'
import { useViewer } from '../feedback.tsx'
import { HoverCard, PopBody, PopHead } from '../menus.tsx'
import { useStackLock } from './context.tsx'
import { Icon } from '../icons.tsx'

function mergeTitle(mark: MergeMark, changes: boolean): string {
  if (changes) return 'Changes requested'
  if (mark === 'met') return 'Enough to merge'
  if (mark === 'unmet') return 'Review still required'
  if (mark === 'draft') return 'Draft, no review requirement'
  return 'No review requirement'
}

function reviewClass(done: boolean, waiting: boolean) {
  if (done) return 'mark met'
  if (waiting) return 'mark on'
  return 'mark'
}

function humanReviewClass(changes: boolean, mine: boolean, human: boolean, waiting: boolean) {
  if (changes) return 'mark changes'
  if (mine) return 'mark mine'
  if (human) return 'mark met'
  if (waiting) return 'mark on'
  return 'mark'
}

function humanReviewTitle(changes: boolean, mine: boolean, human: boolean, waiting: boolean) {
  if (changes) return 'Changes requested'
  if (mine) return 'Approved by you'
  if (human) return 'Approved by a person'
  if (waiting) return 'Awaiting a person'
  return 'No review requested'
}

function botTitle(prs: PullRequest[]): string {
  const reviews = prs.flatMap((pr) => pr.botReviews ?? [])
  const flagged = [...new Set(reviews.filter((review) => review.flagged).map((review) => review.name))]
  if (flagged.length > 0) return `Review bots that did not run: ${flagged.join(', ')}`
  return reviews.length > 0 ? 'Review bots ran' : 'No review bots'
}

function approvedBy(prs: PullRequest[], login: string | null): boolean {
  return prs.every((pr) => approvedByLogin(pr, login))
}

export function ReviewControl({ id, prs, summary }: { id: string; prs: PullRequest[]; summary?: StackSummary }) {
  const viewer = useViewer()
  const any = summary?.anyApproval ?? prs[0]!.anyApproval
  const human = summary?.humanApproval ?? prs[0]!.humanApproval
  const mine = approvedBy(prs, viewer)
  const changes = summary?.changesRequested ?? prs[0]!.changesRequested
  const mark = summary?.mergeMark ?? prs[0]!.mergeMark
  const needed = mark === 'met' || mark === 'unmet'
  const botFlagged = prs.some((pr) => pr.botReviews?.some((review) => review.flagged))
  const { locked } = useStackLock()
  return (
    <HoverCard
      id={id}
      disabled={locked}
      className="marks"
      label={
        <>
          <span className="sr">Review</span>
          <i className={reviewClass(any, needed)} title={any ? 'Approved' : needed ? 'Awaiting approval' : 'No review requested'}>
            <Icon name="approved" />
          </i>
          <i className={humanReviewClass(changes, mine, human, needed)} title={humanReviewTitle(changes, mine, human, needed)}>
            <Icon name="person" />
          </i>
          <i className={reviewClass(mark === 'met', mark === 'unmet')} title={mergeTitle(mark, changes)}>
            <Icon name="mergeable" />
          </i>
          <i className={botFlagged ? 'mark bots flagged' : 'mark bots'} title={botTitle(prs)}>
            <Icon name="botReview" />
          </i>
        </>
      }
    >
      <PopHead title="Reviews" />
      <PopBody>
        <ReviewGrid prs={prs} />
      </PopBody>
    </HoverCard>
  )
}

/** Short tags for the approval checks in a card: initials for a name of several words, the first three letters of one word. A number tells apart two that would match. */
export function checkTags(names: string[]): Map<string, string> {
  const tags = new Map<string, string>()
  const used = new Map<string, number>()
  for (const name of [...new Set(names)]) {
    const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean)
    const base = (
      words.length > 1
        ? words
            .map((word) => word[0])
            .join('')
            .slice(0, 3)
        : (words[0] ?? name).slice(0, 3)
    ).toUpperCase()
    const count = (used.get(base) ?? 0) + 1
    used.set(base, count)
    tags.set(name, count > 1 ? `${base}${count}` : base)
  }
  return tags
}

const BOT_TAGS: Record<string, string> = { coderabbit: 'CR', graphite: 'GR', codex: 'CX', bugbot: 'BB' }

function checkTone(check: Check): string {
  if (checkPassed(check)) return 'ok'
  if (checkPhase(check) === 'fail') return 'bad'
  return 'wait'
}

function checkState(check: Check): string {
  const phase = checkPhase(check)
  if (phase === 'success') return 'passed'
  if (phase === 'skip') return 'skipped'
  if (phase === 'fail') return 'failed'
  return 'waiting'
}

function botTone(review: BotReview): string {
  if (review.flagged) return 'warn'
  return review.state === 'ran' ? 'ok' : 'wait'
}

function ReviewerMark({ reviewer }: { reviewer: Reviewer }) {
  const approved = reviewer.state === 'APPROVED'
  return (
    <span
      className={`review-avatar${reviewer.human ? '' : ' bot'}${approved ? '' : ' changes'}`}
      title={`${reviewer.login}${reviewer.human ? '' : ' (bot)'}: ${approved ? 'approved' : 'changes requested'}`}
    >
      {reviewer.avatarUrl ? <img src={reviewer.avatarUrl} alt="" /> : <span aria-hidden="true">{reviewer.login.slice(0, 1).toUpperCase()}</span>}
      <span className="sr">
        {reviewer.login} {approved ? 'approved' : 'requested changes'}
      </span>
    </span>
  )
}

/** One row for each pull request: its approval checks, who approved it, and what the AI reviewers did. Hover a tag for its name and state. */
function ReviewGrid({ prs }: { prs: PullRequest[] }) {
  const stack = prs.length > 1
  const tags = checkTags(prs.flatMap((pr) => (pr.approvalChecks ?? []).map((check) => check.name)))
  const showChecks = tags.size > 0
  const showBots = prs.some((pr) => pr.botReviews?.length)
  return (
    <table className="review-grid">
      <thead>
        <tr>
          {stack ? <th aria-label="Pull request" /> : null}
          {showChecks ? <th>Checks</th> : null}
          <th>Approvals</th>
          {showBots ? <th>AI review</th> : null}
        </tr>
      </thead>
      <tbody>
        {prs.map((pr) => (
          <tr key={pr.id}>
            {stack ? <td className="review-num">#{pr.number}</td> : null}
            {showChecks ? (
              <td>
                {(pr.approvalChecks ?? []).map((check) => (
                  <span key={check.name} className={`review-tag ${checkTone(check)}`} title={`${check.name}: ${checkState(check)}`}>
                    {tags.get(check.name)}
                  </span>
                ))}
              </td>
            ) : null}
            <td>
              {pr.reviewers.length > 0 ? (
                pr.reviewers.map((reviewer) => <ReviewerMark key={reviewer.login} reviewer={reviewer} />)
              ) : (
                <span className="review-none" title="No approvals yet">
                  –
                </span>
              )}
            </td>
            {showBots ? (
              <td>
                {(pr.botReviews ?? []).map((review) => (
                  <span key={review.bot} className={`review-tag ${botTone(review)}`} title={`${review.name}: ${botStateLabel(review)}`}>
                    {BOT_TAGS[review.bot] ?? review.name.slice(0, 2).toUpperCase()}
                  </span>
                ))}
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
