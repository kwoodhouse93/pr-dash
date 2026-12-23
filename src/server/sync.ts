import { carryThreadFeedback, type LocalResolutions } from '../shared/feedback.ts'
import { mergeLinkedIssues } from '../shared/linear.ts'
import { applyThreadDetails, mapPullRequest } from '../shared/map.ts'
import { refreshSteps, stepIndex, type RefreshStep } from '../shared/progress.ts'
import { listFor } from '../shared/probe.ts'
import { pullKeyRepo, replaceRepoPulls } from '../shared/repos.ts'
import { landedMergeVisible, type RemotePullState } from '../shared/queue.ts'
import type { PullRequest, Snapshot, ListName } from '../shared/types.ts'
import { GRAPHQL_PAUSE_BELOW } from '../shared/budget.ts'
import { rulesFresh } from '../shared/rules.ts'
import { checkAgents } from './agent-watch.ts'
import { createChangeTracker, type ChangeTracker, type PullReading } from './change-tracker.ts'
import { agentProviders, cleanUpOrcaWorktrees } from './agents.ts'
import type { DashboardDb } from './db.ts'
import { pullGone } from './errors.ts'
import { GraphqlPaused, assertGraphql, graphqlStatus, loadGithubToken } from './github-client.ts'
import { recentSpending } from './github-spend.ts'
import { fetchPullOutcomes, fetchPullState, type PullOutcome } from './github-pull.ts'
import {
  fetchAuthoredPullRequests,
  fetchPullByNumber,
  fetchPullIds,
  fetchPulls,
  fetchRepoRules,
  fetchReviewPullRequests,
  fetchThreadDetails,
  forgetViewerContext,
  viewerFor,
  type LoadedPull,
  type RepoRules,
} from './github.ts'
import { enrichLinearProjects } from './linear.ts'
import { withRequestSignal } from './request-signal.ts'
import type { FeedbackLoad, SyncKind, SyncStatus } from '../shared/sync.ts'
import type { PullState } from '../shared/diff.ts'
import { createSyncQueue, SyncCancelled } from './sync-queue.ts'

export { SyncCancelled }

export const syncStatus = { running: false, message: 'Idle', completed: 0, total: 0 }

const jobs = createSyncQueue({
  onStart(job) {
    steps = []
    stepAt = 0
    syncStatus.running = true
    syncStatus.completed = 0
    syncStatus.total = 0
    syncStatus.message = startMessage(job.kind)
  },
  onIdle() {
    steps = []
    stepAt = 0
    syncStatus.running = false
    syncStatus.completed = 0
    syncStatus.total = 0
    syncStatus.message = 'Idle'
  },
})

function startMessage(kind: SyncKind): string {
  switch (kind) {
    case 'full':
      return 'Starting full sync'
    case 'rules':
      return 'Reading rulesets'
    case 'list':
      return 'Starting refresh'
    case 'pull':
      return 'Refreshing pull request'
    case 'threads':
      return 'Reading thread replies'
  }
}

export function describeSync(db: DashboardDb): SyncStatus {
  const queue = jobs.view()
  return {
    running: queue.activity != null,
    message: syncStatus.message,
    completed: syncStatus.completed,
    total: syncStatus.total,
    activity: queue.activity,
    queue: queue.upcoming,
    history: queue.history,
    graphql: graphqlStatus(GRAPHQL_PAUSE_BELOW),
    spending: recentSpending(),
    rules: db.ruleCache().map((rule) => ({ repo: rule.repo, fetchedAt: rule.fetchedAt, checks: rule.checks })),
  }
}

let steps: RefreshStep[] = []
let stepAt = 0

function beginSteps(full: boolean) {
  steps = refreshSteps(full, Boolean(process.env.LINEAR_API_KEY))
  stepAt = 0
  syncStatus.completed = 0
  syncStatus.total = steps.length
  syncStatus.message = 'Starting refresh'
}

function note(message: string) {
  syncStatus.message = message
  const next = stepIndex(steps, stepAt, message)
  if (next === stepAt) return
  stepAt = next
  syncStatus.completed = next
}

export function refreshSnapshot(db: DashboardDb, next: ListName = 'mine', options?: { full?: boolean; interactive?: boolean }): Promise<Snapshot> {
  const full = options?.full === true
  const spec = {
    kind: (full ? 'full' : 'list') as SyncKind,
    key: `${next}:${full ? 'full' : 'tab'}`,
    summary: () => '',
    work: (signal: AbortSignal) => withRequestSignal(signal, () => run(db, next, full, signal)),
  }
  return options?.interactive ? jobs.enqueueInteractive(spec) : jobs.enqueue(spec)
}

/** The list a connected dashboard is showing. Background refresh keeps that one warm first. */
let watchedFocus: ListName = 'mine'

export function noteListFocus(focus: ListName) {
  watchedFocus = focus
}

const BACKGROUND_MS = 60_000
/**
 * How often a list that is being followed is still read in full, in case following it missed something. The review
 * list costs about 240 points to read.
 */
const LIVE_REFRESH_MS = 30 * 60_000

function listAge(db: DashboardDb, focus: ListName): number {
  const snap = db.snapshot()
  const stamp = focus === 'review' ? snap.reviewSyncedAt : snap.mineSyncedAt
  if (!stamp) return Number.POSITIVE_INFINITY
  const at = Date.parse(stamp)
  return Number.isFinite(at) ? Date.now() - at : Number.POSITIVE_INFINITY
}

function refreshIfDue(db: DashboardDb, focus: ListName, live: boolean) {
  if (listAge(db, focus) < (live ? LIVE_REFRESH_MS : BACKGROUND_MS - 5_000)) return
  void refreshSnapshot(db, focus).catch(() => undefined)
}

/**
 * Keep the open list moving while this process is up, including when the browser tab is hidden.
 * Only that list runs here. The other one refreshes when it is opened, so a long review search
 * cannot sit ahead of the list on screen. `live` says which lists the probes are following, which need this far less.
 */
export function startBackgroundSync(db: DashboardDb, live: () => ListName[]) {
  const run = () => {
    if (db.watchedRepos().length === 0) return
    if (pauseNow()) return
    refreshIfDue(db, watchedFocus, live().includes(watchedFocus))
  }
  const first = setTimeout(run, 8_000)
  const timer = setInterval(run, BACKGROUND_MS)
  return () => {
    clearTimeout(first)
    clearInterval(timer)
  }
}

export function enqueueSync(db: DashboardDb, kind: 'full' | 'rules', focus: ListName = 'mine') {
  jobs.enqueueUser({
    kind,
    summary: (snapshot: Snapshot) => snapshot.warning?.trim() || (db.watchedRepos().length === 0 ? 'No repositories selected' : 'Finished'),
    work: (signal) => withRequestSignal(signal, () => (kind === 'rules' ? runRules(db, signal) : run(db, focus, true, signal))),
  })
  return describeSync(db)
}

export function cancelQueuedSync(db: DashboardDb, id: string) {
  jobs.cancel(id)
  return describeSync(db)
}

export function loadThreadFeedback(db: DashboardDb, next: ListName): Promise<FeedbackLoad> {
  return jobs.enqueue({
    kind: 'threads',
    key: `threads:${next}`,
    summary: () => '',
    work: (signal) => withRequestSignal(signal, () => readFeedback(db, next, signal)),
  })
}

let changes: ChangeTracker | null = null

/** Follows up pull requests that may have changed, in the background. The rules are in `change-tracker.ts`. */
export function startChangeTracker(db: DashboardDb): ChangeTracker {
  changes = createChangeTracker({
    read: (keys) =>
      jobs.enqueue({
        kind: 'pull',
        key: null,
        summary: () => '',
        work: (signal) => withRequestSignal(signal, () => readPulls(db, keys, signal)),
      }),
    pausedUntil: () => {
      const budget = graphqlStatus(GRAPHQL_PAUSE_BELOW)
      return budget.paused && budget.resetAt ? Date.parse(budget.resetAt) : null
    },
  })
  return changes
}

export function refreshPull(db: DashboardDb, key: string): Promise<Snapshot> {
  return jobs.enqueueInteractive({
    kind: 'pull',
    key: `pull:${key}`,
    summary: () => '',
    work: (signal) =>
      withRequestSignal(signal, async () => {
        if (!listedPulls(db).has(key)) throw pullGone()
        const found = (await readPulls(db, [key], signal)).get(key)
        if (found) changes?.took(key, found)
        return db.snapshot()
      }),
  })
}

/**
 * Any pull request the token can read, mapped as the lists map theirs but not stored, so the review page can open one
 * that is on neither list. A pull request on a list is returned as it is there.
 */
export async function readAnyPull(db: DashboardDb, repo: string, number: number): Promise<{ pull: PullRequest; state: PullState }> {
  const snap = db.snapshot()
  const listed = [...snap.pullRequests, ...snap.reviewPullRequests].find((pr) => pr.repo === repo && pr.number === number)
  if (listed) return { pull: listed, state: 'open' }
  assertGraphql()
  const token = loadGithubToken()
  const [viewerState, loaded] = await Promise.all([viewerFor(token), fetchPullByNumber(token, repo, number)])
  if (!loaded) throw pullGone()
  const rule = (await rulesFor(db, token, [repo], false, () => {})).get(repo)
  const pull = mapPullRequest(loaded.pull, {
    viewer: viewerState.login || snap.viewer || '',
    teams: viewerState.teams,
    requiredNames: rule?.checks ?? [],
    requiredApprovals: rule?.requiredApprovals ?? 0,
    dismissStale: rule?.dismissStale ?? false,
    pathReviews: rule?.pathReviews,
    committedAt: loaded.committedAt,
    checks: loaded.checks,
    suites: loaded.suites,
    behindBy: loaded.behindBy,
    local: db.localResolutions(),
  })
  return { pull: loaded.cursor ? { ...pull, checkCursor: loaded.cursor } : pull, state: loaded.state }
}

function joinWarning(left: string | null, right: string | null): string | null {
  if (left && right) return `${left}; ${right}`
  return left ?? right
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Refresh failed'
}

function cancelled(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted || error instanceof SyncCancelled) return true
  return error instanceof Error && error.name === 'AbortError'
}

function pauseNow(): string | null {
  return graphqlStatus(GRAPHQL_PAUSE_BELOW).message
}

async function rulesFor(
  db: DashboardDb,
  token: string,
  repos: string[],
  force: boolean,
  onProgress: (message: string) => void,
  strict = false,
): Promise<Map<string, RepoRules>> {
  const now = Date.now()
  const cached = new Map(db.ruleCache().map((item) => [item.repo, item]))
  const needed = repos.filter((repo) => force || !rulesFresh(cached.get(repo)?.fetchedAt, now))
  const fetched = new Map<string, RepoRules>()
  if (needed.length > 0) {
    try {
      const loaded = await fetchRepoRules(token, needed, onProgress)
      const fetchedAt = new Date().toISOString()
      for (const [repo, rules] of loaded) {
        fetched.set(repo, rules)
        db.saveRules(repo, rules, fetchedAt)
      }
    } catch (error) {
      if (cancelled(error)) throw new SyncCancelled()
      if (strict || !needed.every((repo) => cached.has(repo))) throw error
    }
  }
  const rules = new Map<string, RepoRules>()
  for (const repo of repos) {
    const fresh = fetched.get(repo)
    const old = cached.get(repo)
    rules.set(
      repo,
      fresh ??
        (old
          ? { checks: old.checks, requiredApprovals: old.requiredApprovals, dismissStale: old.dismissStale, pathReviews: old.pathReviews }
          : { checks: [], requiredApprovals: 0, dismissStale: false }),
    )
  }
  return rules
}

async function run(db: DashboardDb, requested: ListName, full: boolean, signal: AbortSignal): Promise<Snapshot> {
  beginSteps(full)
  const warnings: string[] = []
  let failed: string | null = null
  try {
    const watched = db.watchedRepos()
    if (watched.length === 0) {
      note('No repositories selected')
      return db.snapshot()
    }
    const token = loadGithubToken()
    if (full) forgetViewerContext()
    const order: ListName[] = full ? [requested, requested === 'review' ? 'mine' : 'review'] : [requested]
    const paused = pauseNow()
    if (paused) {
      warnings.push(paused)
      note(paused)
      if (full) {
        const selected = new Set(watched)
        const repos = reposIn(db.snapshot()).filter((repo) => selected.has(repo))
        if (signal.aborted) throw new SyncCancelled()
        try {
          await rulesFor(db, token, repos, true, (message) => {
            note(message)
          })
        } catch (error) {
          if (cancelled(error, signal)) throw new SyncCancelled()
          warnings.push(messageOf(error))
        }
      }
    } else {
      for (const next of order) {
        if (signal.aborted) throw new SyncCancelled()
        const blocked = pauseNow()
        if (blocked) {
          warnings.push(blocked)
          note(blocked)
          break
        }
        try {
          const warning = next === 'mine' ? await refreshMine(db, token, full) : await refreshReview(db, token, full)
          if (warning) warnings.push(warning)
        } catch (error) {
          if (cancelled(error, signal)) throw new SyncCancelled()
          if (error instanceof GraphqlPaused) {
            warnings.push(error.message)
            note(error.message)
            break
          }
          const message = messageOf(error)
          if (!full && next === requested) failed = message
          else warnings.push(message)
        }
      }
    }
    if (warnings.length > 0 || failed) {
      const snap = db.snapshot()
      db.saveSnapshot({
        viewer: snap.viewer ?? '',
        syncedAt: snap.syncedAt ?? new Date().toISOString(),
        pullRequests: snap.pullRequests,
        reviewPullRequests: snap.reviewPullRequests,
        linearConfigured: snap.linearConfigured,
        warning: joinWarning(warnings.filter(Boolean).join('; ') || null, failed),
        mineSyncedAt: snap.mineSyncedAt,
        reviewSyncedAt: snap.reviewSyncedAt,
      })
    }
    if (failed) throw new Error(failed)
    if (signal.aborted) throw new SyncCancelled()
    await resolveDepartures(db, token)
    note('Checking agents')
    await checkAgents(db, agentProviders)
    await cleanUpOrcaWorktrees(db)
    return db.snapshot()
  } catch (error) {
    if (cancelled(error, signal)) throw new SyncCancelled()
    throw error
  }
}

async function runRules(db: DashboardDb, signal: AbortSignal): Promise<Snapshot> {
  note('Reading rulesets')
  const watched = db.watchedRepos()
  if (watched.length === 0) {
    note('No repositories selected')
    return db.snapshot()
  }
  if (signal.aborted) throw new SyncCancelled()
  const token = loadGithubToken()
  await rulesFor(db, token, watched, true, (message) => note(message), true)
  return db.snapshot()
}

function reposIn(snap: Snapshot): string[] {
  return [...new Set([...snap.pullRequests, ...snap.reviewPullRequests].map((pr) => pr.repo))]
}

function knownPulls(db: DashboardDb): PullRequest[] {
  const snap = db.snapshot()
  const byId = new Map<string, PullRequest>()
  for (const pr of [...snap.pullRequests, ...snap.reviewPullRequests]) {
    const current = byId.get(pr.id)
    if (!current || (!current.checkCursor && pr.checkCursor)) byId.set(pr.id, pr)
  }
  return [...byId.values()]
}

async function refreshMine(db: DashboardDb, token: string, forceRules: boolean): Promise<string | null> {
  const watched = db.watchedRepos()
  const stored = db.snapshot().pullRequests
  const previous = new Map(stored.map((pr) => [pr.key, pr]))
  const fetched = await fetchAuthoredPullRequests(
    token,
    (message) => {
      note(message)
    },
    watched,
    (repos) =>
      rulesFor(db, token, repos, forceRules, (message) => {
        note(message)
      }),
    { previous: knownPulls(db), forceChecks: forceRules, local: db.localResolutions() },
  )
  const warning = await withLinear(db, fetched.pullRequests, fetched.warning)
  await confirmLandedMerges(db, token, fetched.pullRequests)
  const next = db.queue.overlay(fetched.pullRequests.map((pr) => carryThreadFeedback(previous.get(pr.key), pr)))
  const outcomes = await outcomesOfGone(token, db.snapshot().pullRequests, next, watched)
  const current = db.snapshot()
  db.saveSnapshot({
    viewer: fetched.viewer || current.viewer || '',
    syncedAt: new Date().toISOString(),
    mineSyncedAt: new Date().toISOString(),
    pullRequests: replaceRepoPulls(current.pullRequests, next, watched),
    reviewPullRequests: current.reviewPullRequests,
    linearConfigured: Boolean(process.env.LINEAR_API_KEY),
    warning,
  })
  recordOutcomes(db, outcomes)
  return warning
}

async function refreshReview(db: DashboardDb, token: string, forceRules: boolean): Promise<string | null> {
  const watched = db.watchedRepos()
  const previous = new Map(db.snapshot().reviewPullRequests.map((pr) => [pr.key, pr]))
  const fetched = await fetchReviewPullRequests(
    token,
    (message) => {
      note(message)
    },
    watched,
    (repos) =>
      rulesFor(db, token, repos, forceRules, (message) => {
        note(message)
      }),
    { previous: knownPulls(db), forceChecks: forceRules, local: db.localResolutions() },
  )
  const warning = await withLinear(db, fetched.pullRequests, fetched.warning)
  const outcomes = await outcomesOfGone(token, db.snapshot().reviewPullRequests, fetched.pullRequests, watched)
  const current = db.snapshot()
  db.saveSnapshot({
    viewer: fetched.viewer || current.viewer || '',
    syncedAt: new Date().toISOString(),
    reviewSyncedAt: new Date().toISOString(),
    pullRequests: current.pullRequests,
    reviewPullRequests: replaceRepoPulls(
      current.reviewPullRequests,
      fetched.pullRequests.map((pr) => carryThreadFeedback(previous.get(pr.key), pr)),
      watched,
    ),
    linearConfigured: Boolean(process.env.LINEAR_API_KEY),
    warning,
  })
  recordOutcomes(db, outcomes)
  return warning
}

async function confirmLandedMerges(db: DashboardDb, token: string, pullRequests: PullRequest[]): Promise<void> {
  const landed = db.queue.landedKeys()
  if (landed.size === 0) return
  for (const pr of pullRequests) {
    if (!landed.has(pr.key)) continue
    let state: RemotePullState = 'unknown'
    try {
      state = await fetchPullState(token, pr.repo, pr.number)
    } catch {
      state = 'unknown'
    }
    if (landedMergeVisible(state)) db.queue.releaseHold(pr.key)
    else if (state === 'MERGED' || state === 'CLOSED') db.queue.clearHoldRelease(pr.key)
  }
}

/** Asks GitHub what became of the pull requests that left the lists. A failure waits for the next refresh. */
async function resolveDepartures(db: DashboardDb, token: string): Promise<void> {
  const pending = db.pendingDepartures()
  if (pending.length === 0) return
  try {
    recordOutcomes(db, await fetchPullOutcomes(token, pending))
  } catch {
    // Still pending.
  }
}

/**
 * What became of the pull requests a refresh is about to drop, asked before the list is saved. The list and
 * the outcomes are then written together, so the dashboard never sees one gone without knowing it merged.
 */
async function outcomesOfGone(token: string, listed: PullRequest[], fetched: PullRequest[], watched: string[]): Promise<Map<string, PullOutcome>> {
  const still = new Set(fetched.map((pr) => pr.key))
  const selected = new Set(watched)
  const gone = listed.filter((pr) => selected.has(pr.repo) && !still.has(pr.key))
  if (gone.length === 0) return new Map()
  try {
    return await fetchPullOutcomes(token, gone)
  } catch {
    // They wait as pending, and are asked about again at the end of the refresh.
    return new Map()
  }
}

function recordOutcomes(db: DashboardDb, outcomes: Map<string, PullOutcome>): void {
  for (const [key, outcome] of outcomes) {
    db.resolveDeparture(key, outcome.state === 'MERGED' ? 'merged' : outcome.state === 'CLOSED' ? 'closed' : 'open', outcome.at)
  }
}

async function withLinear(db: DashboardDb, pullRequests: PullRequest[], warning: string | null): Promise<string | null> {
  applyRememberedLinks(db, pullRequests)
  const linearKey = process.env.LINEAR_API_KEY
  if (!linearKey) return warning
  note('Reading Linear projects')
  try {
    await enrichLinearProjects(pullRequests, linearKey)
    return warning
  } catch (error) {
    return joinWarning(warning, messageOf(error))
  }
}

function staleFeedback(list: PullRequest[]): PullRequest[] {
  return list.filter((pr) => pr.threadCount > 0 && pr.feedbackAt !== pr.updatedAt)
}

async function readFeedback(db: DashboardDb, next: ListName, signal: AbortSignal): Promise<FeedbackLoad> {
  const snap = db.snapshot()
  const watched = new Set(snap.repos)
  const list = (next === 'review' ? snap.reviewPullRequests : snap.pullRequests).filter((pr) => watched.has(pr.repo))
  const stale = staleFeedback(list)
  const paused = graphqlStatus(GRAPHQL_PAUSE_BELOW).paused
  if (paused || stale.length === 0) return { snapshot: snap, pending: stale.length, paused }
  if (signal.aborted) throw new SyncCancelled()
  const batch = stale.slice(0, 8)
  note(`Reading thread replies (${Math.min(8, stale.length)} of ${stale.length})`)
  try {
    assertGraphql(GRAPHQL_PAUSE_BELOW)
    const token = loadGithubToken()
    const details = await fetchThreadDetails(
      token,
      batch.map((pr) => pr.id),
    )
    const viewer = snap.viewer ?? ''
    const local = db.localResolutions()
    const saved = db.changePulls((list) =>
      list.map((pr) => {
        const detail = details.get(pr.id)
        return detail ? applyThreadDetails(pr, detail, viewer, local) : pr
      }),
    )
    const pending = staleFeedback(next === 'review' ? saved.reviewPullRequests : saved.pullRequests).length
    return { snapshot: saved, pending, paused: graphqlStatus(GRAPHQL_PAUSE_BELOW).paused }
  } catch (error) {
    if (cancelled(error, signal)) throw new SyncCancelled()
    if (error instanceof GraphqlPaused) return { snapshot: db.snapshot(), pending: stale.length, paused: true }
    throw error
  }
}

function listedPulls(db: DashboardDb): Map<string, PullRequest> {
  const snap = db.snapshot()
  return new Map([...snap.pullRequests, ...snap.reviewPullRequests].map((pr) => [pr.key, pr]))
}

/** Reads these pull requests again and saves them where they are listed. One that has closed leaves the lists. */
async function readPulls(db: DashboardDb, keys: string[], signal: AbortSignal): Promise<Map<string, PullReading>> {
  assertGraphql()
  if (signal.aborted) throw new SyncCancelled()
  const found = new Map<string, PullReading>()
  const listed = listedPulls(db)
  const selected = new Set(db.watchedRepos())
  const wanted = keys.filter((key) => listed.has(key) || selected.has(pullKeyRepo(key) ?? ''))
  for (const key of keys) if (!wanted.includes(key)) found.set(key, 'gone')
  if (wanted.length === 0) return found
  note(wanted.length === 1 ? `Refreshing ${wanted[0]?.slice(wanted[0].lastIndexOf('#'))}` : `Refreshing ${wanted.length} pull requests`)
  try {
    const token = loadGithubToken()
    const viewerState = await viewerFor(token)
    const ids = new Map(wanted.flatMap((key) => (listed.has(key) ? [[key, listed.get(key)!.id]] : [])))
    const unlisted = wanted
      .filter((key) => !listed.has(key))
      .map((key) => ({ repo: pullKeyRepo(key) ?? '', number: Number(key.slice(key.lastIndexOf('#') + 1)) }))
    if (unlisted.length > 0) for (const [key, id] of await fetchPullIds(token, unlisted)) ids.set(key, id)
    const loaded = await fetchPulls(token, [...ids.values()])
    const rules = await rulesFor(db, token, [...new Set(wanted.map((key) => pullKeyRepo(key) ?? ''))], false, (message) => {
      note(message)
    })
    const viewer = viewerState.login || db.snapshot().viewer || ''
    const links = db.linearLinks()
    const local = db.localResolutions()
    const closed = new Set<string>()
    const read = new Map<string, PullRequest>()
    for (const [key, id] of ids) {
      const current = listed.get(key)
      const pull = loaded.get(id)
      if (!pull) continue
      if (!pull.open) {
        closed.add(key)
        found.set(key, 'gone')
        continue
      }
      const mapped = mapOne(current, pull, viewer, viewerState.teams, rules.get(pullKeyRepo(key) ?? ''), local)
      read.set(key, mergeLinkedIssues(current ? keepLinear(current, mapped) : mapped, links.get(key) ?? []))
      // GitHub can answer with an older copy than the one already here, and works out the merge state only once asked.
      const settled = mapped.updatedAt >= (current?.updatedAt ?? '') && mapped.mergeable !== 'UNKNOWN' && mapped.mergeStateStatus !== 'UNKNOWN'
      found.set(key, { updatedAt: mapped.updatedAt, settled })
    }
    const linearKey = process.env.LINEAR_API_KEY
    if (linearKey && read.size > 0) {
      try {
        await enrichLinearProjects([...read.values()], linearKey)
      } catch {
        // Keep the GitHub copy of the issue link.
      }
    }
    db.changePulls((list, name) => {
      const here = new Set(list.map((pr) => pr.key))
      const added = [...read.values()].filter((pr) => !listed.has(pr.key) && !here.has(pr.key) && listFor(pr.author, viewer) === name)
      const kept = list
        .filter((pr) => !closed.has(pr.key))
        .map((pr) => {
          const next = read.get(pr.key)
          return next && next.updatedAt >= pr.updatedAt ? next : pr
        })
      return [...kept, ...added]
    }, viewer)
    if (closed.size > 0) await resolveDepartures(db, token)
    return found
  } catch (error) {
    if (cancelled(error, signal)) throw new SyncCancelled()
    throw error
  }
}

function mapOne(
  current: PullRequest | undefined,
  loaded: LoadedPull,
  viewer: string,
  teams: string[],
  rule: RepoRules | undefined,
  local: LocalResolutions,
): PullRequest {
  const mapped = mapPullRequest(loaded.pull, {
    viewer,
    // Your own team being asked to review your pull request does not ask you.
    teams: loaded.pull.author?.login === viewer ? [] : teams,
    requiredNames: rule?.checks ?? current?.requiredCheckNames ?? [],
    requiredApprovals: rule?.requiredApprovals ?? current?.requiredApprovals ?? 0,
    dismissStale: rule?.dismissStale ?? current?.dismissStale ?? false,
    pathReviews: rule?.pathReviews,
    committedAt: loaded.committedAt,
    checks: loaded.checks,
    suites: loaded.suites,
    behindBy: loaded.behindBy,
    local,
  })
  return loaded.cursor ? { ...mapped, checkCursor: loaded.cursor } : mapped
}

function applyRememberedLinks(db: DashboardDb, pullRequests: PullRequest[]): void {
  const links = db.linearLinks()
  if (links.size === 0) return
  for (const pr of pullRequests) {
    const merged = mergeLinkedIssues(pr, links.get(pr.key) ?? [])
    if (merged !== pr) pr.linearIssues = merged.linearIssues
  }
}

function keepLinear(previous: PullRequest, next: PullRequest): PullRequest {
  const prior = new Map(previous.linearIssues.map((issue) => [issue.identifier.toUpperCase(), issue]))
  return {
    ...next,
    linearIssues: next.linearIssues.map((issue) => {
      const old = prior.get(issue.identifier.toUpperCase())
      if (!old) return issue
      return { ...old, title: issue.title ?? old.title, url: issue.url ?? old.url }
    }),
  }
}
