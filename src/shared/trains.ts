// Release trains: production moves only when a scheduled train is cut from verified commits on the default
// branch, approved and deployed. The dashboard reads the trains a team already runs in GitHub Actions, and can
// approve one, cut one early, hold them or run failed checks again. The train config is a JSON file in a repository the team keeps.

/** Where the train config is kept: a repository and the path of a JSON file in it. */
export type TrainSource = { repo: string; path: string }

export type TrainStepConfig = { title: string; job: string; step?: string }

export type TrainRepoConfig = {
  /** owner/name */
  repo: string
  name: string
  defaultBranch: string
  /** The branch that marks what is in production. */
  prodBranch: string
  /** Times of day trains are cut, as HH:MM in the config's time zone, on weekdays. */
  slots: string[]
  /** Slots that are skipped, as "Fri 16:00". */
  skip: string[]
  /** The workflow whose run says a commit is verified, and the jobs in it that must pass. All of it when no jobs are named. */
  verify: { workflow: string; jobs: string[] } | null
  /** The workflow each train runs as. */
  releaseWorkflow: string
  /** The Actions variable that holds a hold. */
  holdVariable: string
  /** The workflow that sets or lifts a hold, run with inputs `action` (set or release) and `reason`. No hold buttons without it. */
  holdWorkflow: string | null
  /** The workflow that cuts a train, run with the input `force` to cut one between slots. No cut button without it. */
  cutWorkflow: string | null
  /** The jobs, or steps of a job, that a deploy is shown as. Every job of the run when empty. */
  progress: TrainStepConfig[]
}

export type TrainConfig = { timezone: string; repos: TrainRepoConfig[] }

export type TrainHold = { by: string; reason: string; at: string | null }

/** How a train ended, or where it is. */
export type TrainStage = 'waiting' | 'deploying' | 'shipped' | 'stopped' | 'cancelled'

export type TrainRun = {
  id: number
  tag: string
  sha: string
  url: string
  stage: TrainStage
  startedAt: string
  updatedAt: string
}

export type TrainPull = { number: number | null; title: string; sha: string; author: string | null }

/** What goes out after the train under way, or next when there is none. Both newest first. */
export type NextTrain = {
  /** Up to the newest commit that passed staging checks. */
  ready: TrainPull[]
  /** Newer than that. They join `ready` if their checks pass before the train is cut. */
  staging: StagedPull[]
}

/** `check` is null when the commit's staging checks were not read. */
export type StagedPull = TrainPull & { check: VerifyResult | null }

export type DeployStepState = 'waiting' | 'running' | 'done' | 'skipped' | 'failed'

export type DeployStep = { title: string; state: DeployStepState; url: string | null; startedAt: string | null; finishedAt: string | null }

export type TrainLine = {
  repo: string
  name: string
  /** What production is on. The tag is missing when it was deployed by hand rather than by a train. */
  live: { sha: string; tag: string | null; at: string | null } | null
  current: CurrentTrain | null
  /** Null when the commits could not all be listed. */
  next: NextTrain | null
  /** Trains that have finished, newest first. */
  recent: TrainRun[]
  hold: TrainHold | null
  /** When the next scheduled train is cut, or null when the config has no slots. */
  nextCut: string | null
  /** Commits on the default branch that are not in production, or null when they could not be counted. */
  unshipped: number | null
  /** Today's scheduled cuts and the trains that started today, or null on a day with no slots. */
  day: TrainDay | null
  /** The page of the workflow that sets and lifts a hold, or null when the config names none and neither can be done here. */
  holdUrl: string | null
  /** A hold asked for here that GitHub has not yet set or lifted. */
  holdChange: HoldChange | null
  /** The page of the workflow that cuts a train, or null when the config names none and it cannot be done here. */
  cutUrl: string | null
  /** A train asked for here, until it is under way. */
  cut: TrainCut | null
  /** The staging run of the newest commit on the default branch, when it has finished and failed. It is the only one that can be run again. */
  rerunId: number | null
  error: string | null
}

/** The train waiting for approval or deploying. `canApprove` is whether GitHub says you may let it through. */
export type CurrentTrain = TrainRun & { pulls: TrainPull[]; steps: DeployStep[]; canApprove: boolean }

/** `late` once GitHub has had long enough that the hold workflow has probably failed. */
export type HoldChange = { action: 'set' | 'release'; at: string; late: boolean }

/** Where a cut asked for here has got to. `none` when the workflow finished and started no train; its run says why. */
export type TrainCut = { state: 'cutting' | 'none' | 'failed'; at: string; url: string }

export type TrainDay = {
  slots: string[]
  runs: { tag: string; stage: TrainStage; at: string }[]
}

/** Where a merged pull request is on its way to production. */
export type ShipStatus = 'verifying' | 'failed' | 'ready' | 'waiting' | 'deploying' | 'live' | 'unknown'

export type ShipRow = {
  key: string
  repo: string
  number: number
  title: string
  url: string
  mergedAt: string
  status: ShipStatus
  /** The train it is in, when it is in one. */
  train: string | null
  /** Why staging checks failed, or why its place is not known. */
  detail: string | null
  /** The staging check run or job to look at, when it has one. */
  detailUrl: string | null
  /** The staging job that is running or failed. */
  job: string | null
  /** When its staging checks started, while they run. */
  since: string | null
}

export type TrainsSnapshot = {
  /** The config's place as owner/repo/path, or null when none is set. */
  source: string | null
  lines: TrainLine[]
  /** Your pull requests merged in the last week into a repository with trains, newest first. */
  shipping: ShipRow[]
  readAt: string | null
  error: string | null
  /** Set on a read from before, shown until GitHub has been read again. */
  kept?: boolean
}

export const SHIPPING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/** `owner/repo/path/to/file.json`, as typed in Settings. */
export function parseTrainSource(raw: string): TrainSource {
  const parts = raw
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
  const [owner, name, ...rest] = parts
  const path = rest.join('/')
  if (!owner || !name || !path || parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error('Give the config as owner/repo/path/to/file.json.')
  }
  if (!path.endsWith('.json')) throw new Error('The train config is a .json file.')
  return { repo: `${owner}/${name}`, path }
}

export function formatTrainSource(source: TrainSource): string {
  return `${source.repo}/${source.path}`
}

type RawStep = { title?: unknown; job?: unknown; step?: unknown }
type RawRepo = {
  name?: unknown
  defaultBranch?: unknown
  prodBranch?: unknown
  slots?: unknown
  skip?: unknown
  verify?: { workflow?: unknown; jobs?: unknown }
  releaseWorkflow?: unknown
  holdVariable?: unknown
  holdWorkflow?: unknown
  cutWorkflow?: unknown
  progress?: unknown
}

const SLOT = /^([01]\d|2[0-3]):[0-5]\d$/

function text(value: unknown, field: string, repo: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`${repo} needs ${field} in the train config.`)
  return value
}

function texts(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item !== '') : []
}

/** Reads the train config, saying which field is missing when it cannot. Fields it does not use are ignored. */
export function parseTrainConfig(raw: string): TrainConfig {
  let body: { timezone?: unknown; repos?: unknown }
  try {
    body = JSON.parse(raw) as typeof body
  } catch {
    throw new Error('The train config is not valid JSON.')
  }
  if (!body || typeof body !== 'object' || !body.repos || typeof body.repos !== 'object' || Array.isArray(body.repos)) {
    throw new Error('The train config needs a "repos" object, keyed by owner/repo.')
  }
  const timezone = typeof body.timezone === 'string' && body.timezone ? body.timezone : 'UTC'
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone })
  } catch {
    throw new Error(`The train config's time zone "${timezone}" is not one this machine knows.`)
  }
  const repos = Object.entries(body.repos as Record<string, RawRepo>).map(([repo, entry]): TrainRepoConfig => {
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`"${repo}" in the train config is not owner/repo.`)
    const slots = texts(entry.slots)
    const bad = slots.find((slot) => !SLOT.test(slot))
    if (bad) throw new Error(`${repo} has a slot "${bad}" in the train config; slots are HH:MM.`)
    const workflow = entry.verify?.workflow
    return {
      repo,
      name: typeof entry.name === 'string' && entry.name ? entry.name : repo.split('/')[1]!,
      defaultBranch: text(entry.defaultBranch, 'defaultBranch', repo),
      prodBranch: text(entry.prodBranch, 'prodBranch', repo),
      slots: [...slots].sort(),
      skip: texts(entry.skip),
      verify: typeof workflow === 'string' && workflow ? { workflow, jobs: texts(entry.verify?.jobs) } : null,
      releaseWorkflow: text(entry.releaseWorkflow, 'releaseWorkflow', repo),
      holdVariable: typeof entry.holdVariable === 'string' && entry.holdVariable ? entry.holdVariable : 'RELEASE_HOLD',
      holdWorkflow: typeof entry.holdWorkflow === 'string' && entry.holdWorkflow ? entry.holdWorkflow : null,
      cutWorkflow: typeof entry.cutWorkflow === 'string' && entry.cutWorkflow ? entry.cutWorkflow : null,
      progress: (Array.isArray(entry.progress) ? (entry.progress as RawStep[]) : []).flatMap((step) =>
        typeof step?.title === 'string' && typeof step.job === 'string'
          ? [{ title: step.title, job: step.job, ...(typeof step.step === 'string' ? { step: step.step } : {}) }]
          : [],
      ),
    }
  })
  return { timezone, repos }
}

type LocalParts = { year: number; month: number; day: number; weekday: string; hour: number; minute: number }

function localParts(at: number, timezone: string): LocalParts {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  )
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: parts.weekday ?? '',
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  }
}

/** The instant a wall-clock time in `timezone` falls at. Checked twice, so a day that changes its clocks lands right. */
function zonedInstant(year: number, month: number, day: number, hour: number, minute: number, timezone: string): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  let guess = wall
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = localParts(guess, timezone)
    const seenWall = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute)
    guess += wall - seenWall
  }
  return guess
}

/** The slots on the day `offset` days from `now`, as instants, in order. None at a weekend. */
function slotsOn(repo: Pick<TrainRepoConfig, 'slots' | 'skip'>, timezone: string, now: number, offset: number): number[] {
  const today = localParts(now, timezone)
  // Noon keeps the date right whatever the clocks did that day.
  const noon = zonedInstant(today.year, today.month, today.day, 12, 0, timezone) + offset * 24 * 60 * 60 * 1000
  const day = localParts(noon, timezone)
  if (day.weekday === 'Sat' || day.weekday === 'Sun') return []
  return repo.slots
    .filter((slot) => !repo.skip.includes(`${day.weekday} ${slot}`))
    .map((slot) => {
      const [hour, minute] = slot.split(':').map(Number) as [number, number]
      return zonedInstant(day.year, day.month, day.day, hour, minute, timezone)
    })
}

/** Today's slots, as instants, in order. */
export function todaySlots(repo: Pick<TrainRepoConfig, 'slots' | 'skip'>, timezone: string, now: number): number[] {
  return slotsOn(repo, timezone, now, 0)
}

/** When the next train is cut after `now`: the next slot on a weekday that is not skipped. */
export function nextCut(repo: Pick<TrainRepoConfig, 'slots' | 'skip'>, timezone: string, now: number): number | null {
  for (let offset = 0; offset < 8; offset += 1) {
    const next = slotsOn(repo, timezone, now, offset).find((at) => at > now)
    if (next != null) return next
  }
  return null
}

/** Whether `at` falls on the same day as `now` in `timezone`. */
export function sameLocalDay(at: number, now: number, timezone: string): boolean {
  const a = localParts(at, timezone)
  const b = localParts(now, timezone)
  return a.year === b.year && a.month === b.month && a.day === b.day
}

export type RunInfo = { status: string; conclusion: string | null }

/** Where a run of the release workflow stands. A run that ended in success deployed; one that failed was stopped on the way, by a check, a rejection or a broken deploy. */
export function runStage(run: RunInfo): TrainStage {
  if (run.status === 'waiting') return 'waiting'
  if (run.status !== 'completed') return 'deploying'
  if (run.conclusion === 'success') return 'shipped'
  if (run.conclusion === 'cancelled' || run.conclusion === 'skipped') return 'cancelled'
  return 'stopped'
}

export type JobInfo = {
  name: string
  status: string
  conclusion: string | null
  html_url?: string | null
  started_at?: string | null
  completed_at?: string | null
  steps?: { name: string; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null }[]
}

function stepState(status: string, conclusion: string | null): DeployStepState {
  if (status !== 'completed') return status === 'in_progress' ? 'running' : 'waiting'
  if (conclusion === 'success') return 'done'
  if (conclusion === 'skipped' || conclusion === 'cancelled') return 'skipped'
  return 'failed'
}

/** The deploy's progress: the configured jobs and steps in order, or every job when none are configured. */
export function deploySteps(jobs: JobInfo[], progress: TrainStepConfig[]): DeployStep[] {
  if (progress.length === 0) {
    return jobs.map((job) => ({
      title: job.name,
      state: stepState(job.status, job.conclusion),
      url: job.html_url ?? null,
      startedAt: job.started_at ?? null,
      finishedAt: job.completed_at ?? null,
    }))
  }
  return progress.map((want) => {
    const job = jobs.find((item) => item.name === want.job)
    const step = want.step ? job?.steps?.find((item) => item.name === want.step) : undefined
    const source = want.step ? step : job
    return {
      title: want.title,
      state: source ? stepState(source.status, source.conclusion) : 'waiting',
      url: job?.html_url ?? null,
      startedAt: source?.started_at ?? null,
      finishedAt: source?.completed_at ?? null,
    }
  })
}

export type VerifyResult = {
  state: 'passed' | 'running' | 'failed'
  reason: string | null
  /** The job that is running or failed. */
  job: string | null
  /** The run, or the job that is running or failed, to look at. */
  url: string | null
  /** When the run started. */
  since: string | null
}

/** Whether the named jobs passed in a verify run. A job named "build" also covers the jobs of a workflow it calls, "build / …". */
export function verifyJobs(jobs: JobInfo[], wanted: string[]): Omit<VerifyResult, 'since'> {
  for (const prefix of wanted) {
    const matching = jobs.filter((job) => job.name === prefix || job.name.startsWith(`${prefix} / `))
    if (matching.length === 0) return { state: 'running', reason: `${prefix} has not run`, job: prefix, url: null }
    const open = matching.find((job) => job.status !== 'completed')
    if (open) return { state: 'running', reason: `${open.name} is running`, job: open.name, url: open.html_url ?? null }
    const broken = matching.find((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped')
    if (broken) return { state: 'failed', reason: `${broken.name} ${broken.conclusion ?? 'failed'}`, job: broken.name, url: broken.html_url ?? null }
    if (!matching.some((job) => job.conclusion === 'success'))
      return { state: 'failed', reason: `${prefix} was skipped`, job: prefix, url: matching[0]?.html_url ?? null }
  }
  return { state: 'passed', reason: null, job: null, url: null }
}

export type CommitInfo = { sha: string; commit: { message: string; author?: { name?: string } | null }; author?: { login?: string } | null }

const PULL_IN_SUBJECT = /\(#(\d+)\)\s*$/

/** The pull request a squash merge names at the end of its subject, as "Fix the thing (#123)". */
export function pullNumberOf(message: string): number | null {
  const subject = message.split('\n')[0] ?? ''
  const match = PULL_IN_SUBJECT.exec(subject)
  return match ? Number(match[1]) : null
}

/** The pull requests in a train, from its commits, newest first. A commit that names no pull request is listed by its subject. */
export function trainPulls(commits: CommitInfo[]): TrainPull[] {
  const seen = new Set<number>()
  const pulls: TrainPull[] = []
  for (const commit of [...commits].reverse()) {
    const number = pullNumberOf(commit.commit.message)
    if (number != null) {
      if (seen.has(number)) continue
      seen.add(number)
    }
    const subject = commit.commit.message.split('\n')[0] ?? ''
    pulls.push({
      number,
      title: number == null ? subject : subject.replace(PULL_IN_SUBJECT, '').trim(),
      sha: commit.sha,
      author: commit.author?.login ?? commit.commit.author?.name ?? null,
    })
  }
  return pulls
}

/** What the dashboard knows about a repository's default branch, for placing merged pull requests on it. */
export type BranchView = {
  /** Commits on the default branch that are not in production, oldest first. */
  unshipped: string[]
  /** Whether that list is complete. GitHub lists at most 250 commits. */
  complete: boolean
  /** The pull request each unshipped commit names, by commit. */
  pullOf: Map<string, number>
  /** The commit the current train is on, and where it stands. */
  train: { sha: string; tag: string; stage: 'waiting' | 'deploying' } | null
  /** The newest unshipped commit that passed staging checks, so every older one goes with the next train. */
  newestVerified: string | null
  /** Staging checks of unshipped commits, as far as they have been read. */
  verify: Map<string, VerifyResult>
}

/**
 * Where a merged pull request is. `onBranch` says whether it merged into the default branch, when that is known;
 * a pull request that merged elsewhere is not on its way to production by itself.
 */
export type ShipPlace = Pick<ShipRow, 'status' | 'train' | 'detail' | 'detailUrl' | 'job' | 'since'>

function place(status: ShipStatus, rest: Partial<Omit<ShipPlace, 'status'>> = {}): ShipPlace {
  return { status, train: null, detail: null, detailUrl: null, job: null, since: null, ...rest }
}

/** Where a pull request is, from its commit among those waiting for production, or null when it is not among them. */
export function shipStatus(commit: string | null, onBranch: boolean | null, view: BranchView): ShipPlace {
  const at = commit == null ? -1 : view.unshipped.indexOf(commit)
  if (at === -1) {
    if (!view.complete) return place('unknown', { detail: 'Too many commits wait for production to place it.' })
    if (onBranch === false) return place('unknown', { detail: 'It merged into another branch.' })
    if (onBranch == null) return place('unknown')
    return place('live')
  }
  const sha = view.unshipped[at]!
  const trainAt = view.train ? view.unshipped.indexOf(view.train.sha) : -1
  if (view.train && at <= trainAt) return place(view.train.stage, { train: view.train.tag })
  const verifiedAt = view.newestVerified ? view.unshipped.indexOf(view.newestVerified) : -1
  if (at <= verifiedAt) return place('ready')
  const own = view.verify.get(sha)
  if (own?.state === 'failed') return place('failed', { detail: own.reason, detailUrl: own.url, job: own.job })
  return place('verifying', { detail: own?.reason ?? null, detailUrl: own?.url ?? null, job: own?.job ?? null, since: own?.since ?? null })
}
