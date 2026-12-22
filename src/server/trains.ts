import {
  type BranchView,
  type CommitInfo,
  deploySteps,
  formatTrainSource,
  type HoldChange,
  type JobInfo,
  nextCut,
  parseTrainConfig,
  sameLocalDay,
  pullNumberOf,
  runStage,
  SHIPPING_WINDOW_MS,
  type ShipPlace,
  shipStatus,
  type ShipRow,
  type TrainConfig,
  type TrainCut,
  type TrainHold,
  type TrainLine,
  type TrainRepoConfig,
  type TrainRun,
  type TrainSource,
  type TrainsSnapshot,
  todaySlots,
  trainPulls,
  type VerifyResult,
  verifyJobs,
} from '../shared/trains.ts'
import type { DashboardDb } from './db.ts'
import { messageFrom } from './github-client.ts'
import type { KeptTrains } from './kept-trains.ts'

/** A read this recent is answered again rather than asking GitHub. Pages ask every half a minute or so, and every ten seconds while a train deploys. */
const FRESH_MS = 20_000
const DEPLOYING_FRESH_MS = 8_000
/** A hold workflow usually takes well under this, so one that has not changed the hold by then has probably failed. */
const HOLD_LATE_MS = 90_000
/** How long a hold that never changed, or a cut that started no train, is still spoken of. */
const FORGET_MS = 10 * 60_000
/** How many pull requests up a stack a merged pull request is followed. */
const STACK_DEPTH = 5

/** How many unshipped commits are checked, newest first, for the newest one that passed staging checks. */
const VERIFY_WALK = 10
/** Conditional reads are remembered by path. Paths for commits change as work lands, so the oldest are let go. */
const REMEMBERED_PATHS = 600

type WorkflowRun = {
  id: number
  head_branch: string | null
  head_sha: string
  status: string
  conclusion: string | null
  html_url: string
  run_started_at?: string | null
  created_at: string
  updated_at: string
}

type PullInfo = { number: number; merged_at: string | null; merge_commit_sha: string | null; base: { ref: string } }

type PendingDeployment = { environment: { id: number; name: string }; current_user_can_approve: boolean }

type MergedPull = { base: string; mergeSha: string | null }

type Compare = { commits: CommitInfo[]; total_commits: number }

/** What the trains need from the dashboard's database: where the config is, and your merged pull requests. */
type TrainsDb = Pick<DashboardDb, 'trainSource' | 'setTrainSource'> & { snapshot(): Pick<ReturnType<DashboardDb['snapshot']>, 'departed'> }

type Deps = {
  db: TrainsDb
  token: () => string
  /** Where the last good read is kept. Without it nothing is. */
  keep?: KeptTrains
  fetch?: typeof fetch
  now?: () => number
}

export type Trains = {
  /** The trains as last read, read again when that is more than a few seconds old. */
  read(): Promise<TrainsSnapshot>
  /** The last good read, however old, without asking GitHub. Null when there is none for the config that is set. */
  kept(): TrainsSnapshot | null
  /** Saves where the config is kept, after reading it once to check it. Null clears it. */
  setSource(source: TrainSource | null): Promise<TrainsSnapshot>
  /** Approves or rejects every environment of a waiting train that you may review. */
  approve(repo: string, runId: number, decision: 'approved' | 'rejected', comment: string): Promise<TrainsSnapshot>
  /** Runs the repository's hold workflow to set or lift a hold. Until the workflow has run, the line says the change is asked for. */
  hold(repo: string, action: 'set' | 'release', reason: string): Promise<TrainsSnapshot>
  /** Runs the repository's cut workflow for a train between slots. Until one is under way, the line says how the cut is going. */
  cut(repo: string): Promise<TrainsSnapshot>
  /** Runs the failed jobs of the newest commit's staging run again. An older commit's could put older code back on staging, so it is refused. */
  rerun(repo: string, runId: number): Promise<TrainsSnapshot>
}

/** A repository of which nothing is known. */
function blankLine(repo: string, name: string): TrainLine {
  return {
    repo,
    name,
    live: null,
    current: null,
    next: null,
    recent: [],
    hold: null,
    nextCut: null,
    unshipped: null,
    day: null,
    holdUrl: null,
    holdChange: null,
    cutUrl: null,
    cut: null,
    rerunId: null,
    error: null,
  }
}

export function createTrains({ db, token, keep, fetch: fetcher = fetch, now = Date.now }: Deps): Trains {
  // GitHub does not count a conditional read that comes back unchanged against the rate limit, so every read sends
  // the tag of the answer it last had.
  const remembered = new Map<string, { etag: string; body: unknown }>()
  // Staging checks that passed stay passed. A failure is asked again, since a rerun can pass.
  const passedVerify = new Map<string, VerifyResult>()
  // A merged pull request keeps its base and merge commit.
  const mergedPulls = new Map<string, MergedPull>()
  // Holds asked for here and not yet seen in GitHub, by repository.
  const holdChanges = new Map<string, { action: HoldChange['action']; at: number }>()
  // Trains asked for here and not yet under way, by repository. `done` once the cut workflow has finished.
  const cuts = new Map<string, { runId: number; url: string; at: number; done: boolean }>()
  let configured: TrainRepoConfig[] = []
  let last: { at: number; snapshot: TrainsSnapshot } | null = null
  let running: Promise<TrainsSnapshot> | null = null

  async function get<T>(path: string): Promise<T | null> {
    const known = remembered.get(path)
    const response = await fetcher(`https://api.github.com${path}`, {
      headers: {
        Authorization: `Bearer ${token()}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'pr-dash',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(known ? { 'If-None-Match': known.etag } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 304 && known) {
      remembered.delete(path)
      remembered.set(path, known)
      return known.body as T
    }
    if (response.status === 404) return null
    const text = await response.text()
    if (!response.ok) throw new Error(messageFrom(text, response.status))
    const body = JSON.parse(text) as T
    const etag = response.headers.get('ETag')
    if (etag) {
      remembered.set(path, { etag, body })
      if (remembered.size > REMEMBERED_PATHS) remembered.delete(remembered.keys().next().value!)
    }
    return body
  }

  async function readConfig(source: TrainSource): Promise<TrainConfig> {
    const file = await get<{ content?: string; encoding?: string }>(
      `/repos/${source.repo}/contents/${source.path.split('/').map(encodeURIComponent).join('/')}`,
    )
    if (!file?.content) throw new Error(`GitHub did not return ${formatTrainSource(source)}. Check the path and that this token can read it.`)
    return parseTrainConfig(Buffer.from(file.content, 'base64').toString('utf8'))
  }

  async function verifyRun(repo: TrainRepoConfig, workflow: string, sha: string): Promise<WorkflowRun | null> {
    const runs = await get<{ workflow_runs: WorkflowRun[] }>(`${workflowPath(repo, workflow)}/runs?head_sha=${sha}&per_page=5`)
    return runs?.workflow_runs[0] ?? null
  }

  async function verifyOf(repo: TrainRepoConfig, sha: string): Promise<VerifyResult> {
    if (!repo.verify) return { state: 'passed', reason: null, job: null, url: null, since: null }
    const passed = passedVerify.get(sha)
    if (passed) return passed
    const run = await verifyRun(repo, repo.verify.workflow, sha)
    if (!run) return { state: 'running', reason: `${repo.verify.workflow} has not started`, job: repo.verify.workflow, url: null, since: null }
    const since = run.run_started_at ?? run.created_at
    let result: VerifyResult
    if (repo.verify.jobs.length === 0) {
      if (run.status !== 'completed')
        result = { state: 'running', reason: `${repo.verify.workflow} is running`, job: repo.verify.workflow, url: run.html_url, since }
      else if (run.conclusion === 'success') result = { state: 'passed', reason: null, job: null, url: run.html_url, since }
      else
        result = {
          state: 'failed',
          reason: `${repo.verify.workflow} ${run.conclusion ?? 'failed'}`,
          job: repo.verify.workflow,
          url: run.html_url,
          since,
        }
    } else {
      const jobs = await get<{ jobs: JobInfo[] }>(`/repos/${repo.repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)
      const verdict = verifyJobs(jobs?.jobs ?? [], repo.verify.jobs)
      result = { ...verdict, url: verdict.url ?? run.html_url, since }
    }
    if (result.state === 'passed') passedVerify.set(sha, result)
    return result
  }

  async function pendingOf(repo: TrainRepoConfig, runId: number): Promise<PendingDeployment[]> {
    return (await get<PendingDeployment[]>(`/repos/${repo.repo}/actions/runs/${runId}/pending_deployments`)) ?? []
  }

  function compareOf(repo: TrainRepoConfig): Promise<Compare | null> {
    const branch = (name: string) => name.split('/').map(encodeURIComponent).join('/')
    return get<Compare>(`/repos/${repo.repo}/compare/${branch(repo.prodBranch)}...${branch(repo.defaultBranch)}`)
  }

  /**
   * The staging run that can be run again: the newest commit's, once all of it has finished and it failed. GitHub
   * lists the oldest commits first and stops at 250, so past that the newest one is not known.
   */
  async function rerunOf(repo: TrainRepoConfig, compare: Compare | null): Promise<number | null> {
    const newest = compare?.commits.at(-1)
    if (!repo.verify || !compare || !newest || compare.commits.length < compare.total_commits) return null
    const result = await verifyOf(repo, newest.sha)
    if (result.state !== 'failed') return null
    const run = await verifyRun(repo, repo.verify.workflow, newest.sha)
    return run?.status === 'completed' ? run.id : null
  }

  /** Asks GitHub to do something, and gives its answer when it has one. A refusal comes back as GitHub's own message. */
  async function send<T>(path: string, body: unknown): Promise<T | null> {
    const response = await fetcher(`https://api.github.com${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token()}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'pr-dash',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(messageFrom(text, response.status))
    return text ? (JSON.parse(text) as T) : null
  }

  function workflowPath(repo: TrainRepoConfig, workflow: string): string {
    return `/repos/${repo.repo}/actions/workflows/${encodeURIComponent(workflow)}`
  }

  function workflowUrl(repo: TrainRepoConfig, workflow: string | null): string | null {
    return workflow ? `https://github.com/${repo.repo}/actions/workflows/${encodeURIComponent(workflow)}` : null
  }

  /** A repository from the config as it is now, so an action never reaches one the config no longer names. */
  async function repoOf(name: string): Promise<TrainRepoConfig> {
    const source = db.trainSource()
    if (!source) throw new Error('No release trains are set up.')
    const repo = (await readConfig(source)).repos.find((item) => item.repo === name)
    if (!repo) throw new Error(`${name} is not in the train config.`)
    return repo
  }

  async function afterAction(): Promise<TrainsSnapshot> {
    await running?.catch(() => undefined)
    last = null
    return read()
  }

  async function readHold(repo: TrainRepoConfig): Promise<TrainHold | null> {
    const variable = await get<{ value: string }>(`/repos/${repo.repo}/actions/variables/${encodeURIComponent(repo.holdVariable)}`)
    if (!variable) return null
    try {
      const hold = JSON.parse(variable.value) as Partial<TrainHold>
      return { by: hold.by ?? 'someone', reason: hold.reason ?? '', at: hold.at || null }
    } catch {
      return { by: 'someone', reason: variable.value, at: null }
    }
  }

  function isSettled(repo: TrainRepoConfig, hold: TrainHold | null): boolean {
    const change = holdChanges.get(repo.repo)
    return change != null && (change.action === 'set') === (hold != null)
  }

  /** The change asked for, until GitHub shows it or it is too old to speak of. */
  function holdChangeOf(repo: TrainRepoConfig, hold: TrainHold | null): HoldChange | null {
    const change = holdChanges.get(repo.repo)
    if (!change) return null
    const waited = now() - change.at
    if (isSettled(repo, hold) || waited >= FORGET_MS) {
      holdChanges.delete(repo.repo)
      return null
    }
    return { action: change.action, at: new Date(change.at).toISOString(), late: waited >= HOLD_LATE_MS }
  }

  /** The cut workflow's run for a train asked for here, or null when none was. */
  async function cutRunOf(repo: TrainRepoConfig): Promise<WorkflowRun | null> {
    const asked = cuts.get(repo.repo)
    return asked ? get<WorkflowRun>(`/repos/${repo.repo}/actions/runs/${asked.runId}`) : null
  }

  /** How the cut asked for is going, until a train newer than it is under way or it is too old to speak of. */
  function cutOf(repo: TrainRepoConfig, run: WorkflowRun | null, trains: WorkflowRun[]): TrainCut | null {
    const asked = cuts.get(repo.repo)
    if (!asked) return null
    asked.done = run?.status === 'completed'
    const started = run != null && trains.some((train) => Date.parse(train.created_at) >= Date.parse(run.created_at))
    if (started || ((asked.done || !run) && now() - asked.at >= FORGET_MS)) {
      cuts.delete(repo.repo)
      return null
    }
    const state = !asked.done ? 'cutting' : run?.conclusion === 'success' ? 'none' : 'failed'
    return { state, at: new Date(asked.at).toISOString(), url: asked.url }
  }

  function isCutting(repo: TrainRepoConfig): boolean {
    return cuts.get(repo.repo)?.done === false
  }

  /** Reads only the holds that are changing and the cuts under way, so a page can ask every few seconds. Everything is read again once one is done. */
  async function checkAsked(snapshot: TrainsSnapshot): Promise<TrainsSnapshot> {
    const cutRuns = await Promise.all(configured.filter(isCutting).map(cutRunOf))
    if (cutRuns.some((run) => run?.status === 'completed')) return afterAction()
    const changing = configured.filter((repo) => holdChanges.has(repo.repo))
    const holds = new Map(await Promise.all(changing.map(async (repo) => [repo.repo, { repo, hold: await readHold(repo) }] as const)))
    if ([...holds.values()].some(({ repo, hold }) => isSettled(repo, hold))) return afterAction()
    return {
      ...snapshot,
      lines: snapshot.lines.map((line) => {
        const read = holds.get(line.repo)
        return read ? { ...line, holdChange: holdChangeOf(read.repo, read.hold) } : line
      }),
    }
  }

  async function readLine(repo: TrainRepoConfig, timezone: string): Promise<{ line: TrainLine; view: BranchView | null }> {
    const branch = (name: string) => name.split('/').map(encodeURIComponent).join('/')
    // Read before the trains, so a cut that has finished is never set against a list from before its train.
    const cutRun = await cutRunOf(repo)
    const [prod, runs, hold, compare] = await Promise.all([
      get<{ object: { sha: string } }>(`/repos/${repo.repo}/git/ref/heads/${branch(repo.prodBranch)}`),
      get<{ workflow_runs: WorkflowRun[] }>(`${workflowPath(repo, repo.releaseWorkflow)}/runs?per_page=10`),
      readHold(repo),
      compareOf(repo),
    ])
    const prodSha = prod?.object.sha ?? null
    const trains: TrainRun[] = (runs?.workflow_runs ?? []).map((run) => ({
      id: run.id,
      tag: run.head_branch ?? run.head_sha.slice(0, 7),
      sha: run.head_sha,
      url: run.html_url,
      stage: runStage(run),
      startedAt: run.run_started_at ?? run.created_at,
      updatedAt: run.updated_at,
    }))
    const live = trains.find((run) => run.sha === prodSha && run.stage === 'shipped')
    const open = trains.find((run) => run.stage === 'waiting' || run.stage === 'deploying')
    const unshipped = (compare?.commits ?? []).map((commit) => commit.sha)
    const trainAt = open ? unshipped.indexOf(open.sha) : -1
    const pending = open?.stage === 'waiting' ? await pendingOf(repo, open.id) : []
    const jobs = open?.stage === 'deploying' ? await get<{ jobs: JobInfo[] }>(`/repos/${repo.repo}/actions/runs/${open.id}/jobs?per_page=100`) : null

    const verify = new Map<string, VerifyResult>()
    let newestVerified: string | null = null
    for (const sha of [...unshipped].reverse().slice(0, VERIFY_WALK)) {
      if (unshipped.indexOf(sha) <= trainAt) break
      const result = await verifyOf(repo, sha)
      verify.set(sha, result)
      if (result.state === 'passed') {
        newestVerified = sha
        break
      }
    }

    // GitHub lists the oldest commits first, so in a list that was cut short the newest ones are missing.
    const complete = compare != null && compare.commits.length >= compare.total_commits
    const readyAt = newestVerified ? unshipped.indexOf(newestVerified) : trainAt

    const line: TrainLine = {
      repo: repo.repo,
      name: repo.name,
      live: prodSha ? { sha: prodSha, tag: live?.tag ?? null, at: live?.updatedAt ?? null } : null,
      current: open
        ? {
            ...open,
            pulls: trainAt === -1 ? [] : trainPulls((compare?.commits ?? []).slice(0, trainAt + 1)),
            steps: jobs ? deploySteps(jobs.jobs, repo.progress) : [],
            canApprove: pending.some((item) => item.current_user_can_approve),
          }
        : null,
      next: complete
        ? {
            ready: trainPulls(compare.commits.slice(trainAt + 1, readyAt + 1)),
            staging: trainPulls(compare.commits.slice(readyAt + 1)).map((pull) => ({ ...pull, check: verify.get(pull.sha) ?? null })),
          }
        : null,
      recent: trains.filter((run) => run !== open && run.stage !== 'waiting' && run.stage !== 'deploying').slice(0, 5),
      hold,
      nextCut: (() => {
        const at = nextCut(repo, timezone, now())
        return at == null ? null : new Date(at).toISOString()
      })(),
      unshipped: compare ? compare.total_commits : null,
      holdUrl: workflowUrl(repo, repo.holdWorkflow),
      holdChange: holdChangeOf(repo, hold),
      cutUrl: workflowUrl(repo, repo.cutWorkflow),
      cut: cutOf(repo, cutRun, runs?.workflow_runs ?? []),
      rerunId: await rerunOf(repo, compare),
      day: (() => {
        const slots = todaySlots(repo, timezone, now())
        if (slots.length === 0) return null
        return {
          slots: slots.map((at) => new Date(at).toISOString()),
          runs: trains
            .filter((run) => sameLocalDay(Date.parse(run.startedAt), now(), timezone))
            .map((run) => ({ tag: run.tag, stage: run.stage, at: run.startedAt })),
        }
      })(),
      error: prodSha ? null : `GitHub did not return the ${repo.prodBranch} branch of ${repo.repo}.`,
    }
    const view: BranchView | null = compare
      ? {
          unshipped,
          complete,
          pullOf: new Map(
            (compare.commits ?? []).flatMap((commit) => {
              const number = pullNumberOf(commit.commit.message)
              return number == null ? [] : [[commit.sha, number] as const]
            }),
          ),
          train: open && trainAt !== -1 ? { sha: open.sha, tag: open.tag, stage: open.stage === 'waiting' ? 'waiting' : 'deploying' } : null,
          newestVerified,
          verify,
        }
      : null
    return { line, view }
  }

  async function mergedPull(repo: string, number: number): Promise<MergedPull | null> {
    const key = `${repo}#${number}`
    const known = mergedPulls.get(key)
    if (known) return known
    const pull = await get<PullInfo>(`/repos/${repo}/pulls/${number}`)
    if (!pull?.merged_at) return null
    const merged = { base: pull.base.ref, mergeSha: pull.merge_commit_sha }
    mergedPulls.set(key, merged)
    return merged
  }

  /** The pull request whose branch `branch` is, most recently opened first. */
  async function pullFor(repo: string, branch: string): Promise<{ number: number; merged: boolean } | null> {
    const owner = repo.split('/')[0]
    const pulls = await get<PullInfo[]>(`/repos/${repo}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all&per_page=5`)
    const pull = pulls?.find((item) => item.merged_at) ?? pulls?.[0]
    return pull ? { number: pull.number, merged: pull.merged_at != null } : null
  }

  /**
   * Where a merged pull request is on its way to production. Its commit is found by the number in its title, then by
   * its merge commit, since a rebase merge or an edited title carries no number. One merged into another pull
   * request's branch goes where that one goes.
   */
  async function placeOf(config: TrainRepoConfig, view: BranchView, number: number, depth = 0): Promise<ShipPlace> {
    let commit = view.unshipped.find((sha) => view.pullOf.get(sha) === number) ?? null
    let onBranch: boolean | null = null
    if (!commit) {
      const pull = await mergedPull(config.repo, number)
      if (pull?.mergeSha && view.unshipped.includes(pull.mergeSha)) commit = pull.mergeSha
      else if (pull) onBranch = pull.base === config.defaultBranch
      if (pull && !commit && !onBranch) {
        const parent = depth < STACK_DEPTH ? await pullFor(config.repo, pull.base) : null
        if (parent && !parent.merged) return { ...shipStatus(null, false, view), detail: `It merged into #${parent.number}, which is not merged yet.` }
        if (parent) return placeOf(config, view, parent.number, depth + 1)
      }
    }
    if (commit && !view.verify.has(commit)) view.verify.set(commit, await verifyOf(config, commit))
    return shipStatus(commit, onBranch, view)
  }

  async function shipping(repos: Map<string, { config: TrainRepoConfig; view: BranchView | null }>): Promise<ShipRow[]> {
    const since = now() - SHIPPING_WINDOW_MS
    const merged = (db.snapshot().departed ?? []).filter(
      (pr) => pr.list === 'mine' && pr.outcome === 'merged' && Date.parse(pr.at) >= since && repos.has(pr.repo),
    )
    return Promise.all(
      merged.map(async (pr): Promise<ShipRow> => {
        const row = { key: pr.key, repo: pr.repo, number: pr.number, title: pr.title, url: pr.url, mergedAt: pr.at }
        const { config, view } = repos.get(pr.repo)!
        if (!view) return { ...row, status: 'unknown', train: null, detail: 'Its repository could not be read.', detailUrl: null, job: null, since: null }
        return { ...row, ...(await placeOf(config, view, pr.number)) }
      }),
    )
  }

  async function build(): Promise<TrainsSnapshot> {
    const source = db.trainSource()
    if (!source) return { source: null, lines: [], shipping: [], readAt: null, error: null }
    const readAt = new Date(now()).toISOString()
    let config: TrainConfig
    try {
      config = await readConfig(source)
    } catch (error) {
      return { source: formatTrainSource(source), lines: [], shipping: [], readAt, error: error instanceof Error ? error.message : String(error) }
    }
    configured = config.repos
    const read = await Promise.all(
      config.repos.map(async (repo) => {
        try {
          return { repo, ...(await readLine(repo, config.timezone)) }
        } catch (error) {
          const line = { ...blankLine(repo.repo, repo.name), error: error instanceof Error ? error.message : String(error) }
          return { repo, line, view: null }
        }
      }),
    )
    const byRepo = new Map(read.map((item) => [item.repo.repo, { config: item.repo, view: item.view }]))
    return { source: formatTrainSource(source), lines: read.map((item) => item.line), shipping: await shipping(byRepo), readAt, error: null }
  }

  function read(): Promise<TrainsSnapshot> {
    const fresh = last?.snapshot.lines.some((line) => line.current?.stage === 'deploying') ? DEPLOYING_FRESH_MS : FRESH_MS
    if (last && now() - last.at < fresh) return holdChanges.size > 0 || configured.some(isCutting) ? checkAsked(last.snapshot) : Promise.resolve(last.snapshot)
    running ??= build()
      .then((snapshot) => {
        last = { at: now(), snapshot }
        if (snapshot.source && !snapshot.error && snapshot.lines.every((line) => !line.error)) keep?.write(snapshot)
        return snapshot
      })
      .finally(() => {
        running = null
      })
    return running
  }

  function kept(): TrainsSnapshot | null {
    const source = db.trainSource()
    const before = source && keep?.read()
    if (!before || before.source !== formatTrainSource(source)) return null
    // An older version may have kept a line without everything this one shows.
    return { ...before, lines: before.lines.map((line) => ({ ...blankLine(line.repo, line.name), ...line })), kept: true }
  }

  return {
    read,
    kept,
    async approve(name, runId, decision, comment) {
      const repo = await repoOf(name)
      const pending = await pendingOf(repo, runId)
      if (pending.length === 0) throw new Error('This train is no longer waiting for approval.')
      const yours = pending.filter((item) => item.current_user_can_approve)
      if (yours.length === 0) throw new Error('GitHub says you cannot approve this train.')
      await send(`/repos/${repo.repo}/actions/runs/${runId}/pending_deployments`, {
        environment_ids: yours.map((item) => item.environment.id),
        state: decision,
        comment: comment.trim() || (decision === 'approved' ? 'Approved from pr-dash.' : 'Rejected from pr-dash.'),
      })
      return afterAction()
    },
    async hold(name, action, reason) {
      const repo = await repoOf(name)
      if (!repo.holdWorkflow) throw new Error(`The train config names no hold workflow for ${repo.name}.`)
      if (action === 'set' && !reason.trim()) throw new Error('Say why trains should stop.')
      await send(`${workflowPath(repo, repo.holdWorkflow)}/dispatches`, {
        ref: repo.defaultBranch,
        inputs: action === 'set' ? { action, reason: reason.trim() } : { action },
      })
      holdChanges.set(repo.repo, { action, at: now() })
      return afterAction()
    },
    async cut(name) {
      const repo = await repoOf(name)
      if (!repo.cutWorkflow) throw new Error(`The train config names no cut workflow for ${repo.name}.`)
      if (isCutting(repo)) throw new Error(`A train for ${repo.name} is already being cut.`)
      const hold = await readHold(repo)
      if (hold) throw new Error(`${repo.name} trains are held by ${hold.by}.`)
      const run = await send<{ workflow_run_id: number; html_url: string }>(`${workflowPath(repo, repo.cutWorkflow)}/dispatches`, {
        ref: repo.defaultBranch,
        inputs: { force: 'true' },
        return_run_details: true,
      })
      if (run) cuts.set(repo.repo, { runId: run.workflow_run_id, url: run.html_url, at: now(), done: false })
      return afterAction()
    },
    async rerun(name, runId) {
      const repo = await repoOf(name)
      if ((await rerunOf(repo, await compareOf(repo))) !== runId) {
        throw new Error(`Only the newest commit on ${repo.defaultBranch} can be run again, once its checks have failed.`)
      }
      await send(`/repos/${repo.repo}/actions/runs/${runId}/rerun-failed-jobs`, {})
      return afterAction()
    },
    async setSource(source) {
      if (source) await readConfig(source)
      db.setTrainSource(source)
      // A read already under way is for the old config, so it is let finish and then set aside.
      await running?.catch(() => undefined)
      last = null
      return read()
    },
  }
}
