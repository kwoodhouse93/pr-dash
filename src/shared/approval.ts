import { checkPhase, ciLevel, selectChecks } from './ci.ts'
import type { Check, MergeMark, PullRequest, Reviewer } from './types.ts'

/** True when `login` is a person whose latest review on the pull request is an approval. */
export function approvedByLogin(pr: Pick<PullRequest, 'reviewers'>, login: string | null): boolean {
  if (!login) return false
  return pr.reviewers.some((reviewer) => reviewer.human && reviewer.login === login && reviewer.state === 'APPROVED')
}

export type ReviewDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null

type RawReview = {
  state: string
  submittedAt: string | null
  author: { __typename: string; login: string; avatarUrl?: string | null } | null
  /** The requested teams the reviewer answered for. */
  onBehalfOf?: { nodes: Array<{ databaseId?: number | null } | null> | null } | null
}

function teamsOf(review: RawReview): number[] {
  return (review.onBehalfOf?.nodes ?? []).flatMap((team) => (typeof team?.databaseId === 'number' ? [team.databaseId] : []))
}

export function mergeReview(decision: ReviewDecision, isDraft: boolean): { mark: MergeMark; detail: string } {
  if (isDraft) {
    return {
      mark: 'draft',
      detail: 'Draft. GitHub is not applying review requirements yet.',
    }
  }
  if (decision === 'APPROVED') {
    return {
      mark: 'met',
      detail: 'Review requirements are met, including code owner and team rules when GitHub applies them.',
    }
  }
  if (decision === 'CHANGES_REQUESTED') {
    return { mark: 'unmet', detail: 'Changes have been requested.' }
  }
  if (decision === 'REVIEW_REQUIRED') {
    return {
      mark: 'unmet',
      detail: 'Required reviews are still missing. This includes code owners when that rule applies.',
    }
  }
  return {
    mark: 'none',
    detail:
      'No review requirement applies to this pull request. On a stack, GitHub often only requires review on the pull request that targets the default branch.',
  }
}

export function summarizeReviews(reviews: RawReview[]): {
  anyApproval: boolean
  humanApproval: boolean
  changesRequested: boolean
  reviewers: Reviewer[]
} {
  const latest = new Map<string, RawReview>()
  const ordered = reviews
    .filter((review) => review.author?.login)
    .filter((review) => review.state === 'APPROVED' || review.state === 'CHANGES_REQUESTED')
    .slice()
    .sort((a, b) => Date.parse(a.submittedAt ?? '') - Date.parse(b.submittedAt ?? ''))
  for (const review of ordered) {
    latest.set(review.author!.login, review)
  }
  const reviewers: Reviewer[] = [...latest.values()]
    .map((review) => {
      const teams = teamsOf(review)
      return {
        login: review.author!.login,
        avatarUrl: review.author!.avatarUrl ?? null,
        human: review.author!.__typename === 'User',
        state: review.state as Reviewer['state'],
        submittedAt: review.submittedAt,
        ...(teams.length > 0 ? { teams } : {}),
      }
    })
    .sort((a, b) => Date.parse(b.submittedAt ?? '') - Date.parse(a.submittedAt ?? ''))
  return {
    anyApproval: reviewers.some((reviewer) => reviewer.state === 'APPROVED'),
    humanApproval: reviewers.some((reviewer) => reviewer.human && reviewer.state === 'APPROVED'),
    changesRequested: reviewers.some((reviewer) => reviewer.state === 'CHANGES_REQUESTED'),
    reviewers,
  }
}

/** Splits off the checks a repository marks as approvals. They stand for a review, so CI does not count them. */
export function splitApprovalChecks(checks: Check[], names: readonly string[]): { checks: Check[]; approval: Check[] } {
  if (names.length === 0) return { checks, approval: [] }
  const marked = new Set(names)
  return { checks: checks.filter((check) => !marked.has(check.name)), approval: checks.filter((check) => marked.has(check.name)) }
}

/**
 * Approval checks that failed or never reported, so a person still has to review. Not on a draft, which nobody is asked to review yet.
 * A check still running is left out: it has not said yet.
 */
export function approvalsNeeded(pr: Pick<PullRequest, 'approvalChecks' | 'isDraft'>): Check[] {
  if (pr.isDraft) return []
  return (pr.approvalChecks ?? []).filter((check) => {
    const phase = checkPhase(check)
    return phase === 'fail' || phase === 'missing'
  })
}

/** What a pull request still needs, named after its approval checks: "Needs Engineering review". */
export function approvalNeedLabel(checks: Pick<Check, 'name'>[]): string {
  const names = [...new Set(checks.map((check) => check.name))]
  return names.length === 1 ? `Needs ${names[0]}` : 'Needs an approval check'
}

/** Whether an approval check is satisfied. GitHub counts a skipped run of a required check as passing. */
export function approvalPassed(check: Check): boolean {
  const phase = checkPhase(check)
  return phase === 'success' || phase === 'skip'
}

/** Approval checks that have not passed yet. */
export function approvalsWaiting(checks: Check[] | undefined): Check[] {
  return (checks ?? []).filter((check) => !approvalPassed(check))
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function approvalMerge(pr: PullRequest, approval: Check[]): { mark: MergeMark; detail: string } {
  if (pr.isDraft || approval.length === 0) return { mark: pr.mergeMark, detail: pr.mergeDetail }
  const waiting = approvalsWaiting(approval).map((check) => check.name)
  if (waiting.length > 0) {
    const detail = `Waiting on ${listNames(waiting)}.`
    return { mark: 'unmet', detail: pr.mergeMark === 'unmet' ? `${pr.mergeDetail} ${detail}` : detail }
  }
  if (pr.mergeMark === 'unmet') return { mark: pr.mergeMark, detail: pr.mergeDetail }
  return { mark: 'met', detail: `${listNames(approval.map((check) => check.name))} passed.` }
}

/**
 * Moves the checks a repository marks as approvals out of the pull request's CI and into its review:
 * they leave `checks` and `ci`, and decide the review mark along with GitHub's own decision.
 * `requiredCheckNames` keeps them; `gateCheckNames` leaves them out.
 */
export function withApprovalChecks(pr: PullRequest, names: readonly string[]): PullRequest {
  if (names.length === 0) return pr
  const split = splitApprovalChecks(pr.checks, names)
  const merge = approvalMerge(pr, split.approval)
  return {
    ...pr,
    checks: split.checks,
    ci: ciLevel(split.checks),
    approvalCheckNames: [...names],
    approvalChecks: split.approval,
    mergeMark: merge.mark,
    mergeDetail: merge.detail,
  }
}

/** Undoes `withApprovalChecks`, so the stored pull request does not depend on the setting at the time. */
export function withoutApprovalChecks(pr: PullRequest): PullRequest {
  if (pr.approvalCheckNames === undefined && pr.approvalChecks === undefined) return pr
  const { approvalCheckNames: names, approvalChecks, ...rest } = pr
  const checks = selectChecks([...rest.checks, ...(approvalChecks ?? [])], names ?? [])
  const merge = mergeReview(rest.reviewDecision, rest.isDraft)
  return { ...rest, checks, ci: ciLevel(checks), mergeMark: merge.mark, mergeDetail: merge.detail }
}

/** The required checks that gate a merge as CI: every required check except the approval checks. */
export function gateCheckNames(pr: Pick<PullRequest, 'requiredCheckNames' | 'approvalCheckNames'>): string[] {
  const approvals = new Set(pr.approvalCheckNames ?? [])
  return (pr.requiredCheckNames ?? []).filter((name) => !approvals.has(name))
}
