/**
 * What was used on this machine, hour by hour, and who paid: read from the transcripts Claude Code and Codex keep of
 * every session, open or closed. Only counts, names of models and folders, and how each request was signed in are
 * taken from them, never what was said. An account is reported as a short hash of its id. The files are undocumented,
 * so what is not found in them is left empty.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Job, MachineUsage, PlanLimits, PlanWindow, SessionCache, UsageRow } from '../shared/machines.ts'
import { followLines, type LineReader } from './follow.ts'
import { claudeJobs, jobOf } from './jobs.ts'
import { worktreeRoot } from './worktrees.ts'

const HOUR_MS = 60 * 60_000
/** How far back transcripts are read. Claude Code deletes its own after 30 days unless told otherwise. */
export const USAGE_KEPT_MS = 35 * 24 * HOUR_MS
/** How long Claude keeps a cache that was not asked to last an hour. */
const BRIEF_MS = 5 * 60_000
/** Reading is not repeated for anyone asking again sooner than this. */
const FRESH_MS = 30_000

type Counts = Pick<UsageRow, 'input' | 'cacheRead' | 'cacheWrite' | 'cacheWriteLong' | 'output'>
type Json = Record<string, unknown>
type Rows = Map<string, UsageRow>

const record = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {})
const count = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)
const text = (value: unknown) => (typeof value === 'string' && value ? value : null)
const hashOf = (id: string | null) => (id ? createHash('sha256').update(id).digest('hex').slice(0, 8) : '')

/** What a request was signed in with, or empty when the program says it did not write that down. */
const credentialOf = (value: unknown) => (value === 'none' || value === 'unrecorded' ? '' : (text(value) ?? ''))

function addRow(rows: Rows, at: number, about: Omit<UsageRow, 'hour' | keyof Counts>, counts: Counts) {
  if (!Number.isFinite(at) || counts.input + counts.cacheRead + counts.cacheWrite + counts.output === 0) return
  const row: UsageRow = { hour: Math.floor(at / HOUR_MS) * HOUR_MS, ...about, ...counts }
  const key = keyOf(row)
  const known = rows.get(key)
  rows.set(key, known ? sum(known, row) : row)
}

const keyOf = (row: UsageRow) => JSON.stringify([row.hour, row.payer, row.tool, row.project, row.session, row.model])
const sum = (left: UsageRow, right: UsageRow): UsageRow => ({
  ...left,
  input: left.input + right.input,
  cacheRead: left.cacheRead + right.cacheRead,
  cacheWrite: left.cacheWrite + right.cacheWrite,
  cacheWriteLong: left.cacheWriteLong + right.cacheWriteLong,
  output: left.output + right.output,
})

/** How a session's requests are signed in. Its subagents' transcripts do not say, so they go by the session's. */
type SignIn = { provider: string; credential: string; account: string }

function claudeReader(
  rows: Rows,
  session: string,
  signIn: SignIn,
  projectOf: (cwd: string | null) => string | null,
  onCache: (cache: SessionCache) => void,
  onJob: (job: Job) => void,
): LineReader {
  let last: unknown = null
  let home: string | null = null
  let lasts: number | null = null
  const marks = ['"usage"', '"api-request-route"', '"session-owner"']
  const jobs = claudeJobs(session, onJob, marks)
  return {
    marks,
    line(entry) {
      const { type, message, timestamp, cwd, entrypoint, forkedFrom, ...rest } = record(entry)
      if (!forkedFrom) followJobs(jobs, record(entry), projectOf)
      if (type === 'session-owner') signIn.account = hashOf(text(rest.organizationUuid))
      if (type === 'api-request-route') {
        // Written before the reply it is about, and only when there is something to say.
        signIn.credential = credentialOf(rest.credential)
        signIn.provider = text(rest.provider) ?? ''
      }
      if (type !== 'assistant') return
      const { id, model, usage } = record(message)
      // Each part of a reply has a line with the whole reply's counts. A forked session starts with a copy of the other's.
      if (!usage || typeof model !== 'string' || model.startsWith('<') || id === last || forkedFrom) return
      last = id
      const used = record(usage)
      home ??= text(cwd)
      const at = Date.parse(String(timestamp))
      // How long it is kept is only said when some is written, and stays so until it is said again.
      const written = count(used.cache_creation_input_tokens)
      if (written > 0) lasts = count(record(used.cache_creation).ephemeral_1h_input_tokens) > 0 ? HOUR_MS : BRIEF_MS
      if (lasts !== null) {
        const tokens = count(used.input_tokens) + count(used.cache_read_input_tokens) + written + count(used.output_tokens)
        onCache({ session, tool: `claude:${text(entrypoint) ?? ''}`, worktree: home, at, until: at + lasts, tokens })
      }
      const direct = signIn.provider === '' || signIn.provider === 'anthropic' || signIn.provider === 'unrecorded'
      addRow(
        rows,
        at,
        {
          payer: `claude/${direct ? signIn.credential : signIn.provider}/${signIn.account}`,
          tool: `claude:${text(entrypoint) ?? ''}`,
          project: projectOf(text(cwd)),
          session,
          model,
        },
        {
          input: count(used.input_tokens),
          cacheRead: count(used.cache_read_input_tokens),
          cacheWrite: written,
          cacheWriteLong: count(record(used.cache_creation).ephemeral_1h_input_tokens),
          output: count(used.output_tokens),
        },
      )
    },
  }
}

/** A command that never ran, or whose session ended under it. */
const REFUSED = /^(User rejected|The user doesn't want|\[Tool call interrupted)/

function followJobs(jobs: ReturnType<typeof claudeJobs>, entry: Json, projectOf: (cwd: string | null) => string | null) {
  const at = Date.parse(String(entry.timestamp))
  if (!Number.isFinite(at)) return
  const { content } = record(entry.message)
  for (const raw of Array.isArray(content) ? content : []) {
    const { type, id, name, input, tool_use_id } = record(raw)
    if (type === 'tool_use' && name === 'Bash' && typeof id === 'string') jobs.asked(id, text(record(input).command) ?? '', at, projectOf(text(entry.cwd)))
    if (type !== 'tool_result' || typeof tool_use_id !== 'string') continue
    const { toolUseResult: result } = entry
    const refused = record(result).interrupted === true || (typeof result === 'string' && REFUSED.test(result))
    jobs.answered(tool_use_id, at, refused ? 'refused' : record(result).backgroundTaskId ? 'background' : 'done')
  }
  // Said in one of several ways, depending on whether the agent was busy.
  const said = [content, entry.content, record(entry.attachment).prompt].find((words) => typeof words === 'string' && words.includes('<task-notification>'))
  if (said) jobs.told(String(said), at)
}

/** Codex says which plan it is on just after each reply's counts, so a reply waits for that. */
function codexReader(rows: Rows, limits: Map<string, PlanLimits>, projectOf: (cwd: string | null) => string | null, onJob: (job: Job) => void): LineReader {
  let account = ''
  let session = ''
  let tool = 'codex:'
  let cwd: string | null = null
  let model = 'codex'
  let waiting: { at: number; model: string; counts: Counts }[] = []
  const settle = (credential: string) => {
    for (const { at, model: used, counts } of waiting)
      addRow(rows, at, { payer: `codex/${credential}/${account}`, tool, project: projectOf(cwd), session, model: used }, counts)
    waiting = []
  }
  return {
    marks: ['"session_meta"', '"turn_context"', '"token_usage_record"', '"token_count"', '"CommandExecution"'],
    line(entry) {
      const { type, payload: raw, timestamp } = record(entry)
      const payload = record(raw)
      const at = Date.parse(String(timestamp))
      if (type === 'session_meta') {
        account = hashOf(text(payload.creator_account_id))
        session = text(payload.id) ?? ''
        tool = `codex:${text(payload.originator) ?? ''}`
        cwd = text(payload.cwd)
      } else if (type === 'turn_context') {
        model = text(payload.model) ?? model
        cwd = text(payload.cwd) ?? cwd
      } else if (type === 'token_usage_record' && payload.usage) {
        // The one before was never said to be on a plan.
        settle('')
        const used = record(payload.usage)
        const cacheRead = count(used.cached_input_tokens)
        const cacheWrite = count(used.cache_write_input_tokens)
        waiting.push({
          at,
          model: text(payload.model) ?? model,
          counts: {
            input: Math.max(0, count(used.input_tokens) - cacheRead - cacheWrite),
            cacheRead,
            cacheWrite,
            cacheWriteLong: 0,
            output: count(used.output_tokens),
          },
        })
      } else if (type === 'event_msg' && payload.type === 'item_completed') {
        const item = record(payload.item)
        const { secs, nanos } = record(item.duration)
        // The shell and its flags come first.
        const command = Array.isArray(item.command) ? text(item.command.at(-1)) : null
        if (item.type !== 'CommandExecution' || !command) return
        const job = jobOf(command, at - count(secs) * 1000 - count(nanos) / 1e6, at, { session, project: projectOf(cwd) })
        if (job) onJob(job)
      } else if (type === 'event_msg' && payload.type === 'token_count') {
        const said = codexLimits(record(payload.rate_limits), `codex/login/${account}`, at)
        settle(said ? 'login' : '')
        if (said && at >= (limits.get(said.payer)?.readAt ?? 0)) limits.set(said.payer, said)
      }
    },
  }
}

function codexLimits(said: Json, payer: string, readAt: number): PlanLimits | null {
  const plan = text(said.plan_type)
  if (!plan || !Number.isFinite(readAt)) return null
  const windows = [said.primary, said.secondary].flatMap((raw): PlanWindow[] => {
    const { used_percent, window_minutes, resets_at } = record(raw)
    if (typeof used_percent !== 'number' || typeof window_minutes !== 'number' || typeof resets_at !== 'number') return []
    return [{ minutes: window_minutes, model: null, used: used_percent / 100, resetsAt: resets_at * 1000 }]
  })
  const { has_credits, balance } = record(said.credits)
  const credits = has_credits ? Number(balance) : Number.NaN
  return { payer, plan: `ChatGPT ${titled(plan)}`, readAt, windows, extra: null, credits: Number.isFinite(credits) ? credits : null }
}

const titled = (words: string) => words.replace(/[_-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase())

/** What Claude Code last heard of the plan it is signed in to, which it keeps in its own settings file. */
export function claudeLimits(file: string): PlanLimits | null {
  let kept: Json
  try {
    kept = record(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return null
  }
  const { organizationUuid, organizationType } = record(kept.oauthAccount)
  const { fetchedAtMs, utilization } = record(kept.cachedUsageUtilization)
  if (!text(organizationUuid) || typeof fetchedAtMs !== 'number') return null
  const { five_hour, seven_day, limits, extra_usage } = record(utilization)
  const windowOf = (raw: unknown, minutes: number, model: string | null, share: string): PlanWindow[] => {
    const said = record(raw)
    const resetsAt = Date.parse(String(said.resets_at))
    return typeof said[share] === 'number' && Number.isFinite(resetsAt) ? [{ minutes, model, used: (said[share] as number) / 100, resetsAt }] : []
  }
  // A model may have a weekly allowance of its own.
  const scoped = (Array.isArray(limits) ? limits : []).flatMap((raw) => {
    const model = text(record(record(record(raw).scope).model).display_name)
    return record(raw).group === 'weekly' && model ? windowOf(raw, 7 * 24 * 60, model, 'percent') : []
  })
  const extra = record(extra_usage)
  const unit = 10 ** (typeof extra.decimal_places === 'number' ? extra.decimal_places : 2)
  return {
    payer: `claude/login/${hashOf(text(organizationUuid))}`,
    plan: text(organizationType) ? titled(String(organizationType)).replace(/ ./g, (part) => part.toUpperCase()) : null,
    readAt: fetchedAtMs,
    windows: [...windowOf(five_hour, 5 * 60, null, 'utilization'), ...windowOf(seven_day, 7 * 24 * 60, null, 'utilization'), ...scoped],
    extra:
      extra.is_enabled === true && typeof extra.used_credits === 'number' && text(extra.currency)
        ? {
            used: extra.used_credits / unit,
            limit: typeof extra.monthly_limit === 'number' ? extra.monthly_limit / unit : null,
            currency: String(extra.currency),
          }
        : null,
    credits: null,
  }
}

/** The repository a folder belongs to, by its main checkout's name. A worktree that is gone is told by where T3 Code kept it. */
export function projectAt(cwd: string): string | null {
  const root = worktreeRoot(cwd)
  if (root && existsSync(cwd)) {
    try {
      if (statSync(path.join(root, '.git')).isDirectory()) return path.basename(root)
      const pointer = /^gitdir: (.+)$/m.exec(readFileSync(path.join(root, '.git'), 'utf8'))?.[1]
      const main = pointer && /^(.*)\/\.git\/worktrees\/[^/]+$/.exec(path.resolve(root, pointer.trim()))?.[1]
      if (main) return path.basename(main)
    } catch {}
  }
  return /\/\.t3\/worktrees\/([^/]+)\/[^/]+/.exec(`${cwd}/`)?.[1] ?? null
}

type Followed = { rows: Rows; jobs: Job[]; read(): Promise<void> }

export type UsageReader = {
  /** What was used in every hour from then on, and what each plan here allows. */
  read(since: number): Promise<MachineUsage>
}

export function createUsageReader(options: { claudeHome?: string; claudeFile?: string; codexHome?: string; now?: () => number } = {}): UsageReader {
  const claudeHome = options.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
  // It sits beside the folder, unless the folder was moved, and then inside it.
  const claudeFile = options.claudeFile ?? path.join(process.env.CLAUDE_CONFIG_DIR ?? os.homedir(), '.claude.json')
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
  const now = options.now ?? Date.now
  const files = new Map<string, Followed>()
  const signIns = new Map<string, SignIn>()
  const codexPlans = new Map<string, PlanLimits>()
  const caches = new Map<string, SessionCache>()
  const projects = new Map<string, string | null>()
  let reading: Promise<void> | null = null
  let readAt = -Infinity

  function projectOf(cwd: string | null): string | null {
    if (!cwd) return null
    if (!projects.has(cwd)) projects.set(cwd, projectAt(cwd))
    return projects.get(cwd)!
  }

  function followed(file: string, make: (rows: Rows, onJob: (job: Job) => void) => LineReader): Followed {
    const made: Followed = { rows: new Map(), jobs: [], read: () => follower.read() }
    const follower = followLines(file, () => {
      made.rows = new Map()
      made.jobs = []
      const { jobs } = made
      return make(made.rows, (job) => jobs.push(job))
    })
    return made
  }

  function claude(file: string): Followed {
    const [project = '', first = ''] = path.relative(path.join(claudeHome, 'projects'), file).split(path.sep)
    const session = first.replace(/\.jsonl$/, '')
    const home = `${project}/${session}`
    const signIn = signIns.get(home) ?? { provider: '', credential: '', account: '' }
    signIns.set(home, signIn)
    // A subagent has a cache of its own, which nobody comes back to.
    const own = first.endsWith('.jsonl')
    return followed(file, (rows, onJob) => claudeReader(rows, session, signIn, projectOf, (cache) => own && caches.set(session, cache), onJob))
  }

  async function readAll() {
    const oldest = now() - USAGE_KEPT_MS
    // A session's own transcript is shallower than its subagents', and is read first for how it is signed in.
    const depth = (file: string) => file.split(path.sep).length
    const claudeFiles = transcripts(path.join(claudeHome, 'projects'), oldest).sort((left, right) => depth(left) - depth(right))
    const codexFiles = transcripts(path.join(codexHome, 'sessions'), oldest)
    const present = new Set([...claudeFiles, ...codexFiles])
    for (const file of files.keys()) if (!present.has(file)) files.delete(file)
    // One after another, so that they are not all in memory at once.
    for (const [list, make] of [
      [claudeFiles, claude],
      [codexFiles, (file: string) => followed(file, (rows, onJob) => codexReader(rows, codexPlans, projectOf, onJob))],
    ] as const) {
      for (const file of list) {
        const known = files.get(file) ?? make(file)
        files.set(file, known)
        await known.read().catch(() => undefined)
      }
    }
    readAt = now()
  }

  return {
    async read(since) {
      if (now() - readAt >= FRESH_MS) {
        reading ??= readAll().finally(() => {
          reading = null
        })
        await reading
      }
      const rows: Rows = new Map()
      for (const file of files.values()) {
        for (const [key, row] of file.rows) {
          if (row.hour < since) continue
          const known = rows.get(key)
          rows.set(key, known ? sum(known, row) : row)
        }
      }
      const claudePlan = claudeLimits(claudeFile)
      for (const [session, cache] of caches) if (cache.until <= now()) caches.delete(session)
      return {
        rows: [...rows.values()],
        limits: [...(claudePlan ? [claudePlan] : []), ...codexPlans.values()],
        // By when it ended, so that a long one begun before then is not missed.
        jobs: [...files.values()].flatMap((file) => file.jobs.filter((job) => job.at + job.ms >= since)),
        caches: [...caches.values()].map((cache) => ({ ...cache, worktree: cache.worktree && worktreeRoot(cache.worktree) })),
      }
    },
  }
}

/** Every transcript under a folder that was written to since then. */
function transcripts(dir: string, since: number): string[] {
  let names: string[]
  try {
    names = readdirSync(dir, { recursive: true, encoding: 'utf8' })
  } catch {
    return []
  }
  return names.flatMap((name) => {
    if (!name.endsWith('.jsonl')) return []
    const file = path.join(dir, name)
    try {
      return statSync(file).mtimeMs >= since ? [file] : []
    } catch {
      return []
    }
  })
}
