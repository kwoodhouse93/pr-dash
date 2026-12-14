import { splitApprovalChecks, summarizeReviews } from '../shared/approval.ts'
import { checksFromRaw, type RawCheck, type RawCheckSuite, shadowedRuns } from '../shared/map.ts'
import type { LivePull, RemotePullState } from '../shared/queue.ts'
import type { Check } from '../shared/types.ts'
import { graphql, messageFrom, rest } from './github-client.ts'
import { ACTION_SUITES, fetchBehind, readCommitChecks } from './github.ts'

/** A write GitHub refused, with the status it answered so the merge queue can tell a passing state from a final one. */
export class GitHubWriteError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/**
 * Squash merges the pull request if its head is still `headSha`, the commit whose checks and reviews
 * were just read. `moved` means the branch has a different head, and nothing was merged.
 */
export async function squashMergePullRequest(token: string, repo: string, number: number, headSha: string): Promise<'merged' | 'moved'> {
  const response = await rest(token, `/repos/${repo}/pulls/${number}/merge`, 'PUT', { merge_method: 'squash', sha: headSha })
  const text = await response.text()
  if (response.status === 409 && /head branch was modified/i.test(text)) return 'moved'
  if (!response.ok || /"merged"\s*:\s*false/.test(text)) throw new GitHubWriteError(messageFrom(text, response.status), response.status)
  return 'merged'
}

export async function rerunWorkflows(
  token: string,
  runs: { repo: string; runId: number }[],
  mode: 'failed' | 'all',
): Promise<{ reran: number; errors: string[]; runs: { repo: string; runId: number }[] }> {
  const seen = new Set<string>()
  let reran = 0
  const errors: string[] = []
  const restarted: { repo: string; runId: number }[] = []
  for (const run of runs) {
    const key = `${run.repo}#${run.runId}`
    if (seen.has(key)) continue
    seen.add(key)
    const suffix = mode === 'failed' ? 'rerun-failed-jobs' : 'rerun'
    const response = await rest(token, `/repos/${run.repo}/actions/runs/${run.runId}/${suffix}`, 'POST')
    if (response.ok) {
      reran += 1
      restarted.push(run)
      continue
    }
    const text = await response.text()
    errors.push(`${run.repo} run ${run.runId}: ${text.slice(0, 180) || response.status}`)
  }
  return { reran, errors, runs: restarted }
}

const PULL_STATE_QUERY = `
  query PullState($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) { state }
    }
  }
`

export async function fetchPullState(token: string, repo: string, number: number): Promise<RemotePullState> {
  const [owner, name] = repo.split('/')
  if (!owner || !name) return 'unknown'
  const data = await graphql<{ repository: { pullRequest: { state: 'OPEN' | 'CLOSED' | 'MERGED' } | null } | null }>(token, PULL_STATE_QUERY, {
    owner,
    name,
    number,
  })
  const state = data.repository?.pullRequest?.state
  if (state === 'OPEN' || state === 'CLOSED' || state === 'MERGED') return state
  return 'unknown'
}

export type PullOutcome = { state: 'OPEN' | 'CLOSED' | 'MERGED'; at: string | null }

/** What became of each pull request, in one request for every 40. One GitHub cannot find is left out. */
export async function fetchPullOutcomes(token: string, refs: { key: string; repo: string; number: number }[]): Promise<Map<string, PullOutcome>> {
  const found = new Map<string, PullOutcome>()
  const valid = refs.filter((ref) => /^[\w.-]+\/[\w.-]+$/.test(ref.repo) && Number.isInteger(ref.number))
  for (let start = 0; start < valid.length; start += 40) {
    const chunk = valid.slice(start, start + 40)
    const fields = chunk.map((ref, index) => {
      const [owner, name] = ref.repo.split('/')
      return `p${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${ref.number}) { state mergedAt closedAt } }`
    })
    type Row = { pullRequest: { state: PullOutcome['state']; mergedAt: string | null; closedAt: string | null } | null } | null
    const data = await graphql<Record<string, Row>>(token, `query PullOutcomes { ${fields.join(' ')} }`, undefined, true)
    for (const [index, ref] of chunk.entries()) {
      const pull = data[`p${index}`]?.pullRequest
      if (pull) found.set(ref.key, { state: pull.state, at: pull.state === 'MERGED' ? pull.mergedAt : pull.closedAt })
    }
  }
  return found
}

const LIVE_QUERY = `
  query Live($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        id number state isDraft mergeable mergeStateStatus reviewDecision
        baseRefName headRefName headRefOid
        commits(last: 1) {
          nodes {
            commit {
              oid
              committedDate
              statusCheckRollup {
                contexts(first: 80) {
                  nodes {
                    __typename
                    ... on CheckRun {
                      name conclusion status detailsUrl startedAt completedAt
                      checkSuite { workflowRun { databaseId workflow { name } } }
                    }
                    ... on StatusContext { context state targetUrl createdAt }
                  }
                }
              }
              ${ACTION_SUITES}
            }
          }
        }
        reviews(last: 40) { nodes { state submittedAt author { __typename login } onBehalfOf(first: 10) { nodes { databaseId } } } }
        reviewThreads(first: 60) {
          pageInfo { hasNextPage }
          nodes { isResolved }
        }
      }
    }
  }
`

type LiveData = {
  repository: {
    pullRequest: {
      id: string
      number: number
      state: 'OPEN' | 'CLOSED' | 'MERGED'
      isDraft: boolean
      mergeable: string | null
      mergeStateStatus: string | null
      reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
      baseRefName: string
      headRefName: string
      headRefOid: string
      commits: {
        nodes: Array<{
          commit: {
            oid: string
            committedDate: string | null
            statusCheckRollup: { contexts: { nodes: Array<RawCheck | null> } } | null
            checkSuites?: { nodes: Array<RawCheckSuite | null> | null } | null
          } | null
        } | null>
      }
      reviews: {
        nodes: Array<{
          state: string
          submittedAt: string | null
          author: { __typename: string; login: string } | null
          onBehalfOf?: { nodes: Array<{ databaseId?: number | null } | null> | null } | null
        } | null> | null
      }
      reviewThreads: {
        pageInfo: { hasNextPage: boolean }
        nodes: Array<{ isResolved: boolean } | null> | null
      }
    } | null
  } | null
}

/** `approvalNames` are the repository's approval checks. They come back in `approvalChecks`, not `checks`. */
export async function fetchLivePull(token: string, repo: string, number: number, requiredNames: string[], approvalNames: string[] = []): Promise<LivePull> {
  const [owner, name] = repo.split('/')
  if (!owner || !name) throw new Error(`Unknown repository ${repo}.`)
  const data = await graphql<LiveData>(token, LIVE_QUERY, { owner, name, number })
  const pull = data.repository?.pullRequest
  if (!pull) throw new Error(`Pull request ${repo}#${number} was not found.`)
  const commit = pull.commits.nodes?.[0]?.commit
  const loaded = readCommitChecks(commit)
  const threads = (pull.reviewThreads.nodes ?? []).filter((thread): thread is { isResolved: boolean } => thread != null)
  const reviews = summarizeReviews((pull.reviews.nodes ?? []).filter((review): review is NonNullable<typeof review> => review != null))
  const behind = await fetchBehind(token, [{ id: pull.id, number: pull.number }])
  return {
    number: pull.number,
    state: pull.state,
    isDraft: pull.isDraft,
    mergeable: pull.mergeable === 'MERGEABLE' || pull.mergeable === 'CONFLICTING' || pull.mergeable === 'UNKNOWN' ? pull.mergeable : null,
    mergeStateStatus: pull.mergeStateStatus,
    reviewDecision: pull.reviewDecision,
    baseRef: pull.baseRefName,
    headRef: pull.headRefName,
    headOid: (commit?.oid ?? pull.headRefOid).toLowerCase(),
    behindBy: behind.get(pull.id) ?? null,
    unresolvedCount: threads.filter((thread) => !thread.isResolved).length,
    threadsTruncated: pull.reviewThreads.pageInfo.hasNextPage,
    committedAt: loaded.committedAt,
    reviewers: reviews.reviewers,
    changesRequested: reviews.changesRequested,
    ...liveChecks(
      checksFromRaw(loaded.checks, [...requiredNames, ...approvalNames], { suites: loaded.suites, mergeStateStatus: pull.mergeStateStatus, approvalNames }),
      approvalNames,
    ),
    shadowed: shadowedRuns(loaded.checks, requiredNames),
  }
}

function liveChecks(checks: Check[], approvalNames: string[]): Pick<LivePull, 'checks' | 'approvalChecks'> {
  const split = splitApprovalChecks(checks, approvalNames)
  return approvalNames.length > 0 ? { checks: split.checks, approvalChecks: split.approval } : { checks }
}

export async function updatePullBase(token: string, repo: string, number: number, base: string): Promise<void> {
  const response = await rest(token, `/repos/${repo}/pulls/${number}`, 'PATCH', { base })
  if (response.ok) return
  const text = await response.text()
  throw new GitHubWriteError(messageFrom(text, response.status), response.status)
}

/** Whether `head` has `ancestor` in its history. */
export async function commitContains(token: string, repo: string, ancestor: string, head: string): Promise<boolean> {
  const response = await rest(token, `/repos/${repo}/compare/${ancestor}...${head}?per_page=1`)
  const text = await response.text()
  if (!response.ok) throw new Error(messageFrom(text, response.status))
  const status = (JSON.parse(text) as { status?: string }).status
  return status === 'ahead' || status === 'identical'
}

const MARK_READY = `
  mutation MarkReady($id: ID!) {
    markPullRequestReadyForReview(input: { pullRequestId: $id }) {
      pullRequest { isDraft }
    }
  }
`

/**
 * REST `PATCH` with `draft: false` returns success and leaves the pull request a draft.
 * GitHub only clears draft status through this mutation.
 */
export async function markPullReadyForReview(token: string, pullRequestId: string): Promise<void> {
  const data = await graphql<{
    markPullRequestReadyForReview: { pullRequest: { isDraft: boolean } | null } | null
  }>(token, MARK_READY, { id: pullRequestId })
  if (data.markPullRequestReadyForReview?.pullRequest?.isDraft !== false) {
    throw new Error('GitHub left that pull request as a draft.')
  }
}

/**
 * Merges the base into the pull request's branch. `moved` means the branch head is no longer
 * `expectedHeadSha`, as when GitHub reported a head that a push had just replaced. `current` means
 * the branch already has every commit on the base, though GitHub had just reported it behind.
 */
export async function updatePullBranch(token: string, repo: string, number: number, expectedHeadSha: string): Promise<'updated' | 'moved' | 'current'> {
  const response = await rest(token, `/repos/${repo}/pulls/${number}/update-branch`, 'PUT', {
    expected_head_sha: expectedHeadSha,
  })
  if (response.ok || response.status === 202) return 'updated'
  const text = await response.text()
  if (response.status === 422 && /expected head sha/i.test(text)) return 'moved'
  if (response.status === 422 && /no new commits/i.test(text)) return 'current'
  throw new GitHubWriteError(messageFrom(text, response.status), response.status)
}

const CARRIED_QUERY = `
  query Carried($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        baseRefName
        commits(first: 100) {
          totalCount
          nodes {
            commit {
              oid
              associatedPullRequests(first: 10) {
                nodes { number state baseRefName }
              }
            }
          }
        }
      }
    }
  }
`

export type PullCommit = { oid: string; pulls: { number: number; state: string; baseRef: string }[] }

/**
 * The last commit a pull request still carries from one that has since merged into the same base, or
 * null when it carries none. A branch stacked on a squash-merged pull request keeps that one's commits,
 * and they are the ones to leave behind in a rebase. Null too when its own commits sit among them,
 * since no single cutoff then separates the two.
 */
export function carriedCutoff(commits: PullCommit[], number: number, base: string): string | null {
  const carried = commits.map((commit) => commit.pulls.some((pull) => pull.number !== number && pull.state === 'MERGED' && pull.baseRef === base))
  const last = carried.lastIndexOf(true)
  if (last === -1 || carried.slice(0, last).includes(false)) return null
  return commits[last]!.oid.toLowerCase()
}

export async function fetchCarriedCutoff(token: string, repo: string, number: number): Promise<string | null> {
  const [owner, name] = repo.split('/')
  if (!owner || !name) return null
  const data = await graphql<{
    repository: {
      pullRequest: {
        baseRefName: string
        commits: {
          totalCount: number
          nodes: Array<{
            commit: { oid: string; associatedPullRequests: { nodes: Array<{ number: number; state: string; baseRefName: string } | null> | null } | null }
          } | null> | null
        }
      } | null
    } | null
  }>(token, CARRIED_QUERY, { owner, name, number })
  const pull = data.repository?.pullRequest
  // Commits come oldest first, so the first hundred hold any carried ones; more than that is left to a plain rebase.
  if (!pull || pull.commits.totalCount > 100) return null
  const commits = (pull.commits.nodes ?? []).flatMap((node) =>
    node
      ? [
          {
            oid: node.commit.oid,
            pulls: (node.commit.associatedPullRequests?.nodes ?? []).flatMap((item) =>
              item ? [{ number: item.number, state: item.state, baseRef: item.baseRefName }] : [],
            ),
          },
        ]
      : [],
  )
  return carriedCutoff(commits, number, pull.baseRefName)
}
