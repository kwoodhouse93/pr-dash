import { GRAPHQL_PAUSE_BELOW } from '../shared/budget.ts'
import {
  checksLive,
  countedWorkflow,
  followTrail,
  LIST_PAGE,
  type ListedChange,
  listedMoved,
  listFollowed,
  listFor,
  rawChecks,
  type RestCheckRun,
  type RestStatus,
  restartTrail,
  runIdOf,
  stateMoved,
  type Trail,
  WIDE_PAGE,
  withChecks,
} from '../shared/probe.ts'
import type { ListName, PullRequest } from '../shared/types.ts'
import { createBehindWatch } from './behind-watch.ts'
import type { PullChange } from './change-tracker.ts'
import type { DashboardDb } from './db.ts'
import { eachBatch, graphqlStatus } from './github-client.ts'
import { createProber, fetchPullStates, ProbeDenied, ProbeRefused } from './github-probe.ts'
import { withRequestSignal } from './request-signal.ts'

/** How often GitHub is asked whether anything changed. */
export const PROBE_MS = 10_000
/** A look that takes longer than this is given up, so one stuck request cannot hold up the next look. */
const PROBE_TIMEOUT_MS = 30_000
/** How often the state of every listed pull request is compared, for what the probes cannot see. */
export const SWEEP_MS = 2 * 60_000
/** Pull requests whose checks are watched at once, the most recently changed first. */
const WATCHED_CHECKS = 25
/** How long checks are watched after a push, a new workflow run, or the last one finishing. */
const WATCH_AFTER_MS = 2 * 60_000
/** The same difference is reported again after this long, should the read that followed not have settled it. */
const REPORT_AGAIN_MS = 5 * 60_000
/** Workflow runs whose names are remembered. The oldest go first, and come back with the next full read. */
const WORKFLOWS_KEPT = 5_000
/** A list is no longer called live when GitHub has not answered for this long. */
const LIVE_FOR_MS = 60_000

type Run = { id: number; sha: string; workflow: string | null }
type RestRun = { id: number; head_sha: string; name: string | null; event: string }
type SeenChecks = { runs: RestCheckRun[] | null; statuses: RestStatus[] }

const pickList = (body: unknown): ListedChange[] =>
  (body as { number: number; updated_at: string; state: string; user: { login: string } | null }[]).map((pr) => ({
    number: pr.number,
    updatedAt: pr.updated_at,
    open: pr.state === 'open',
    author: pr.user?.login ?? null,
  }))

const pickRun = (body: unknown): Run => {
  const run = body as RestRun
  return { id: run.id, sha: run.head_sha, workflow: countedWorkflow(run) }
}

const pickRuns = (body: unknown): Run[] => (body as { workflow_runs: RestRun[] }).workflow_runs.map(pickRun)

const pickChecks = (body: unknown): RestCheckRun[] | null => {
  const page = body as { total_count: number; check_runs: RestCheckRun[] }
  // Part of the checks would read as the rest having gone.
  if (page.total_count > page.check_runs.length) return null
  return page.check_runs.map(({ name, status, conclusion, details_url, started_at, completed_at, output }) => ({
    name,
    status,
    conclusion,
    details_url,
    started_at,
    completed_at,
    output: { title: output?.title ?? null },
  }))
}

const pickStatuses = (body: unknown): RestStatus[] =>
  (body as { statuses: RestStatus[] }).statuses.map(({ context, state, target_url, created_at }) => ({ context, state, target_url, created_at }))

/**
 * Notices changes on GitHub soon after they happen, and passes them to `note`. Every few seconds it asks each
 * repository for its latest changes and workflow runs, and watches the checks of pull requests that have some running.
 * Those checks are saved as they are read. Anything else is read in full by whoever takes the note.
 * The rules for what counts as a change are in `shared/probe.ts`.
 */
export function startChangeProbes(db: DashboardDb, note: (change: PullChange) => void) {
  const prober = createProber()
  const behindWatch = createBehindWatch(prober)
  const trails = new Map<string, Trail>()
  /** The workflow of each run, or null for one that is not among a pull request's checks. */
  const workflows = new Map<number, string | null>()
  let seenRuns = new Set<number>()
  /** When a workflow run was first seen on each commit. It can be seen before the pull request's new head is. */
  const startedOn = new Map<string, number>()
  const heads = new Map<string, string>()
  /** Until when each pull request's checks are watched. */
  const watched = new Map<string, number>()
  const reported = new Map<string, { what: string; at: number }>()
  let answeredAt = 0
  let refusedUntil = 0
  let sweptAt = 0
  let sweeping = false
  let comparing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  /** The lists whose every change since they were last read in full has been, or will be, noticed here. */
  function followed(): ListName[] {
    const repos = db.watchedSince()
    if (repos.size === 0 || Date.now() - answeredAt > LIVE_FOR_MS) return []
    const starts: string[] = []
    for (const [repo, addedAt] of repos) {
      const trail = trails.get(repo)
      if (!trail) return []
      starts.push(trail.since, addedAt)
    }
    const stamps = db.syncedAt()
    return (['mine', 'review'] as const).filter((list) => listFollowed(stamps[list], starts))
  }

  /** The followed lists whose changes can also be read, which the GitHub budget can prevent. */
  function live(): ListName[] {
    return graphqlStatus(GRAPHQL_PAUSE_BELOW).paused ? [] : followed()
  }

  function report(key: string, what: string, atLeast?: string) {
    const last = reported.get(key)
    if (last?.what === what && Date.now() - last.at < REPORT_AGAIN_MS) return
    reported.set(key, { what, at: Date.now() })
    note({ key, atLeast })
  }

  function saved(lists: ListName[]): Map<string, PullRequest> {
    const snap = db.snapshot()
    const all = [...(lists.includes('mine') ? snap.pullRequests : []), ...(lists.includes('review') ? snap.reviewPullRequests : [])]
    return new Map(all.map((pr) => [pr.key, pr]))
  }

  async function readList(repo: string): Promise<ListedChange[]> {
    const path = (size: number) => `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${size}`
    const last = trails.get(repo) ?? null
    const page = await prober.read(path(LIST_PAGE), pickList)
    const trail = followTrail(last, page, LIST_PAGE)
    if (trail) {
      trails.set(repo, trail)
      return page
    }
    const wide = await prober.read(path(WIDE_PAGE), pickList)
    trails.set(repo, followTrail(last, wide, WIDE_PAGE) ?? restartTrail(wide))
    return wide
  }

  async function probeRepo(repo: string, changes: Map<string, ListedChange>, runs: Run[]) {
    const denied = <T>(error: unknown, otherwise: T): T => {
      if (error instanceof ProbeDenied) return otherwise
      throw error
    }
    const [list, recent] = await Promise.all([
      readList(repo).catch((error: unknown) => {
        // A repository that can no longer be read must not stop the rest from being followed.
        const none = denied<ListedChange[]>(error, [])
        trails.set(repo, { seen: '', since: '' })
        return none
      }),
      prober.read(`/repos/${repo}/actions/runs?per_page=30&exclude_pull_requests=true`, pickRuns).catch((error: unknown) => denied<Run[]>(error, [])),
    ])
    for (const change of list) changes.set(`${repo}#${change.number}`, change)
    runs.push(...recent)
  }

  async function watchChecks(pulls: PullRequest[]): Promise<Map<string, SeenChecks>> {
    const found = new Map<string, SeenChecks>()
    await eachBatch(pulls, 1, 4, async ([pr]) => {
      if (!pr) return
      const commit = `/repos/${pr.repo}/commits/${pr.headOid}`
      try {
        const [runs, statuses] = await Promise.all([
          prober.read(`${commit}/check-runs?per_page=100`, pickChecks),
          prober.read(`${commit}/status?per_page=100`, pickStatuses),
        ])
        found.set(`${pr.key} ${pr.headOid}`, { runs, statuses })
        for (const id of new Set(runs?.map((run) => runIdOf(run.details_url)))) {
          if (id == null || workflows.has(id)) continue
          workflows.set(id, (await prober.read(`/repos/${pr.repo}/actions/runs/${id}`, pickRun)).workflow)
        }
      } catch (error) {
        // A commit can go while it is being asked about. The push that replaced it is noticed on its own.
        if (!(error instanceof ProbeDenied)) throw error
      }
    })
    return found
  }

  async function probe() {
    const repos = db.watchedRepos()
    const changes = new Map<string, ListedChange>()
    const runs: Run[] = []
    await eachBatch(repos, 1, 4, async ([repo]) => {
      if (repo) await probeRepo(repo, changes, runs)
    })
    for (const repo of trails.keys()) if (!repos.includes(repo)) trails.delete(repo)
    answeredAt = Date.now()

    const now = Date.now()
    noteRuns(runs, now)
    const lists = followed()
    if (lists.length === 0) return
    const pulls = saved(lists)
    const viewer = db.viewer()
    for (const [key, change] of changes) {
      const pr = pulls.get(key)
      if (!pr && !lists.includes(listFor(change.author, viewer))) continue
      if (listedMoved(change, pr)) report(key, `updated ${change.updatedAt} ${change.open}`, change.updatedAt)
    }

    const hot: PullRequest[] = []
    for (const pr of pulls.values()) {
      if (!pr.headOid) continue
      for (const check of pr.checks) if (check.workflowRunId != null && check.workflowName) workflows.set(check.workflowRunId, check.workflowName)
      const watch = `${pr.key} ${pr.headOid}`
      const pushed = heads.has(pr.key) && heads.get(pr.key) !== pr.headOid
      heads.set(pr.key, pr.headOid)
      if (pushed || startedOn.has(pr.headOid) || checksLive(pr, now)) watched.set(watch, now + WATCH_AFTER_MS)
      if ((watched.get(watch) ?? 0) > now) hot.push(pr)
    }
    for (const [key, until] of watched) if (until <= now) watched.delete(key)
    for (const [key, last] of reported) if (now - last.at > REPORT_AGAIN_MS) reported.delete(key)
    hot.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    const [checks] = await Promise.all([watchChecks(hot.slice(0, WATCHED_CHECKS)), behindWatch.readTips([...pulls.values()])])
    saveChecks(checks, lists)
    prober.sweep()
  }

  function noteRuns(runs: Run[], now: number) {
    for (const run of runs) {
      workflows.set(run.id, run.workflow)
      if (!seenRuns.has(run.id)) startedOn.set(run.sha, now)
    }
    // A run that leaves the page does not come back to it, since the newest are first.
    seenRuns = new Set(runs.map((run) => run.id))
    for (const [sha, at] of startedOn) if (now - at > WATCH_AFTER_MS) startedOn.delete(sha)
    for (const id of workflows.keys()) {
      if (workflows.size <= WORKFLOWS_KEPT) break
      workflows.delete(id)
    }
  }

  function saveChecks(found: Map<string, SeenChecks>, lists: ListName[]) {
    const now = Date.now()
    const changed = new Map<string, PullRequest>()
    // Read again rather than carried over the wait, so nothing saved meanwhile is undone.
    for (const pr of saved(lists).values()) {
      const seen = found.get(`${pr.key} ${pr.headOid}`)
      if (!seen?.runs) continue
      const raw = rawChecks(seen.runs, seen.statuses, workflows)
      if (!raw) {
        const unnamed = seen.runs.map((run) => runIdOf(run.details_url)).filter((id) => id != null && !workflows.has(id))
        report(pr.key, `runs ${unnamed.join()}`)
        continue
      }
      const next = withChecks(pr, raw, now)
      if (!next) continue
      changed.set(pr.key, next.pull)
      if (next.turned) note({ key: pr.key })
    }
    if (changed.size > 0) db.changePulls((list) => list.map((pr) => changed.get(pr.key) ?? pr))
  }

  /** Compares every followed pull request with its state on GitHub. */
  async function sweep() {
    const lists = followed()
    const states = await fetchPullStates([...saved(lists).values()].map((pr) => pr.id))
    const byId = new Map(states.map((state) => [state.id, state]))
    const now = Date.now()
    for (const pr of saved(lists).values()) {
      const state = byId.get(pr.id)
      if (!state) continue
      const what = stateMoved(pr, state, (watched.get(`${pr.key} ${pr.headOid}`) ?? 0) > now)
      if (what) report(pr.key, what, state.updatedAt)
    }
  }

  function sweepBeside() {
    if (sweeping || Date.now() - sweptAt < SWEEP_MS || live().length === 0) return
    sweeping = true
    sweptAt = Date.now()
    void sweep()
      .catch(() => undefined)
      .finally(() => {
        sweeping = false
      })
  }

  /** Marks the pull requests whose base branch has moved on without them. */
  async function compareBases() {
    const lists = followed()
    const behind = await behindWatch.compare([...saved(lists).values()])
    if (behind.size === 0) return
    db.changePulls((list) => list.map((pr) => (pr.headOid && behind.get(pr.key) === pr.headOid ? { ...pr, behind: true } : pr)))
  }

  function compareBeside() {
    if (comparing || live().length === 0) return
    comparing = true
    void compareBases()
      .catch(() => undefined)
      .finally(() => {
        comparing = false
      })
  }

  async function tick() {
    const began = Date.now()
    try {
      if (began >= refusedUntil && db.watchedRepos().length > 0) {
        await withRequestSignal(AbortSignal.timeout(PROBE_TIMEOUT_MS), probe)
        sweepBeside()
        compareBeside()
      }
    } catch (error) {
      if (error instanceof ProbeRefused) refusedUntil = Date.now() + error.waitMs
    }
    if (stopped) return
    db.setLive(live())
    timer = setTimeout(() => void tick(), Math.max(1_000, PROBE_MS - (Date.now() - began)))
  }
  void tick()

  return {
    live,
    stop() {
      stopped = true
      clearTimeout(timer)
      db.setLive([])
    },
  }
}
