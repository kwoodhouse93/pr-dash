import { readBotSignals, keepCheckSignals } from './bots.ts'
import { checkPhase, ciLevel } from './ci.ts'
import { checksFromRaw, STARTUP_SUFFIX, type RawCheck } from './map.ts'
import type { Check, CheckCursor, ListName, PullRequest } from './types.ts'

// The rules for noticing that a pull request changed on GitHub, by comparing cheap reads with what is saved.
// Every rule compares with the saved copy rather than remembering what was said last, so one that was missed, or
// written over by an older read, is noticed again the next time round.

/** Pull requests on the first page of a repository's list, newest change first. */
export const LIST_PAGE = 10
/** Pull requests read when more changed than the first page holds. */
export const WIDE_PAGE = 100

/** A check that has run longer than this is taken to never finish, as Graphite's mergeability check does not. */
const CHECK_LIVE_MS = 30 * 60_000

export type ListedChange = { number: number; updatedAt: string; open: boolean; author: string | null }

/**
 * How far back a repository's changes have been followed without a gap. `seen` is the newest change there was at the
 * last look, and `since` is where the unbroken run starts: a list read after it has missed nothing.
 */
export type Trail = { seen: string; since: string }

/** The trail after one more look at the list, or null when the page does not reach back to the last one. */
export function followTrail(trail: Trail | null, page: ListedChange[], pageSize: number): Trail | null {
  const newest = page[0]?.updatedAt ?? ''
  // A short page is every pull request there is.
  if (page.length < pageSize) return { seen: newest, since: trail?.since ?? '' }
  const oldest = page[page.length - 1]?.updatedAt ?? ''
  // Several can change in one second, so a page that ends on the last one seen may have pushed others off it.
  if (trail && oldest < trail.seen) return { seen: newest, since: trail.since }
  return null
}

/** The trail when even the wide page does not reach back: it starts again at the oldest change that can be seen. */
export function restartTrail(page: ListedChange[]): Trail {
  return { seen: page[0]?.updatedAt ?? '', since: page[page.length - 1]?.updatedAt ?? '' }
}

/** A list is followed when it was last read inside every repository's trail, and after the last repository was added. */
export function listFollowed(syncedAt: string | null, starts: string[]): boolean {
  if (!syncedAt) return false
  const at = Date.parse(syncedAt)
  return starts.every((start) => start === '' || Date.parse(start) <= at)
}

export function listFor(author: string | null, viewer: string | null): ListName {
  return author != null && author === viewer ? 'mine' : 'review'
}

/** Whether the list GitHub gave says something the saved copy does not. A saved copy is missing for a new pull request. */
export function listedMoved(change: ListedChange, saved: PullRequest | undefined): boolean {
  if (!saved) return change.open
  return !change.open || change.updatedAt > saved.updatedAt
}

/** One pull request's headline state, read for many at once. */
export type PullState = {
  id: string
  open: boolean
  updatedAt: string
  headOid: string
  mergeable: string | null
  mergeStateStatus: string | null
  reviewDecision: string | null
  rollup: string | null
  checks: number
}

function rollupMoved(cursor: CheckCursor | null | undefined, seen: PullState): boolean {
  return cursor != null && (cursor.oid !== seen.headOid || cursor.rollup !== seen.rollup || cursor.count !== seen.checks)
}

/**
 * What differs between a pull request's saved copy and its state on GitHub, or null. `checksWatched` leaves its checks
 * to the closer watch on them. An `UNKNOWN` merge state is GitHub still working it out, not a change.
 */
export function stateMoved(saved: PullRequest, seen: PullState, checksWatched: boolean): string | null {
  if (!seen.open) return 'closed'
  if (seen.updatedAt < saved.updatedAt) return null
  if (seen.updatedAt > saved.updatedAt) return `updated ${seen.updatedAt}`
  if (seen.reviewDecision !== saved.reviewDecision) return `review ${seen.reviewDecision}`
  const known = seen.mergeable !== 'UNKNOWN' && seen.mergeStateStatus !== 'UNKNOWN'
  if (known && (seen.mergeable !== saved.mergeable || seen.mergeStateStatus !== saved.mergeStateStatus))
    return `merge ${seen.mergeable} ${seen.mergeStateStatus}`
  if (!checksWatched && rollupMoved(saved.checkCursor, seen)) return `checks ${seen.headOid} ${seen.rollup} ${seen.checks}`
  return null
}

function everyCheck(pr: PullRequest): Check[] {
  return [...pr.checks, ...(pr.approvalChecks ?? [])]
}

/** A check is running, and started recently enough that it may finish soon. */
export function checksLive(pr: PullRequest, now: number): boolean {
  return everyCheck(pr).some((check) => {
    if (checkPhase(check) !== 'pending') return false
    const started = Date.parse(check.startedAt ?? pr.updatedAt)
    return !Number.isFinite(started) || now - started < CHECK_LIVE_MS
  })
}

/** A check run as GitHub's REST API gives it. */
export type RestCheckRun = {
  name: string
  status: string
  conclusion: string | null
  details_url: string | null
  started_at: string | null
  completed_at: string | null
  output?: { title?: string | null } | null
}
export type RestStatus = { context: string; state: string; target_url: string | null; created_at: string }

export function runIdOf(url: string | null): number | null {
  const match = /\/actions\/runs\/(\d+)/.exec(url ?? '')
  return match ? Number(match[1]) : null
}

/** What starts the workflow runs that GitHub counts among a pull request's checks. */
const COUNTED_EVENTS = new Set(['pull_request', 'pull_request_target', 'pull_request_review', 'push', 'merge_group'])

/**
 * The workflow a run belongs to, or null when GitHub leaves the run out of the pull request's checks. It does that with
 * one started by hand, by a review comment, or by Copilot, though REST lists their jobs with the rest.
 */
export function countedWorkflow(run: { name: string | null; event: string }): string | null {
  return COUNTED_EVENTS.has(run.event) ? run.name || null : null
}

/**
 * The commit's checks in the form the full read gives them. `workflows` is the workflow of each run, or null for one
 * that does not count. The answer is null when a run is in neither, since its workflow decides which runs it replaces.
 */
export function rawChecks(runs: RestCheckRun[], statuses: RestStatus[], workflows: ReadonlyMap<number, string | null>): RawCheck[] | null {
  const raw: RawCheck[] = []
  for (const run of runs) {
    const runId = runIdOf(run.details_url)
    const workflow = runId == null ? null : workflows.get(runId)
    if (runId != null && workflow === null) continue
    if (runId != null && workflow === undefined) return null
    raw.push({
      __typename: 'CheckRun',
      name: run.name,
      title: run.output?.title ?? null,
      status: run.status.toUpperCase(),
      conclusion: run.conclusion?.toUpperCase() ?? null,
      detailsUrl: run.details_url,
      startedAt: run.started_at,
      completedAt: run.completed_at,
      checkSuite: runId == null ? null : { workflowRun: { databaseId: runId, workflow: { name: workflow } } },
    })
  }
  for (const status of statuses) {
    raw.push({
      __typename: 'StatusContext',
      context: status.context,
      state: status.state.toUpperCase(),
      targetUrl: status.target_url,
      createdAt: status.created_at,
    })
  }
  return raw
}

function told(checks: Check[]): string {
  return checks
    .map((check) => JSON.stringify([check.name, check.status, check.conclusion, check.workflowRunId, check.startedAt, check.completedAt, check.required]))
    .sort()
    .join('\n')
}

/**
 * The pull request with the checks GitHub has now, or null when they are the ones it already has.
 * `turned` is true when its CI came out differently or the last check finished. Either can move the merge state,
 * which the checks do not say, so it is worth a full read.
 */
export function withChecks(pr: PullRequest, raw: RawCheck[], now: number): { pull: PullRequest; turned: boolean } | null {
  const before = everyCheck(pr)
  // A workflow that failed to start has no check run, so only the full read knows about it.
  const startup = before.filter((check) => check.name.endsWith(STARTUP_SUFFIX))
  const required = [...new Set([...pr.requiredCheckNames, ...before.filter((check) => check.required).map((check) => check.name)])]
  const checks = [
    ...checksFromRaw(
      raw,
      required.filter((name) => !startup.some((check) => check.name === name)),
      { mergeStateStatus: pr.mergeStateStatus },
    ),
    ...startup,
  ]
  if (told(checks) === told(before)) return null
  const headOid = pr.headOid ?? null
  const signals = readBotSignals({ headOid, checks: raw, reviews: [], comments: [] })
  const pull: PullRequest = {
    ...pr,
    checks,
    approvalChecks: undefined,
    ci: ciLevel(checks),
    ...(pr.botSignals ? { botSignals: keepCheckSignals(pr.botSignals, { botSignals: signals, headOid }, headOid) } : {}),
  }
  return { pull, turned: ciLevel(before) !== pull.ci || (checksLive(pr, now) && !checksLive(pull, now)) }
}
