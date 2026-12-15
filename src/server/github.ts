import type { LocalResolutions } from '../shared/feedback.ts'
import { needsFreshBehind, planCheckReads, readsAfterProbe, reuseChecks } from '../shared/freshness.ts'
import { keepCheckSignals } from '../shared/bots.ts'
import { type GitHubPull, mapPullRequest, type RawCheck, type RawCheckSuite, type ThreadDetail } from '../shared/map.ts'
import { authoredSearchQueries, reviewSearchQueries } from '../shared/repos.ts'
import { type PathReview, pathReviews, requiredCheckNames, reviewPolicy, RULES_MAX_AGE_MS, type Ruleset } from '../shared/rules.ts'
import type { CheckCursor, CheckRollup, PullRequest } from '../shared/types.ts'
import { eachBatch, graphql, GraphqlPaused, rest } from './github-client.ts'

function pullFields(threadComments: boolean): string {
  const comments = threadComments ? 'comments(last: 30) { nodes { author { __typename login } createdAt url } }' : ''
  return `
  id number title url isDraft createdAt updatedAt additions deletions changedFiles
  baseRefName headRefName headRefOid isCrossRepository reviewDecision mergeStateStatus mergeable
  author { __typename login avatarUrl }
  repository { nameWithOwner name squashMergeAllowed defaultBranchRef { name } }
  reviews(last: 40) { nodes { id state submittedAt body author { __typename login avatarUrl } onBehalfOf(first: 10) { nodes { databaseId } } commit { oid } } }
  files(first: 100) { nodes { path } }
  readyEvents: timelineItems(last: 1, itemTypes: [READY_FOR_REVIEW_EVENT]) { nodes { ... on ReadyForReviewEvent { createdAt } } }
  reviewThreads(first: 60) {
    pageInfo { hasNextPage }
    nodes {
      isResolved
      isOutdated
      resolvedBy { login }
      ${comments}
    }
  }
  comments(first: 12) { nodes { author { __typename login } body } }
  latestComments: comments(last: 20) { nodes { id author { __typename login } createdAt body } }
  reviewRequests(first: 20) {
    nodes {
      requestedReviewer {
        __typename
        ... on User { login avatarUrl }
        ... on Team { combinedSlug }
      }
    }
  }
`
}

const PULL_FIELDS = pullFields(false)

/** GitHub Actions. Suites from this app are the workflow runs that the check rollup can omit. */
const GITHUB_ACTIONS_APP_ID = 15368

export const ACTION_SUITES = `
  checkSuites(first: 40, filterBy: { appId: ${GITHUB_ACTIONS_APP_ID} }) {
    nodes {
      status
      conclusion
      createdAt
      updatedAt
      url
      workflowRun { databaseId url workflow { name } }
      checkRuns(first: 1) { totalCount }
    }
  }
`

type CommitChecks = {
  oid?: string | null
  committedDate?: string | null
  statusCheckRollup?: {
    state?: string | null
    contexts: { totalCount?: number; nodes?: Array<RawCheck | null> }
  } | null
  checkSuites?: { nodes: Array<RawCheckSuite | null> | null } | null
}

export function readCommitChecks(commit: CommitChecks | null | undefined): {
  committedAt: string | null
  checks: RawCheck[]
  suites: RawCheckSuite[]
  rollup: CheckRollup | null
} {
  return {
    committedAt: commit?.committedDate ?? null,
    checks: (commit?.statusCheckRollup?.contexts.nodes ?? []).filter((node): node is RawCheck => node != null),
    suites: (commit?.checkSuites?.nodes ?? []).filter((suite): suite is RawCheckSuite => suite != null),
    rollup: rollupOf(commit),
  }
}

function rollupOf(commit: CommitChecks | null | undefined): CheckRollup | null {
  const oid = commit?.oid
  if (!oid) return null
  const rollup = commit.statusCheckRollup
  if (!rollup) return { oid, rollup: null, count: 0 }
  if (rollup.state === undefined && rollup.contexts?.totalCount === undefined) return null
  return {
    oid,
    rollup: rollup.state ?? null,
    count: rollup.contexts?.totalCount ?? 0,
  }
}

function stampCursor(rollup: CheckRollup | null, readAt = new Date().toISOString()): CheckCursor | null {
  if (!rollup) return null
  return { ...rollup, readAt }
}

const SEARCH_QUERY = `
  query Review($query: String!, $cursor: String) {
    search(query: $query, type: ISSUE, first: 20, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { ... on PullRequest { ${PULL_FIELDS} } }
    }
  }
`

const VIEWER_QUERY = `query Viewer { viewer { login } }`

const TEAMS_QUERY = `
  query Teams($login: String!) {
    viewer {
      organizations(first: 15) {
        nodes {
          teams(first: 30, userLogins: [$login]) {
            nodes { combinedSlug }
          }
        }
      }
    }
  }
`

/** Pull requests read for one list. The queries that come first are the ones it must not leave out. */
const LIST_CAP = 200

function keptRepos(nodes: GitHubPull[], repos: string[]): GitHubPull[] {
  const allowed = new Set(repos)
  return nodes.filter((node) => allowed.has(node.repository.nameWithOwner))
}

async function fetchSearchNodes(token: string, queries: string[], onProgress: (message: string) => void, label: string): Promise<GitHubPull[]> {
  const seen = new Set<string>()
  const nodes: GitHubPull[] = []
  for (const query of queries) {
    let cursor: string | null = null
    while (nodes.length < LIST_CAP) {
      onProgress(nodes.length === 0 ? label : `${label} (${nodes.length} so far)`)
      const data: SearchData = await graphql<SearchData>(token, SEARCH_QUERY, { query, cursor })
      for (const node of data.search.nodes ?? []) {
        if (!node || seen.has(node.id)) continue
        seen.add(node.id)
        nodes.push(node)
      }
      if (!data.search.pageInfo.hasNextPage) break
      cursor = data.search.pageInfo.endCursor
    }
  }
  return nodes.slice(0, LIST_CAP)
}

async function loginFor(token: string): Promise<string> {
  if (viewerCache && Date.now() - viewerCache.at < RULES_MAX_AGE_MS) return viewerCache.login
  const viewer = await graphql<{ viewer: { login: string } }>(token, VIEWER_QUERY)
  return viewer.viewer.login
}

type SearchData = {
  search: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null }
    nodes: Array<GitHubPull | null> | null
  }
}

type TeamsData = {
  viewer: {
    organizations: {
      nodes: Array<{ teams: { nodes: Array<{ combinedSlug: string } | null> | null } } | null> | null
    } | null
  }
}

let viewerCache: { login: string; teams: string[]; at: number } | null = null

export function forgetViewerContext() {
  viewerCache = null
}

async function viewerContext(token: string): Promise<{ login: string; teams: string[]; warning: string | null }> {
  if (viewerCache && Date.now() - viewerCache.at < RULES_MAX_AGE_MS) {
    return { login: viewerCache.login, teams: viewerCache.teams, warning: null }
  }
  const viewer = await graphql<{ viewer: { login: string } }>(token, VIEWER_QUERY)
  const login = viewer.viewer.login
  try {
    const data = await graphql<TeamsData>(token, TEAMS_QUERY, { login })
    const teams = (data.viewer.organizations?.nodes ?? []).flatMap((org) =>
      (org?.teams.nodes ?? []).flatMap((team) => (team?.combinedSlug ? [team.combinedSlug] : [])),
    )
    viewerCache = { login, teams: [...new Set(teams)], at: Date.now() }
    return { login, teams: viewerCache.teams, warning: null }
  } catch {
    return { login, teams: viewerCache?.login === login ? viewerCache.teams : [], warning: 'Team review requests were not loaded.' }
  }
}

async function fetchReviewNodes(
  token: string,
  repos: string[],
  onProgress: (message: string) => void,
): Promise<{ viewer: string; teams: string[]; nodes: GitHubPull[]; warning: string | null }> {
  const { login, teams, warning } = await viewerContext(token)
  const nodes = await fetchSearchNodes(token, reviewSearchQueries(teams, repos), onProgress, 'Fetching pull requests to review')
  const others = nodes.filter((node) => node.author?.login !== login)
  return { viewer: login, teams, nodes: keptRepos(others, repos), warning }
}

type CheckData = Record<
  string,
  {
    id?: string
    commits?: { nodes: Array<{ commit: CommitChecks | null } | null> }
  } | null
>

type CheckBundle = {
  committedAt: string | null
  checks: RawCheck[]
  suites: RawCheckSuite[]
  cursor: CheckCursor | null
}

async function fetchChecks(token: string, ids: string[], onProgress: (message: string) => void, unchanged = 0) {
  const bundles = new Map<string, CheckBundle>()
  if (ids.length === 0) return bundles
  let done = 0
  const kept = unchanged > 0 ? `, ${unchanged} unchanged` : ''
  const note = () => onProgress(`Fetching checks ${Math.min(done, ids.length)} of ${ids.length}${kept}`)
  note()
  await eachBatch(ids, 4, 2, async (batch) => {
    const varDefs = batch.map((_, number) => `$id${number}: ID!`).join(', ')
    const fields = batch
      .map(
        (_, number) => `
        p${number}: node(id: $id${number}) {
          ... on PullRequest {
            id
            commits(last: 1) {
              nodes {
                commit {
                  oid
                  committedDate
                  statusCheckRollup {
                    state
                    contexts(first: 80) {
                      totalCount
                      nodes {
                        __typename
                        ... on CheckRun {
                          name title conclusion status detailsUrl startedAt completedAt
                          isRequired(pullRequestId: $id${number})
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
          }
        }
      `,
      )
      .join('\n')
    const variables = Object.fromEntries(batch.map((id, number) => [`id${number}`, id]))
    const data = await graphql<CheckData>(token, `query Checks(${varDefs}) { ${fields} }`, variables)
    const readAt = new Date().toISOString()
    batch.forEach((id, number) => {
      const loaded = readCommitChecks(data[`p${number}`]?.commits?.nodes?.[0]?.commit)
      bundles.set(id, {
        committedAt: loaded.committedAt,
        checks: loaded.checks,
        suites: loaded.suites,
        cursor: stampCursor(loaded.rollup, readAt),
      })
    })
    done += batch.length
    note()
  })
  return bundles
}

type CursorData = Record<
  string,
  {
    id?: string
    commits?: { nodes: Array<{ commit: CommitChecks | null } | null> }
  } | null
>

/** Head oid and combined rollup, without the individual checks. One miss does not fail the rest. */
async function fetchCheckCursors(token: string, ids: string[]): Promise<Map<string, CheckRollup | null>> {
  const found = new Map<string, CheckRollup | null>()
  await eachBatch(ids, 12, 3, async (batch) => {
    const varDefs = batch.map((_, number) => `$id${number}: ID!`).join(', ')
    const fields = batch
      .map(
        (_, number) => `
        p${number}: node(id: $id${number}) {
          ... on PullRequest {
            id
            commits(last: 1) {
              nodes { commit { oid statusCheckRollup { state contexts { totalCount } } } }
            }
          }
        }
      `,
      )
      .join('\n')
    const variables = Object.fromEntries(batch.map((id, number) => [`id${number}`, id]))
    const data = await graphql<CursorData>(token, `query Cursors(${varDefs}) { ${fields} }`, variables, true)
    batch.forEach((id, number) => {
      const node = data[`p${number}`]
      found.set(id, node?.id ? rollupOf(node.commits?.nodes?.[0]?.commit) : null)
    })
  })
  return found
}

type BehindNode = {
  id?: string
  headRefOid?: string
  baseRef?: { target?: { oid: string } | null; compare?: { behindBy?: number | null } | null } | null
} | null

/** How many commits the head is missing from its base, and the commits that were compared. */
export type Behind = { behindBy: number; base: string | null; head: string | null }

/**
 * Commits on the base that the head is missing. A missing comparison is omitted so callers
 * can fall back to mergeStateStatus. One unresolved ref does not fail the rest of the batch.
 */
export async function fetchBehind(token: string, pulls: { id: string; number: number }[]): Promise<Map<string, Behind>> {
  const found = new Map<string, Behind>()
  await eachBatch(pulls, 8, 3, async (batch) => {
    const varDefs = batch.map((_, number) => `$id${number}: ID!, $head${number}: String!`).join(', ')
    const fields = batch
      .map(
        (_, number) => `
        p${number}: node(id: $id${number}) {
          ... on PullRequest {
            id headRefOid
            baseRef { target { oid } compare(headRef: $head${number}) { behindBy } }
          }
        }
      `,
      )
      .join('\n')
    const variables: Record<string, string> = {}
    batch.forEach((pull, number) => {
      variables[`id${number}`] = pull.id
      variables[`head${number}`] = `refs/pull/${pull.number}/head`
    })
    const data = await graphql<Record<string, BehindNode>>(token, `query Behind(${varDefs}) { ${fields} }`, variables, true)
    batch.forEach((_, number) => {
      const node = data[`p${number}`]
      const behindBy = node?.baseRef?.compare?.behindBy
      if (node?.id && typeof behindBy === 'number') {
        found.set(node.id, { behindBy, base: node.baseRef?.target?.oid ?? null, head: node.headRefOid ?? null })
      }
    })
  })
  return found
}

export type RepoRules = { checks: string[]; requiredApprovals: number; dismissStale: boolean; pathReviews?: PathReview[] }

export type RulesLoader = (repos: string[]) => Promise<Map<string, RepoRules>>

export async function fetchRepoRules(token: string, repos: string[], onProgress: (message: string) => void) {
  const rules = new Map<string, RepoRules>()
  for (const repo of repos) {
    onProgress(`Reading required checks for ${repo}`)
    const rulesets = await readRulesets(token, repo)
    const policy = reviewPolicy(rulesets)
    rules.set(repo, { checks: requiredCheckNames(rulesets), ...policy, pathReviews: pathReviews(rulesets) })
  }
  return rules
}

/** The rulesets that apply to the repository's default branch. Every ruleset, when GitHub will not say which apply. */
export async function readRulesets(token: string, repo: string): Promise<Ruleset[]> {
  const [listResponse, applying] = await Promise.all([rest(token, `/repos/${repo}/rulesets?per_page=100`), trunkRulesetIds(token, repo)])
  if (!listResponse.ok) return []
  const list = (await listResponse.json()) as { id: number }[]
  const rulesets = await Promise.all(
    list
      .filter((item) => applying == null || applying.has(item.id))
      .map(async (item) => {
        const response = await rest(token, `/repos/${repo}/rulesets/${item.id}`)
        return response.ok ? response.json() : null
      }),
  )
  return rulesets.filter((ruleset) => ruleset != null) as Ruleset[]
}

async function trunkRulesetIds(token: string, repo: string): Promise<Set<number> | null> {
  const repoResponse = await rest(token, `/repos/${repo}`)
  if (!repoResponse.ok) return null
  const trunk = ((await repoResponse.json()) as { default_branch?: string }).default_branch
  if (!trunk) return null
  const response = await rest(token, `/repos/${repo}/rules/branches/${encodeURIComponent(trunk)}?per_page=100`)
  if (!response.ok) return null
  const rules = (await response.json()) as { ruleset_id?: number }[]
  // A full page may not be every rule, and a ruleset left out would drop its required checks.
  if (rules.length >= 100) return null
  return new Set(rules.flatMap((rule) => (typeof rule.ruleset_id === 'number' ? [rule.ruleset_id] : [])))
}

function keptBehind(previous: PullRequest): number {
  return previous.behind ? 1 : 0
}

async function loadCheckBundles(
  token: string,
  nodes: GitHubPull[],
  previous: Map<string, PullRequest>,
  forceChecks: boolean,
  onProgress: (message: string) => void,
): Promise<{ bundles: Map<string, CheckBundle>; reuseIds: string[] }> {
  const plan = planCheckReads(
    nodes.map((node) => ({ id: node.id, updatedAt: node.updatedAt })),
    previous,
    forceChecks,
  )
  let fetchIds = plan.fetch
  let reuseIds: string[] = []
  if (plan.probe.length > 0) {
    onProgress(`Comparing checks for ${plan.probe.length} pull requests`)
    try {
      const seen = await fetchCheckCursors(token, plan.probe)
      const decided = readsAfterProbe(plan.probe, previous, seen, Date.now())
      fetchIds = [...plan.fetch, ...decided.fetch]
      reuseIds = decided.reuse
    } catch (error) {
      if (error instanceof GraphqlPaused) throw error
      if (error instanceof Error && error.name === 'AbortError') throw error
      fetchIds = nodes.map((node) => node.id)
      reuseIds = []
    }
  }
  if (fetchIds.length === 0 && nodes.length > 0) onProgress(`Checks unchanged for ${reuseIds.length} pull requests`)
  const bundles = await fetchChecks(token, fetchIds, onProgress, reuseIds.length)
  return { bundles, reuseIds }
}

async function hydrate(
  token: string,
  viewer: string,
  teams: string[],
  nodes: GitHubPull[],
  onProgress: (message: string) => void,
  extraWarning: string | null,
  loadRules: RulesLoader,
  previous: PullRequest[] = [],
  forceChecks = false,
  local: LocalResolutions = {},
): Promise<{ viewer: string; pullRequests: PullRequest[]; warning: string | null }> {
  const previousById = new Map(previous.map((pr) => [pr.id, pr]))
  const repos = [...new Set(nodes.map((node) => node.repository.nameWithOwner))]
  const behindPulls = nodes.filter((node) =>
    needsFreshBehind(previousById.get(node.id), {
      updatedAt: node.updatedAt,
      mergeStateStatus: node.mergeStateStatus,
      mergeable: node.mergeable,
    }),
  )
  const [loaded, behind, required] = await Promise.all([
    loadCheckBundles(token, nodes, previousById, forceChecks, onProgress),
    fetchBehind(
      token,
      behindPulls.map((node) => ({ id: node.id, number: node.number })),
    ),
    loadRules(repos),
  ])
  const reuseIds = new Set(loaded.reuseIds)
  const warnings: string[] = extraWarning ? [extraWarning] : []
  const pullRequests = nodes.map((node) => {
    const bundle = loaded.bundles.get(node.id)
    const prior = previousById.get(node.id)
    const rules = required.get(node.repository.nameWithOwner)
    const behindBy = behind.has(node.id) ? (behind.get(node.id)?.behindBy ?? null) : prior && !needsFreshBehind(prior, node) ? keptBehind(prior) : null
    if (!bundle && !reuseIds.has(node.id)) warnings.push(`${node.repository.nameWithOwner}#${node.number} is missing checks`)
    const mapped = mapPullRequest(node, {
      viewer,
      teams,
      requiredNames: rules?.checks ?? [],
      requiredApprovals: rules?.requiredApprovals ?? 0,
      dismissStale: rules?.dismissStale ?? false,
      pathReviews: rules?.pathReviews,
      committedAt: bundle?.committedAt ?? prior?.committedAt ?? null,
      checks: bundle?.checks ?? [],
      suites: bundle?.suites ?? [],
      behindBy,
      local,
    })
    if (bundle) return { ...mapped, checkCursor: bundle.cursor }
    if (prior && reuseIds.has(node.id)) {
      const kept = reuseChecks(prior, rules?.checks ?? prior.requiredCheckNames)
      return { ...mapped, ...kept, botSignals: keepCheckSignals(mapped.botSignals, prior, mapped.headOid ?? null) }
    }
    return mapped
  })
  return {
    viewer,
    pullRequests,
    warning: warnings.length ? warnings.slice(0, 3).join('; ') : null,
  }
}

export type ListHydration = {
  previous?: PullRequest[]
  /** Read every check list again. A full sync uses this so required checks are rebuilt from the rules. */
  forceChecks?: boolean
  /** What the viewer resolved on this dashboard only. */
  local?: LocalResolutions
}

export async function fetchAuthoredPullRequests(
  token: string,
  onProgress: (message: string) => void,
  repos: string[],
  loadRules: RulesLoader = (needed) => fetchRepoRules(token, needed, onProgress),
  hydration: ListHydration = {},
): Promise<{ viewer: string; pullRequests: PullRequest[]; warning: string | null }> {
  if (repos.length === 0) return { viewer: '', pullRequests: [], warning: null }
  const viewer = await loginFor(token)
  const nodes = keptRepos(await fetchSearchNodes(token, authoredSearchQueries(repos), onProgress, 'Fetching your pull requests'), repos)
  return hydrate(token, viewer, [], nodes, onProgress, null, loadRules, hydration.previous ?? [], hydration.forceChecks === true, hydration.local)
}

export async function fetchReviewPullRequests(
  token: string,
  onProgress: (message: string) => void,
  repos: string[],
  loadRules: RulesLoader = (needed) => fetchRepoRules(token, needed, onProgress),
  hydration: ListHydration = {},
): Promise<{ viewer: string; pullRequests: PullRequest[]; warning: string | null }> {
  if (repos.length === 0) return { viewer: '', pullRequests: [], warning: null }
  const { viewer, teams, nodes, warning } = await fetchReviewNodes(token, repos, onProgress)
  return hydrate(token, viewer, teams, nodes, onProgress, warning, loadRules, hydration.previous ?? [], hydration.forceChecks === true, hydration.local)
}

let accessibleCache: { at: number; names: string[]; truncated: boolean } | null = null

const ACCESSIBLE_REPOS_MS = 5 * 60 * 1000

export async function listAccessibleRepos(token: string): Promise<{ names: string[]; truncated: boolean }> {
  if (accessibleCache && Date.now() - accessibleCache.at < ACCESSIBLE_REPOS_MS) {
    return { names: accessibleCache.names, truncated: accessibleCache.truncated }
  }
  const names: string[] = []
  let truncated = false
  for (let page = 1; page <= 10; page += 1) {
    const response = await rest(token, `/user/repos?per_page=100&page=${page}&sort=full_name&affiliation=owner,collaborator,organization_member`)
    if (!response.ok) {
      const text = await response.text()
      throw new Error(`GitHub ${response.status}: ${text.slice(0, 180)}`)
    }
    const body = (await response.json()) as { full_name?: string; archived?: boolean }[]
    if (!Array.isArray(body) || body.length === 0) break
    for (const repo of body) {
      if (repo.full_name && !repo.archived) names.push(repo.full_name)
    }
    if (body.length === 100 && page === 10) truncated = true
    if (body.length < 100) break
  }
  names.sort((left, right) => left.localeCompare(right))
  accessibleCache = { at: Date.now(), names, truncated }
  return { names, truncated }
}

export async function repositoryVisible(token: string, repo: string): Promise<boolean> {
  const response = await rest(token, `/repos/${repo}`)
  if (response.ok) return true
  if (response.status === 404) return false
  const text = await response.text()
  throw new Error(`GitHub ${response.status}: ${text.slice(0, 180)}`)
}

/** One pull request in full. `id` is the name of the query variable that holds its node id. */
function wholePull(id: string): string {
  return `
    node(id: $${id}) {
      ... on PullRequest {
        state
        ${pullFields(true)}
        commits(last: 1) {
          nodes {
            commit {
              oid
              committedDate
              statusCheckRollup {
                state
                contexts(first: 80) {
                  totalCount
                  nodes {
                    __typename
                    ... on CheckRun {
                      name title conclusion status detailsUrl startedAt completedAt
                      isRequired(pullRequestId: $${id})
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
      }
    }
  `
}

// The check fields ask whether each check is required for the pull request by its node id, so that is looked up first.
export async function fetchPullIds(token: string, refs: { repo: string; number: number }[]): Promise<Map<string, string>> {
  const fields = refs.map(({ repo, number }, index) => {
    const [owner, name] = repo.split('/')
    return `p${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${Math.trunc(number)}) { id } }`
  })
  const data = await graphql<Record<string, { pullRequest: { id: string } | null } | null>>(
    token,
    `query PullIds { ${fields.join(' ')} }`,
    undefined,
    refs.length > 1,
  )
  return new Map(
    refs.flatMap(({ repo, number }, index) => {
      const id = data[`p${index}`]?.pullRequest?.id
      return id ? [[`${repo}#${number}`, id]] : []
    }),
  )
}

type OneCommit = CommitChecks | null

type OneNode = GitHubPull & {
  state?: 'OPEN' | 'CLOSED' | 'MERGED'
  commits?: { nodes: Array<{ commit: OneCommit } | null> }
}

export type LoadedPull = {
  pull: GitHubPull
  open: boolean
  state: 'open' | 'closed' | 'merged'
  committedAt: string | null
  checks: RawCheck[]
  suites: RawCheckSuite[]
  behindBy: number | null
  cursor: CheckCursor | null
}

/**
 * These pull requests in full, by node id, in one request. GitHub fails the whole request over one it cannot read,
 * so then each is asked for alone and the ones that fail are left out. When none can be read, it throws.
 */
export async function fetchPulls(token: string, ids: string[]): Promise<Map<string, LoadedPull>> {
  const nodes = await fetchNodes(token, ids)
  const behind = await fetchBehind(
    token,
    nodes.map((node) => ({ id: node.id, number: node.number })),
  )
  return new Map(nodes.map((node) => [node.id, loadedPull(node, behind.get(node.id)?.behindBy ?? null)]))
}

async function fetchNodes(token: string, ids: string[]): Promise<OneNode[]> {
  if (ids.length === 0) return []
  const query = `query Pulls(${ids.map((_, index) => `$id${index}: ID!`).join(', ')}) {
    ${ids.map((_, index) => `p${index}: ${wholePull(`id${index}`)}`).join('\n')}
  }`
  try {
    const data = await graphql<Record<string, OneNode | null>>(token, query, Object.fromEntries(ids.map((id, index) => [`id${index}`, id])))
    return ids.flatMap((_, index) => data[`p${index}`] ?? [])
  } catch (error) {
    if (ids.length === 1 || error instanceof GraphqlPaused || (error instanceof Error && error.name === 'AbortError')) throw error
    const alone = await Promise.allSettled(ids.map((id) => fetchNodes(token, [id])))
    if (alone.every((result) => result.status === 'rejected')) throw error
    return alone.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  }
}

/** Any pull request the token can read, by its repository and number. */
export async function fetchPullByNumber(token: string, repo: string, number: number): Promise<LoadedPull | null> {
  const id = (await fetchPullIds(token, [{ repo, number }])).get(`${repo}#${number}`)
  return id ? ((await fetchPulls(token, [id])).get(id) ?? null) : null
}

function loadedPull(node: OneNode, behindBy: number | null): LoadedPull {
  const commit = readCommitChecks(node.commits?.nodes?.[0]?.commit)
  const state = node.state === 'MERGED' ? 'merged' : node.state === 'CLOSED' ? 'closed' : 'open'
  return {
    pull: node,
    open: state === 'open',
    state,
    committedAt: commit.committedAt,
    checks: commit.checks,
    suites: commit.suites,
    behindBy,
    cursor: stampCursor(commit.rollup),
  }
}

const THREAD_QUERY = `
  query Threads($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on PullRequest {
        id
        updatedAt
        reviews(last: 40) { nodes { id state submittedAt body author { __typename login } } }
        reviewThreads(first: 60) {
          pageInfo { hasNextPage }
          nodes {
            isResolved
            isOutdated
            resolvedBy { login }
            comments(last: 30) { nodes { author { __typename login } createdAt url } }
          }
        }
        latestComments: comments(last: 20) { nodes { id author { __typename login } createdAt body } }
      }
    }
  }
`

type ThreadNode = ThreadDetail & { id?: string }

export async function fetchThreadDetails(token: string, ids: string[]): Promise<Map<string, ThreadDetail>> {
  const found = new Map<string, ThreadDetail>()
  for (let index = 0; index < ids.length; index += 4) {
    const batch = ids.slice(index, index + 4)
    const data = await graphql<{ nodes: Array<ThreadNode | null> | null }>(token, THREAD_QUERY, { ids: batch })
    for (const node of data.nodes ?? []) {
      if (!node?.id) continue
      found.set(node.id, node)
    }
  }
  return found
}

export async function viewerFor(token: string): Promise<{ login: string; teams: string[] }> {
  const viewer = await viewerContext(token)
  return { login: viewer.login, teams: viewer.teams }
}
