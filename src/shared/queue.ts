import { isBehindBase, type ShadowedRun } from './map.ts'
import { checkPhase } from './ci.ts'
import { awaitingApproval, mergeStateReady, requiredCheckGate } from './merge.ts'
import type { Check, Mergeable, Reviewer, TeamReview } from './types.ts'
import { approvalsWaiting, type ReviewDecision } from './approval.ts'

export type StepStatus = 'queued' | 'waiting' | 'rebasing' | 'merging' | 'merged' | 'restacked' | 'failed' | 'cancelled'

export type EntryStatus = 'queued' | 'active' | 'failed' | 'cancelled' | 'done'

export type MergeStep = {
  id: string
  position: number
  prKey: string
  number: number
  title: string
  url: string
  headRef: string
  headOid: string
  baseRef: string
  /** The head of the branch below this one, as this branch was built on it. Null once it sits on the trunk. */
  baseOid: string | null
  role: 'merge' | 'restack'
  status: StepStatus
  detail: string | null
}

export type MergeLog = {
  id: number
  at: string
  level: 'info' | 'error'
  message: string
}

/** `unapproved` is one pull request that merges without its required approval. */
export type EntryKind = 'pr' | 'stack' | 'unapproved'

/**
 * How a stack lands.
 * `one-at-a-time` rebases each pull request onto the trunk once the one below it merges, then waits for its CI.
 * `skip-rebase` first lets GitHub merge the next pull request as it stands, after it moves to the trunk with its checks
 * still passing, and rebases only when GitHub reports a conflict or a required check fails.
 * `top-down` merges every pull request above the bottom one into the bottom branch, then squashes that one pull request
 * into the trunk after its CI runs once.
 */
export type StackMethod = 'one-at-a-time' | 'skip-rebase' | 'top-down'

export const STACK_METHODS: readonly StackMethod[] = ['one-at-a-time', 'skip-rebase', 'top-down']

export function stackMethodOf(value: unknown): StackMethod {
  return STACK_METHODS.find((method) => method === value) ?? 'one-at-a-time'
}

/** What each way of landing a stack does, in a sentence for a menu or a setting. */
export const STACK_METHOD_NOTES: Record<StackMethod, string> = {
  'one-at-a-time': 'Rebases each pull request onto the trunk after the one below it merges, then waits for its CI.',
  'skip-rebase': 'Merges each pull request as it stands once the one below it lands, and rebases only when GitHub will not merge it that way.',
  'top-down': 'Merges the pull requests above into the bottom one, which runs CI once and lands as one commit.',
}

export function stackMethodLabel(method: StackMethod): string {
  switch (method) {
    case 'one-at-a-time':
      return 'One at a time'
    case 'skip-rebase':
      return 'Skip rebases'
    case 'top-down':
      return 'Top-down'
  }
}

/**
 * How a single pull request lands, named by the stack method that does the same to each of a stack's pull requests.
 * `one-at-a-time` brings the branch up to date with the trunk whenever it is behind, then waits for its CI.
 * `skip-rebase` merges it as it stands, and updates it only when the trunk requires an up-to-date branch.
 */
export const PULL_METHODS: readonly StackMethod[] = ['one-at-a-time', 'skip-rebase']

/** The single pull request method that matches the default stack method. Top-down has nothing to merge down, so it skips the update. */
export function pullMethodFor(stack: StackMethod): StackMethod {
  return stack === 'one-at-a-time' ? 'one-at-a-time' : 'skip-rebase'
}

export const PULL_METHOD_NOTES: Partial<Record<StackMethod, string>> = {
  'one-at-a-time': 'Brings the branch up to date with the trunk if it is behind, then waits for its CI.',
  'skip-rebase': 'Merges the branch as it stands, and updates it only when the trunk requires an up-to-date branch.',
}

export function pullMethodLabel(method: StackMethod): string {
  return method === 'one-at-a-time' ? 'Update first' : 'As it stands'
}

/** The tag that marks an entry that does not land the usual way. */
export function entryMethodLabel(entry: Pick<MergeEntry, 'kind' | 'method'>): string | null {
  if (entry.method === 'one-at-a-time') return null
  return entry.kind === 'stack' ? stackMethodLabel(entry.method) : pullMethodLabel(entry.method)
}

export type MergeEntry = {
  id: string
  position: number
  kind: EntryKind
  /** How the entry lands. A single pull request uses `one-at-a-time` or `skip-rebase`, as `PULL_METHODS` says. */
  method: StackMethod
  repo: string
  trunk: string
  title: string
  status: EntryStatus
  error: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
  steps: MergeStep[]
  logs: MergeLog[]
}

export type QueueSnapshot = {
  entries: MergeEntry[]
  history: MergeEntry[]
}

export type RowMark = {
  entryId: string
  entryStatus: EntryStatus
  status: StepStatus
  detail: string | null
  done: number
  total: number
}

export type LivePull = {
  number: number
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  mergeable: Mergeable | null
  mergeStateStatus: string | null
  reviewDecision: ReviewDecision
  baseRef: string
  headRef: string
  headOid: string
  /** Commits on the base that the head does not contain. Null when the comparison was not loaded. */
  behindBy: number | null
  unresolvedCount: number
  threadsTruncated: boolean
  committedAt: string | null
  reviewers: Reviewer[]
  changesRequested: boolean
  checks: Check[]
  /** The checks the repository marks as approvals, kept out of `checks`. */
  approvalChecks?: Check[]
  /** Cancelled workflow runs that GitHub counts in place of an earlier run that passed. */
  shadowed?: ShadowedRun[]
}

export type WaitDecision =
  | { action: 'ready' }
  | { action: 'wait'; reason: string; unexplained?: boolean; restarting?: string[] }
  | { action: 'behind'; headOid: string }
  | { action: 'merged' }
  | { action: 'fail'; reason: string }

export type RemotePullState = 'OPEN' | 'CLOSED' | 'MERGED' | 'unknown'

/** GitHub's pull request record says the queued merge did not stick. A stale open-list row does not. */
export function landedMergeVisible(state: RemotePullState): boolean {
  return state === 'OPEN'
}

export type RebaseInstruction = {
  stepId: string
  branch: string
  cutoffOid: string
  expectedOid: string
  finishRestack: boolean
}

export type QueueSummary = {
  /** Merges in the queue, whatever their state. */
  count: number
  /** Merges that failed and wait for a retry. */
  held: number
  state: 'active' | 'failed' | 'queued' | 'empty'
  label: string
}

/** What the queue is doing, in the few words a button has room for. */
export function queueSummary(entries: Pick<MergeEntry, 'status'>[]): QueueSummary {
  const count = entries.length
  const held = entries.filter((entry) => entry.status === 'failed').length
  const state = entries.some((entry) => entry.status === 'active') ? 'active' : held > 0 ? 'failed' : count > 0 ? 'queued' : 'empty'
  const detail = {
    failed: `${held} held`,
    active: held > 0 ? `merging, ${held} held` : 'merging',
    queued: 'waiting',
    empty: 'empty',
  }[state]
  return { count, held, state, label: count > 0 ? `Merge queue: ${count} queued, ${detail}` : `Merge queue: ${detail}` }
}

const DONE: ReadonlySet<StepStatus> = new Set(['merged', 'restacked', 'cancelled'])

export function stepLabel(status: StepStatus): string {
  switch (status) {
    case 'queued':
      return 'Queued'
    case 'waiting':
      return 'Waiting'
    case 'rebasing':
      return 'Rebasing'
    case 'merging':
      return 'Merging'
    case 'merged':
      return 'Merged'
    case 'restacked':
      return 'Rebased'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
  }
}

export function rowMarks(entries: MergeEntry[]): Map<string, RowMark> {
  const marks = new Map<string, RowMark>()
  for (const entry of entries) {
    const done = entry.steps.filter((step) => step.status === 'merged' || step.status === 'restacked').length
    for (const step of entry.steps) {
      marks.set(step.prKey, {
        entryId: entry.id,
        entryStatus: entry.status,
        status: step.status,
        detail: step.detail ?? entry.error,
        done,
        total: entry.steps.length,
      })
    }
  }
  return marks
}

/**
 * The branches that have to move onto the trunk now: each one built directly on a branch that
 * has merged, plus any leftover branch above one of those. A pull request that still has to
 * merge further up is left alone until the one below it has merged, so a merge rewrites one
 * branch and starts CI once, not once for every branch above it.
 * A step's parent is the step whose branch it was based on when it was queued, and the cutoff
 * is that parent's head as the step was built on it, which stays right after the parent is rewritten.
 */
export function rebasesDue(steps: MergeStep[]): RebaseInstruction[] {
  const byHead = new Map(steps.map((step) => [step.headRef, step]))
  const onTrunk = new Set(steps.filter((step) => step.status === 'merged' || step.status === 'restacked').map((step) => step.id))
  const plan: RebaseInstruction[] = []
  for (const step of steps) {
    if (DONE.has(step.status) || step.baseOid == null) continue
    const parent = byHead.get(step.baseRef)
    if (!parent || parent.id === step.id || !onTrunk.has(parent.id)) continue
    plan.push({
      stepId: step.id,
      branch: step.headRef,
      cutoffOid: step.baseOid,
      expectedOid: step.headOid,
      finishRestack: step.role === 'restack',
    })
    if (step.role === 'restack') onTrunk.add(step.id)
  }
  return plan
}

export const CANCEL_GRACE_MS = 60_000

/** A cancelled required check keeps waiting until a replacement appears, then stops if it never does. */
export function cancelGrace(since: number | null, now: number, restarting: boolean): { since: number | null; expired: boolean } {
  if (!restarting) return { since: null, expired: false }
  const started = since ?? now
  return { since: started, expired: now - started >= CANCEL_GRACE_MS }
}

/** How long the queue waits before each new try at a write GitHub turned down for a passing reason. */
export const WRITE_RETRY_DELAYS_MS = [20_000, 40_000, 60_000]

/**
 * Whether a write GitHub turned down may work if tried again shortly. `status` is null when GitHub
 * never answered. Right after a merge or a push GitHub can still be working out what a branch is
 * behind or whether it can merge, and says so as a refusal. Anything else, such as a conflict, a
 * missing pull request or a lack of permission, stays the same however long the queue waits.
 */
export function writeRetryable(status: number | null, message: string): boolean {
  if (status === null || status >= 500 || status === 429 || status === 409) return true
  if (status === 403) return /rate limit|abuse|secondary/i.test(message)
  if (status === 405) return /base branch was modified|not mergeable|try the merge again/i.test(message)
  return false
}

/**
 * `unapproved` lets a pull request through while its required review is the one thing missing, and carries
 * how many approvals the trunk asks for and the team reviews its paths need. GitHub only says such a pull request is blocked, so every other
 * gate here has to hold on its own.
 */
export function interpretWait(
  live: LivePull,
  trunk: string,
  requiredNames: string[],
  unapproved: { requiredApprovals: number; teamReviews?: TeamReview[] } | null = null,
): WaitDecision {
  if (live.state === 'MERGED') return { action: 'merged' }
  if (live.state === 'CLOSED') return { action: 'fail', reason: `#${live.number} is closed.` }
  if (live.baseRef !== trunk) {
    return { action: 'fail', reason: `#${live.number} targets ${live.baseRef}, not ${trunk}.` }
  }
  if (live.isDraft || live.mergeStateStatus === 'DRAFT') {
    return { action: 'fail', reason: `#${live.number} is still a draft.` }
  }
  if (live.mergeable === 'CONFLICTING' || live.mergeStateStatus === 'DIRTY') {
    return { action: 'fail', reason: `#${live.number} has a merge conflict.` }
  }
  if (live.unresolvedCount > 0) return { action: 'fail', reason: `#${live.number} has unresolved threads.` }
  if (live.threadsTruncated) {
    return { action: 'fail', reason: `#${live.number} has more review threads than this check loaded.` }
  }
  // A review that does not count towards the requirement leaves the decision at "review required".
  if (live.reviewDecision === 'CHANGES_REQUESTED' || (unapproved && live.changesRequested)) {
    return { action: 'fail', reason: `#${live.number} has changes requested.` }
  }
  if (live.reviewDecision === 'REVIEW_REQUIRED' && !unapproved) {
    return { action: 'fail', reason: `#${live.number} is missing a required review.` }
  }
  if (isBehindBase(live.mergeStateStatus, live.behindBy)) return { action: 'behind', headOid: live.headOid }

  const gate = requiredCheckGate(live.checks, requiredNames, live.mergeable, live.mergeStateStatus)
  if (gate?.action === 'fail') {
    return { action: 'fail', reason: `#${live.number} required check failed: ${gate.names.join(', ')}.` }
  }
  if (gate?.action === 'wait') {
    return {
      action: 'wait',
      reason: gate.restarting
        ? `Waiting for ${gate.names.join(', ')} to restart on #${live.number}.`
        : `Waiting on ${gate.names.join(', ')} for #${live.number}.`,
      restarting: gate.restarting ? gate.names : undefined,
    }
  }
  // An approval check can fail until someone approves, and one on a pull request just moved to the trunk may not have rerun yet.
  const approvals = approvalsWaiting(live.approvalChecks)
  if (approvals.length > 0 && !unapproved) {
    return { action: 'wait', reason: `Waiting on ${approvals.map((check) => check.name).join(', ')} for #${live.number}.` }
  }
  if (live.mergeable === 'UNKNOWN' || live.mergeStateStatus === 'UNKNOWN' || live.mergeStateStatus == null) {
    return { action: 'wait', reason: `Waiting for GitHub to finish checking #${live.number}.` }
  }
  if (mergeStateReady(live.mergeable, live.mergeStateStatus)) return { action: 'ready' }
  if (
    unapproved &&
    live.mergeable === 'MERGEABLE' &&
    live.mergeStateStatus === 'BLOCKED' &&
    awaitingApproval({ ...live, teamReviews: unapproved.teamReviews }, unapproved.requiredApprovals)
  ) {
    return { action: 'ready' }
  }
  if (live.mergeStateStatus === 'BLOCKED') {
    return {
      action: 'wait',
      reason: `GitHub is still blocking #${live.number} after checks and reviews passed.`,
      unexplained: true,
    }
  }
  return { action: 'wait', reason: `Waiting on GitHub for #${live.number} (${live.mergeStateStatus ?? 'unknown'}).` }
}

/**
 * Why the next pull request in a stack has to be rebased after all, when the queue tried to merge it as it stands
 * once the branch below it merged. Null while merging it as it stands may still work.
 * Until it is rebased, GitHub counts the commits of the branch below it as its own, so it can conflict with their
 * squash, and a check that reads its changed files, such as a review rule for some paths, can fail.
 * `decision` must come from a read that ignores how far behind the trunk it is: only a repository that requires
 * branches to be up to date blocks it for that, and GitHub then reports BEHIND.
 */
export function rebaseInstead(live: LivePull, decision: WaitDecision, requiredNames: string[]): string | null {
  if (live.state !== 'OPEN') return null
  if (live.mergeable === 'CONFLICTING' || live.mergeStateStatus === 'DIRTY') {
    return `#${live.number} conflicts with ${live.baseRef} until it is rebased.`
  }
  if (live.mergeStateStatus === 'BEHIND' || decision.action === 'behind') return `${live.baseRef} requires #${live.number} to be up to date.`
  const gate = requiredCheckGate(live.checks, requiredNames, live.mergeable, live.mergeStateStatus)
  if (gate?.action === 'fail') return `#${live.number} required check failed once it moved to ${live.baseRef}: ${gate.names.join(', ')}.`
  const approvals = (live.approvalChecks ?? []).filter((check) => checkPhase(check) === 'fail')
  if (approvals.length > 0) return `${approvals.map((check) => check.name).join(', ')} failed on #${live.number} once it moved to ${live.baseRef}.`
  if (decision.action === 'wait' && decision.unexplained) return `GitHub is blocking #${live.number} as it stands.`
  return null
}

export type BootAction = { type: 'resume' } | { type: 'hold'; reason: string; merged: boolean }

/** Decide whether a restart may continue the active entry, or must hold it aside. */
export function bootAction(status: StepStatus, github: 'OPEN' | 'MERGED' | 'CLOSED' | 'unknown'): BootAction {
  if (status === 'waiting' || status === 'queued') return { type: 'resume' }
  if (status === 'rebasing') {
    return {
      type: 'hold',
      merged: false,
      reason: 'Restarted during a rebase. Nothing further was pushed. Restack the remaining branches and retry, or remove this entry.',
    }
  }
  if (status === 'merging' && github === 'MERGED') {
    return {
      type: 'hold',
      merged: true,
      reason:
        'Restarted after this pull request merged. The rest of the entry was not rebased. Restack the remaining branches and retry, or remove this entry.',
    }
  }
  if (status === 'merging') {
    return {
      type: 'hold',
      merged: false,
      reason: 'Restarted while a squash merge was in flight. Retry to check whether it landed and carry on, or remove this entry.',
    }
  }
  return {
    type: 'hold',
    merged: false,
    reason: 'Restarted in the middle of this entry. Retry it, or remove it.',
  }
}
