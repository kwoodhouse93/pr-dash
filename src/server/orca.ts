import { execFile } from 'node:child_process'
import { sessionNote, type AgentHealth } from '../shared/agents.ts'
import type { AgentKind, AgentSession, AgentSessionStatus, PullRequest } from '../shared/types.ts'
import { AgentUnavailable, newSession, type AgentProvider, type AgentStart } from './agent-provider.ts'
import { worktreeNote } from './t3.ts'

/** What every `orca … --json` command prints. */
type OrcaReply<T> = { ok?: boolean; result?: T; error?: { code?: string; message?: string } }

export type OrcaRepo = { id: string; path: string; kind?: string; gitRemoteIdentity?: { canonicalKey?: string } | null }

type OrcaStatus = { app?: { running?: boolean }; runtime?: { reachable?: boolean; appVersion?: string } }

type OrcaListedAgent = { orcaSessionId?: string; updatedAt?: number }

/** What `orca agent read --json` prints, as far as this reads it. */
export type OrcaRead = { state?: string; entries?: { kind?: string; role?: string; text?: string }[] }

const NOT_RUNNING = 'Orca is not running on this machine. Start it, then try again.'
const UNREACHABLE_CODES = new Set(['runtime_unavailable', 'runtime_access_denied'])
const GONE_CODES = new Set(['agent_unknown', 'worktree_not_found', 'selector_not_found'])
const REF = /^(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/-]+$/

/**
 * Each run gets its own Orca worktree, made from the pull request's branch. The worktree's id is the
 * session's `agentId`, since Orca only gives a terminal agent its session id once it first reports.
 * `runId` holds that session id once it is known, and the worktree id until then.
 */
export const orcaProvider: AgentProvider = {
  id: 'orca',
  health: orcaHealth,
  start: startOrcaAgent,
  read: readOrcaSession,
}

async function orcaHealth(): Promise<AgentHealth> {
  try {
    const status = await orca<OrcaStatus>(['status'], 10_000)
    if (!status.app?.running || !status.runtime?.reachable) return { state: 'unreachable', detail: NOT_RUNNING }
    return { state: 'ready', detail: status.runtime.appVersion ? `Orca ${status.runtime.appVersion}` : null }
  } catch (error) {
    if (error instanceof AgentUnavailable) return error.health
    return { state: 'unreachable', detail: messageOf(error) }
  }
}

async function startOrcaAgent({ pr, request, task }: AgentStart): Promise<AgentSession> {
  if (!REF.test(pr.headRef)) throw new Error(`Orca cannot start from the branch name ${pr.headRef}.`)
  const repo = orcaRepoFor((await orca<{ repos?: OrcaRepo[] }>(['repo', 'list'], 20_000)).repos ?? [], pr.repo)
  if (!repo) throw new AgentUnavailable('unconfigured', `Orca has no project for ${pr.repo}. Add its folder as a project in Orca, then try again.`)
  // The worktree starts from origin's copy of the branch, so bring that up to date first.
  // A branch origin does not have, as on a pull request from a fork, stops here.
  try {
    await exec('git', ['-C', repo.path, 'fetch', '--quiet', 'origin', `+refs/heads/${pr.headRef}:refs/remotes/origin/${pr.headRef}`], 120_000)
  } catch (error) {
    throw new Error(`Could not fetch ${pr.headRef} from origin in ${repo.path}: ${messageOf(error)}`)
  }
  const created = await orca<unknown>(
    [
      'worktree',
      'create',
      '--repo',
      `id:${repo.id}`,
      '--name',
      worktreeName(pr, request.kind),
      '--no-parent',
      '--base-branch',
      `origin/${pr.headRef}`,
      '--reference',
      pr.url,
      '--comment',
      task.name,
      '--agent',
      await defaultAgent(),
      '--prompt',
      `${task.prompt}\n\n${worktreeNote(pr.headRef)}`,
    ],
    180_000,
  )
  const worktreeId = launchedWorktree(created)
  if (!worktreeId) throw new Error('Orca made the worktree without returning its id.')
  return newSession('orca', {
    agentId: worktreeId,
    runId: launchedSession(created) ?? worktreeId,
    kind: request.kind,
    prompt: sessionNote(request),
    status: 'creating',
  })
}

async function readOrcaSession(session: AgentSession): Promise<AgentSession> {
  const now = new Date().toISOString()
  try {
    const sessionId = session.runId !== session.agentId ? session.runId : await sessionIn(session.agentId)
    if (!sessionId) return session
    const read = await orca<OrcaRead>(['agent', 'read', `orca_session_id:${sessionId}`, '--limit', '10'], 20_000)
    return orcaSession({ ...session, runId: sessionId }, read, now)
  } catch (error) {
    if (error instanceof OrcaRefused && GONE_CODES.has(error.code)) return { ...session, status: 'expired', updatedAt: now }
    throw error
  }
}

/** Shows the run's worktree in the Orca app. */
export async function openOrcaWorktree(worktreeId: string): Promise<void> {
  await orca(['worktree', 'activate', '--worktree', `id:${worktreeId}`], 20_000)
}

/** The session, brought up to date from what Orca read back for its agent. */
export function orcaSession(session: AgentSession, read: OrcaRead, now: string): AgentSession {
  const status = orcaStatus(read.state)
  const reply = [...(read.entries ?? [])].reverse().find((entry) => entry.kind === 'message' && entry.role === 'assistant')
  const text = reply?.text?.trim() || null
  return {
    ...session,
    status,
    result: status === 'running' ? session.result : (text ?? session.result),
    updatedAt: now,
  }
}

function orcaStatus(state: string | undefined): AgentSessionStatus {
  switch (state) {
    case 'blocked':
    case 'waiting':
      return 'waiting'
    case 'done':
      return 'finished'
    default:
      // Working, or a state this version of Orca does not say. Neither means the run is over.
      return 'running'
  }
}

/** The Orca project whose GitHub remote is this repository. */
export function orcaRepoFor(repos: OrcaRepo[], repo: string): OrcaRepo | null {
  const key = `github.com/${repo}`.toLowerCase()
  return repos.find((item) => item.kind !== 'folder' && item.gitRemoteIdentity?.canonicalKey?.toLowerCase() === key) ?? null
}

/** A worktree name that is a safe branch name and does not repeat between runs. */
export function worktreeName(pr: Pick<PullRequest, 'number'>, kind: AgentKind, now = Date.now()): string {
  return `pr-${pr.number}-${kind}-${now.toString(36)}`
}

/** The new worktree's `<repoId>::<path>` id, wherever this version of Orca puts it in its answer. */
export function launchedWorktree(created: unknown): string | null {
  return stringsAt(created, ['worktreeId', 'id']).find((value) => value.includes('::')) ?? null
}

/** The new agent's session id, when Orca gave one with the launch. A terminal agent only gets one once it reports. */
export function launchedSession(created: unknown): string | null {
  const id = stringsAt(created, ['orcaSessionId'])[0] ?? null
  return id?.replace(/^orca_session_id:/, '') ?? null
}

/** The newest agent in a worktree. Each run has a worktree of its own, so that is the run's agent. */
async function sessionIn(worktreeId: string): Promise<string | null> {
  const listed = await orca<{ agents?: OrcaListedAgent[] }>(['agent', 'list', '--worktree', `id:${worktreeId}`], 20_000)
  const newest = [...(listed.agents ?? [])].filter((agent) => agent.orcaSessionId).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
  return newest?.orcaSessionId ?? null
}

async function defaultAgent(): Promise<string> {
  const { agents = [] } = await orca<{ agents?: { id?: string; default?: boolean }[] }>(['agent', 'installed'], 20_000)
  const agent = agents.find((item) => item.default)?.id ?? agents[0]?.id
  if (!agent) throw new AgentUnavailable('unconfigured', 'Orca has no agent installed to start. Install one in Orca, then try again.')
  return agent
}

function stringsAt(value: unknown, keys: string[]): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => stringsAt(item, keys))
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, item]) => (keys.includes(key) && typeof item === 'string' ? [item] : stringsAt(item, keys)))
}

/** Orca answered, and said no. */
class OrcaRefused extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'OrcaRefused'
    this.code = code
  }
}

async function orca<T>(args: string[], timeoutMs: number): Promise<T> {
  let stdout: string
  try {
    stdout = await exec(process.env.ORCA_BIN || 'orca', [...args, '--json'], timeoutMs)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AgentUnavailable('unconfigured', 'The orca command was not found. Install it from Orca, or set ORCA_BIN to its path.')
    }
    if ((error as { killed?: boolean }).killed) throw new AgentUnavailable('unreachable', 'Orca did not answer in time.')
    // A refusal still prints its answer, with the reason in it.
    stdout = (error as { stdout?: string }).stdout ?? ''
    if (!stdout.trim()) throw error
  }
  const reply = parseJson<OrcaReply<T>>(stdout)
  if (!reply) throw new Error(`Orca printed an unreadable answer: ${stdout.trim().slice(0, 300)}`)
  if (reply.ok && reply.result !== undefined) return reply.result
  const code = reply.error?.code ?? 'unknown'
  const message = reply.error?.message && reply.error.message !== code ? reply.error.message : `Orca refused (${code}).`
  if (UNREACHABLE_CODES.has(code)) throw new AgentUnavailable('unreachable', NOT_RUNNING)
  throw new OrcaRefused(code, message.slice(0, 400))
}

function exec(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      const said = (stderr || stdout).trim()
      reject(Object.assign(new Error(said ? said.slice(0, 400) : error.message), { code: (error as NodeJS.ErrnoException).code, killed: error.killed, stdout }))
    })
  })
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
