import {
  type BranchView,
  type CommitInfo,
  deploySteps,
  formatTrainSource,
  type JobInfo,
  nextCut,
  parseTrainConfig,
  sameLocalDay,
  pullNumberOf,
  runStage,
  SHIPPING_WINDOW_MS,
  type ShipPlace,
  type TrainApproval,
  shipStatus,
  type ShipRow,
  type TrainConfig,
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

/** A read this recent is answered again rather than asking GitHub. Pages ask every half a minute or so, and every ten seconds while a train deploys. */
const FRESH_MS = 20_000
const DEPLOYING_FRESH_MS = 8_000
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

/** What the trains need from the dashboard's database: where the config is, and your merged pull requests. */
type TrainsDb = Pick<DashboardDb, 'trainSource' | 'setTrainSource'> & { snapshot(): Pick<ReturnType<DashboardDb['snapshot']>, 'departed'> }

type Deps = {
  db: TrainsDb
  token: () => string
  fetch?: typeof fetch
  now?: () => number
}

export type Trains = {
  /** The trains as last read, read again when that is more than a few seconds old. */
  read(): Promise<TrainsSnapshot>
  /** Saves where the config is kept, after reading it once to check it. Null clears it. */
  setSource(source: TrainSource | null): Promise<TrainsSnapshot>
  /** Approves or rejects every environment of a waiting train that you may review. */
  approve(repo: string, runId: number, decision: 'approved' | 'rejected', comment: string): Promise<TrainsSnapshot>
  /** Runs the repository's hold workflow to set or lift a hold. The hold shows once the workflow has run. */
  hold(repo: string, action: 'set' | 'release', reason: string): Promise<TrainsSnapshot>
  /** Runs the failed jobs of a staging run again. */
  rerun(repo: string, runId: number): Promise<TrainsSnapshot>
}

export function createTrains({ db, token, fetch: fetcher = fetch, now = Date.now }: Deps): Trains {
  // GitHub does not count a conditional read that comes back unchanged against the rate limit, so every read sends
  // the tag of the answer it last had.
  const remembered = new Map<string, { etag: string; body: unknown }>()
  // Staging checks that passed stay passed. A failure is asked again, since a rerun can pass.
  const passedVerify = new Map<string, VerifyResult>()
  // A merged pull request keeps its base and merge commit.
  const mergedPulls = new Map<string, MergedPull>()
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

  async function verifyOf(repo: TrainRepoConfig, sha: string): Promise<VerifyResult> {
    if (!repo.verify) return { state: 'passed', reason: null, job: null, runId: null, url: null, since: null }
    const passed = passedVerify.get(sha)
    if (passed) return passed
    const runs = await get<{ workflow_runs: WorkflowRun[] }>(
      `/repos/${repo.repo}/actions/workflows/${encodeURIComponent(repo.verify.workflow)}/runs?head_sha=${sha}&per_page=5`,
    )
    const run = runs?.workflow_runs[0]
    if (!run) return { state: 'running', reason: `${repo.verify.workflow} has not started`, job: repo.verify.workflow, runId: null, url: null, since: null }
    const since = run.run_started_at ?? run.created_at
    let result: VerifyResult
    if (repo.verify.jobs.length === 0) {
      if (run.status !== 'completed')
        result = { state: 'running', reason: `${repo.verify.workflow} is running`, job: repo.verify.workflow, runId: run.id, url: run.html_url, since }
      else if (run.conclusion === 'success') result = { state: 'passed', reason: null, job: null, runId: run.id, url: run.html_url, since }
      else
        result = {
          state: 'failed',
          reason: `${repo.verify.workflow} ${run.conclusion ?? 'failed'}`,
          job: repo.verify.workflow,
          runId: run.id,
          url: run.html_url,
          since,
        }
    } else {
      const jobs = await get<{ jobs: JobInfo[] }>(`/repos/${repo.repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)
      const verdict = verifyJobs(jobs?.jobs ?? [], repo.verify.jobs)
      result = { ...verdict, runId: run.id, url: verdict.url ?? run.html_url, since }
    }
    if (result.state === 'passed') passedVerify.set(sha, result)
    return result
  }

  async function pendingOf(repo: TrainRepoConfig, runId: number): Promise<PendingDeployment[]> {
    return (await get<PendingDeployment[]>(`/repos/${repo.repo}/actions/runs/${runId}/pending_deployments`)) ?? []
  }

  async function approvalOf(repo: TrainRepoConfig, runId: number): Promise<TrainApproval> {
    const pending = await pendingOf(repo, runId)
    return { environments: pending.map((item) => item.environment.name), canApprove: pending.some((item) => item.current_user_can_approve) }
  }

  /** Asks GitHub to do something. A refusal comes back as GitHub's own message. */
  async function send(path: string, body: unknown): Promise<void> {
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
    if (!response.ok) throw new Error(messageFrom(await response.text(), response.status))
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

  async function readLine(repo: TrainRepoConfig, timezone: string): Promise<{ line: TrainLine; view: BranchView | null }> {
    const branch = (name: string) => name.split('/').map(encodeURIComponent).join('/')
    const [prod, runs, hold, compare] = await Promise.all([
      get<{ object: { sha: string } }>(`/repos/${repo.repo}/git/ref/heads/${branch(repo.prodBranch)}`),
      get<{ workflow_runs: WorkflowRun[] }>(`/repos/${repo.repo}/actions/workflows/${encodeURIComponent(repo.releaseWorkflow)}/runs?per_page=10`),
      readHold(repo),
      get<{ commits: CommitInfo[]; total_commits: number }>(`/repos/${repo.repo}/compare/${branch(repo.prodBranch)}...${branch(repo.defaultBranch)}`),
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
    const approval = open?.stage === 'waiting' ? await approvalOf(repo, open.id) : null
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

    const line: TrainLine = {
      repo: repo.repo,
      name: repo.name,
      live: prodSha ? { sha: prodSha, tag: live?.tag ?? null, at: live?.updatedAt ?? null } : null,
      current: open
        ? {
            ...open,
            pulls: trainAt === -1 ? [] : trainPulls((compare?.commits ?? []).slice(0, trainAt + 1)),
            steps: jobs ? deploySteps(jobs.jobs, repo.progress) : [],
            approval,
          }
        : null,
      recent: trains.filter((run) => run !== open && run.stage !== 'waiting' && run.stage !== 'deploying').slice(0, 5),
      hold,
      nextCut: (() => {
        const at = nextCut(repo, timezone, now())
        return at == null ? null : new Date(at).toISOString()
      })(),
      unshipped: compare ? compare.total_commits : null,
      holdable: repo.holdWorkflow != null,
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
          complete: compare.commits.length >= compare.total_commits,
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
        if (!view)
          return { ...row, status: 'unknown', train: null, detail: 'Its repository could not be read.', detailUrl: null, job: null, runId: null, since: null }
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
    const read = await Promise.all(
      config.repos.map(async (repo) => {
        try {
          return { repo, ...(await readLine(repo, config.timezone)) }
        } catch (error) {
          const line: TrainLine = {
            repo: repo.repo,
            name: repo.name,
            live: null,
            current: null,
            recent: [],
            hold: null,
            nextCut: null,
            unshipped: null,
            day: null,
            holdable: false,
            error: error instanceof Error ? error.message : String(error),
          }
          return { repo, line, view: null }
        }
      }),
    )
    const byRepo = new Map(read.map((item) => [item.repo.repo, { config: item.repo, view: item.view }]))
    return { source: formatTrainSource(source), lines: read.map((item) => item.line), shipping: await shipping(byRepo), readAt, error: null }
  }

  function read(): Promise<TrainsSnapshot> {
    const fresh = last?.snapshot.lines.some((line) => line.current?.stage === 'deploying') ? DEPLOYING_FRESH_MS : FRESH_MS
    if (last && now() - last.at < fresh) return Promise.resolve(last.snapshot)
    running ??= build()
      .then((snapshot) => {
        last = { at: now(), snapshot }
        return snapshot
      })
      .finally(() => {
        running = null
      })
    return running
  }

  return {
    read,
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
      await send(`/repos/${repo.repo}/actions/workflows/${encodeURIComponent(repo.holdWorkflow)}/dispatches`, {
        ref: repo.defaultBranch,
        inputs: action === 'set' ? { action, reason: reason.trim() } : { action },
      })
      return afterAction()
    },
    async rerun(name, runId) {
      const repo = await repoOf(name)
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
