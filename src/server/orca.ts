import { execFile } from 'node:child_process'
import { sessionNote, type AgentHealth } from '../shared/agents.ts'
import type { AgentKind, AgentSession, AgentSessionStatus, PullRequest } from '../shared/types.ts'
import { AgentUnavailable, newSession, type AgentProvider, type AgentStart } from './agent-provider.ts'
import { worktreeNote } from './t3.ts'

/** What every `orca … --json` command prints. */
type OrcaReply<T> = { ok?: boolean; result?: T; error?: { code?: string; message?: string } }

export type OrcaRepo = { id: string; path: string; kind?: string; gitRemoteIdentity?: { canonicalKey?: string } | null }

export type OrcaWorktree = { id: string; branch?: string | null; isMainWorktree?: boolean; isArchived?: boolean; lastActivityAt?: number | null }

export type OrcaAgentChoice = { id: string; name: string; default: boolean }

type OrcaStatus = { app?: { running?: boolean }; runtime?: { reachable?: boolean; appVersion?: string } }

type OrcaListedAgent = { orcaSessionId?: string; kind?: string; paneKey?: string; updatedAt?: number }

type OrcaTerminal = { handle?: string; tabId?: string; leafId?: string }

/** What `orca agent read --json` prints, as far as this reads it. */
export type OrcaRead = { state?: string; entries?: { kind?: string; role?: string; text?: string }[] }

const NOT_RUNNING = 'Orca is not running on this machine. Start it, then try again.'
const UNREACHABLE_CODES = new Set(['runtime_unavailable', 'runtime_access_denied'])
const GONE_CODES = new Set(['agent_unknown', 'selector_not_found'])
const REF = /^(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/-]+$/
/** Ends the `agentId` of a run in a worktree it shares with other runs or with the user. */
const SHARED_RUN = /#run-[a-z0-9]+$/
/** Marks a `runId` that is still the terminal handle of an agent that has not reported to Orca. */
const TERMINAL = 'term:'

/**
 * A run's `agentId` is its worktree's id. A run in a worktree that was already there, such as the user's own
 * on the pull request's branch, adds `#run-<time>` so that each run there is kept apart.
 *
 * `runId` is the agent's Orca session id once it is known. Orca gives a terminal agent one only when it first
 * reports, so until then `runId` is `term:<handle>`, or the worktree's id when Orca gave no handle.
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

async function startOrcaAgent({ pr, request, task, target }: AgentStart): Promise<AgentSession> {
  if (!REF.test(pr.headRef)) throw new Error(`Orca cannot start from the branch name ${pr.headRef}.`)
  const repo = orcaRepoFor((await orca<{ repos?: OrcaRepo[] }>(['repo', 'list'], 20_000)).repos ?? [], pr.repo)
  if (!repo) throw new AgentUnavailable('unconfigured', `Orca has no project for ${pr.repo}. Add its folder as a project in Orca, then try again.`)
  const agent = await chosenAgent(target.orcaAgent)
  // The branch is brought up to date from origin either way: a new worktree starts from origin's copy,
  // and an agent in an existing one is told to bring it level. A branch origin does not have, as on a
  // pull request from a fork, stops here.
  try {
    await exec('git', ['-C', repo.path, 'fetch', '--quiet', 'origin', `+refs/heads/${pr.headRef}:refs/remotes/origin/${pr.headRef}`], 120_000)
  } catch (error) {
    throw new Error(`Could not fetch ${pr.headRef} from origin in ${repo.path}: ${messageOf(error)}`)
  }
  const listed = await orca<{ worktrees?: OrcaWorktree[] }>(['worktree', 'list', '--repo', `id:${repo.id}`], 20_000)
  const existing = worktreeOnBranch(listed.worktrees ?? [], pr.headRef)
  const launch = { pr, kind: request.kind, note: sessionNote(request), name: task.name }
  return existing
    ? startInWorktree(existing, agent, { ...launch, prompt: `${task.prompt}\n\n${onBranchNote(pr.headRef)}` })
    : startInNewWorktree(repo, agent, { ...launch, prompt: `${task.prompt}\n\n${worktreeNote(pr.headRef)}` })
}

type Launch = { pr: PullRequest; kind: AgentKind; note: string | null; name: string; prompt: string }

async function startInWorktree(worktree: OrcaWorktree, agent: string, launch: Launch): Promise<AgentSession> {
  const launched = await orca<unknown>(['agent', 'launch', '--worktree', `id:${worktree.id}`, '--agent', agent, '--prompt', launch.prompt], 120_000)
  return newSession('orca', {
    agentId: `${worktree.id}#run-${Date.now().toString(36)}`,
    runId: launchedRun(launched) ?? worktree.id,
    kind: launch.kind,
    prompt: launch.note,
    status: 'creating',
  })
}

async function startInNewWorktree(repo: OrcaRepo, agent: string, launch: Launch): Promise<AgentSession> {
  const created = await orca<unknown>(
    [
      'worktree',
      'create',
      '--repo',
      `id:${repo.id}`,
      '--name',
      worktreeName(launch.pr, launch.kind),
      '--no-parent',
      '--base-branch',
      `origin/${launch.pr.headRef}`,
      '--reference',
      launch.pr.url,
      '--comment',
      launch.name,
      '--agent',
      agent,
      '--prompt',
      launch.prompt,
    ],
    180_000,
  )
  const worktreeId = launchedWorktree(created)
  if (!worktreeId) throw new Error('Orca made the worktree without returning its id.')
  await tidy(worktreeId, ['--workspace-status', 'in-progress'])
  return newSession('orca', {
    agentId: worktreeId,
    runId: launchedRun(created) ?? worktreeId,
    kind: launch.kind,
    prompt: launch.note,
    status: 'creating',
  })
}

/** Appended to the task when the agent works in a worktree already on the pull request's branch. */
export function onBranchNote(headRef: string): string {
  return [
    'How to push from here:',
    `- You are in an existing worktree on ${headRef}, the pull request's branch. Someone may be working here too.`,
    `- First check \`git status\`. Leave alone any changes you did not make: do not stash, reset or commit them.`,
    `- origin/${headRef} has just been fetched. If ${headRef} is behind it, bring it level before you start.`,
    `- Commit your own changes, then push with \`git push origin HEAD:${headRef}\`.`,
    '- If the task rewrote history, push with `--force-with-lease`. Never use a plain `--force`.',
  ].join('\n')
}

async function readOrcaSession(session: AgentSession): Promise<AgentSession> {
  const now = new Date().toISOString()
  try {
    const sessionId = await sessionOf(session)
    if (!sessionId) return session
    const read = await orca<OrcaRead>(['agent', 'read', `orca_session_id:${sessionId}`, '--limit', '10'], 20_000)
    const next = orcaSession({ ...session, runId: sessionId }, read, now)
    await tidyAfter(session, next)
    return next
  } catch (error) {
    if (error instanceof OrcaRefused && GONE_CODES.has(error.code)) return { ...session, status: 'expired', updatedAt: now }
    throw error
  }
}

/** The run's Orca session id, or null while its agent has not reported to Orca. */
async function sessionOf(session: AgentSession): Promise<string | null> {
  const worktreeId = worktreeOf(session.agentId)
  const shared = SHARED_RUN.test(session.agentId)
  if (session.runId.startsWith(TERMINAL)) return terminalSession(worktreeId, session.runId.slice(TERMINAL.length), shared)
  if (session.runId !== worktreeId) return session.runId
  // In a worktree it shares, an agent that was there before the run started is someone else's.
  return newestIn(worktreeId, shared ? Date.parse(session.createdAt) : 0)
}

/** A terminal agent's session id, found by the pane its terminal is in. */
async function terminalSession(worktreeId: string, handle: string, shared: boolean): Promise<string | null> {
  let terminal: OrcaTerminal | undefined
  try {
    terminal = (await orca<{ terminal?: OrcaTerminal }>(['terminal', 'show', '--terminal', handle], 20_000)).terminal
  } catch (error) {
    // Handles last as long as Orca runs. After a restart the run's agent can only be told apart in a worktree of its own.
    if (error instanceof OrcaRefused && error.code === 'terminal_handle_stale' && !shared) return newestIn(worktreeId)
    throw error
  }
  if (!terminal?.tabId || !terminal.leafId) return null
  const pane = `${terminal.tabId}:${terminal.leafId}`
  return (await agentsIn(worktreeId)).find((agent) => agent.paneKey === pane)?.orcaSessionId ?? null
}

/** The newest agent in a worktree that has been active since `since`. A worktree made for a run has that run's agent alone. */
async function newestIn(worktreeId: string, since = 0): Promise<string | null> {
  const newest = [...(await agentsIn(worktreeId))]
    .filter((agent) => (agent.updatedAt ?? 0) >= since)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
  return newest?.orcaSessionId ?? null
}

async function agentsIn(worktreeId: string): Promise<OrcaListedAgent[]> {
  const listed = await orca<{ agents?: OrcaListedAgent[] }>(['agent', 'list', '--worktree', `id:${worktreeId}`], 20_000)
  return (listed.agents ?? []).filter((agent) => agent.orcaSessionId)
}

/**
 * Keeps the Orca card of a worktree made for a run in step with it: in review with the reply's first line once
 * it finishes, and marked unread when it needs an answer. A worktree the run shares is the user's, and is left alone.
 */
async function tidyAfter(before: AgentSession, after: AgentSession): Promise<void> {
  if (before.status === after.status || SHARED_RUN.test(before.agentId)) return
  if (after.status === 'finished') {
    await tidy(before.agentId, ['--workspace-status', 'in-review', ...(after.result ? ['--comment', cardLine(after.result)] : [])])
  } else if (after.status === 'waiting') {
    await tidy(before.agentId, ['--unread'])
  }
}

/** A failed card update changes nothing about the run, so it is not reported. */
async function tidy(worktreeId: string, flags: string[]): Promise<void> {
  await orca(['worktree', 'set', '--worktree', `id:${worktreeId}`, ...flags], 20_000).catch(() => undefined)
}

/** The first line of a reply, without its markup, short enough for a card. */
export function cardLine(text: string): string {
  const line =
    text
      .split('\n')
      .map((raw) => raw.replace(/[*_`#>]/g, '').trim())
      .find(Boolean) ?? ''
  return line.length > 140 ? `${line.slice(0, 139)}…` : line
}

/** Shows the run's worktree in the Orca app. */
export async function openOrcaWorktree(agentId: string): Promise<void> {
  await orca(['worktree', 'activate', '--worktree', `id:${worktreeOf(agentId)}`], 20_000)
}

/** Sends the user's answer to a run's agent through Orca's mail. A chat gets it whole; a terminal agent is told to read it. */
export async function replyToOrcaAgent(session: AgentSession, text: string): Promise<void> {
  const sessionId = await sessionOf(session)
  if (!sessionId) throw new Error('The agent has not reported to Orca yet. Try again in a moment.')
  const agent = (await agentsIn(worktreeOf(session.agentId))).find((item) => item.orcaSessionId === sessionId)
  const to = agent?.kind === 'terminal' ? await terminalHandle(worktreeOf(session.agentId), agent.paneKey) : `orca_session_id:${sessionId}`
  if (!to) throw new Error('Orca has no open terminal for this agent. Open its worktree in Orca, then try again.')
  await orca(['orchestration', 'send', '--to', to, '--type', 'question', '--subject', 'Reply from PR Dash', '--body', text], 20_000)
}

async function terminalHandle(worktreeId: string, paneKey: string | undefined): Promise<string | null> {
  if (!paneKey) return null
  const { terminals = [] } = await orca<{ terminals?: OrcaTerminal[] }>(['terminal', 'list', '--worktree', `id:${worktreeId}`], 20_000)
  return terminals.find((terminal) => `${terminal.tabId}:${terminal.leafId}` === paneKey)?.handle ?? null
}

/** The agents Orca can start on this machine. */
export async function installedOrcaAgents(): Promise<OrcaAgentChoice[]> {
  const { agents = [] } = await orca<{ agents?: Partial<OrcaAgentChoice>[] }>(['agent', 'installed'], 20_000)
  return agents.flatMap((agent) => (agent.id ? [{ id: agent.id, name: agent.name || agent.id, default: agent.default === true }] : []))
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

/** A worktree already on the branch, the most recently used first, and the main checkout only when no other is. */
export function worktreeOnBranch(worktrees: OrcaWorktree[], headRef: string): OrcaWorktree | null {
  const on = worktrees.filter((worktree) => !worktree.isArchived && worktree.branch === `refs/heads/${headRef}`)
  return (
    on.sort((a, b) => Number(a.isMainWorktree ?? false) - Number(b.isMainWorktree ?? false) || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0] ?? null
  )
}

/** The worktree a run is in. */
export function worktreeOf(agentId: string): string {
  return agentId.replace(SHARED_RUN, '')
}

/** A worktree name that is a safe branch name and does not repeat between runs. */
export function worktreeName(pr: Pick<PullRequest, 'number'>, kind: AgentKind, now = Date.now()): string {
  return `pr-${pr.number}-${kind}-${now.toString(36)}`
}

/** The new worktree's `<repoId>::<path>` id, wherever this version of Orca puts it in its answer. */
export function launchedWorktree(created: unknown): string | null {
  return stringsAt(created, ['worktreeId', 'id']).find((value) => value.includes('::')) ?? null
}

/** What to read the new agent by: its session id when Orca gave one, else `term:<handle>` for a terminal agent. */
export function launchedRun(launched: unknown): string | null {
  const id = stringsAt(launched, ['orcaSessionId'])[0]
  if (id) return id.replace(/^orca_session_id:/, '')
  const handle = stringsAt(launched, ['handle']).find((value) => value.startsWith('term_'))
  return handle ? `${TERMINAL}${handle}` : null
}

async function chosenAgent(chosen: string | null): Promise<string> {
  const agents = await installedOrcaAgents()
  if (chosen) {
    if (agents.some((agent) => agent.id === chosen)) return chosen
    throw new AgentUnavailable('unconfigured', `Orca no longer has ${chosen} installed. Pick another agent under Agents in Settings.`)
  }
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
