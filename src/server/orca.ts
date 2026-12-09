import { execFile } from 'node:child_process'
import { sessionActive, sessionNote, type AgentHealth } from '../shared/agents.ts'
import type { AgentKind, AgentSession, AgentSessionStatus, PullRequest } from '../shared/types.ts'
import { activityNote, withActivity } from './agent-activity.ts'
import { AgentUnavailable, newSession, type AgentProvider, type AgentStart } from './agent-provider.ts'
import { worktreeNote } from './t3.ts'

/** What every `orca … --json` command prints. */
type OrcaReply<T> = { ok?: boolean; result?: T; error?: { code?: string; message?: string } }

export type OrcaRepo = { id: string; path: string; kind?: string; gitRemoteIdentity?: { canonicalKey?: string } | null }

export type OrcaWorktree = { id: string; branch?: string | null; isMainWorktree?: boolean; isArchived?: boolean; lastActivityAt?: number | null }

export type OrcaAgentChoice = { id: string; name: string; default: boolean }

/** A paired Orca server, which runs agents on another machine. */
export type OrcaEnvironment = { id: string; name: string; reachable: boolean; detail: string | null }

type OrcaStatus = { app?: { running?: boolean }; runtime?: { reachable?: boolean; appVersion?: string } }

type OrcaListedAgent = { orcaSessionId?: string; kind?: string; paneKey?: string; updatedAt?: number }

type OrcaTerminal = { handle?: string; tabId?: string; leafId?: string }

/** What `orca agent read --json` prints, as far as this reads it. */
export type OrcaRead = { state?: string; entries?: { kind?: string; role?: string; text?: string }[] }

/** Which Orca a command goes to: a paired server's id, or null for the one on this machine. */
type Where = string | null

const NOT_RUNNING = 'Orca is not running on this machine. Start it, then try again.'
const UNREACHABLE_CODES = new Set(['runtime_unavailable', 'runtime_access_denied', 'remote_runtime_unavailable'])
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
 *
 * `environmentId` is the paired Orca server the run is on, or null for this machine.
 */
export const orcaProvider: AgentProvider = {
  id: 'orca',
  health: orcaHealth,
  start: startOrcaAgent,
  read: readOrcaSession,
}

async function orcaHealth(): Promise<AgentHealth> {
  try {
    const status = await orca<OrcaStatus>(['status'], 10_000, null)
    if (!status.app?.running || !status.runtime?.reachable) return { state: 'unreachable', detail: NOT_RUNNING }
    return { state: 'ready', detail: status.runtime.appVersion ? `Orca ${status.runtime.appVersion}` : null }
  } catch (error) {
    if (error instanceof AgentUnavailable) return error.health
    return { state: 'unreachable', detail: messageOf(error) }
  }
}

async function startOrcaAgent({ pr, request, task, target }: AgentStart): Promise<AgentSession> {
  if (!REF.test(pr.headRef)) throw new Error(`Orca cannot start from the branch name ${pr.headRef}.`)
  const where = target.orcaEnvironment
  const repo = orcaRepoFor((await orca<{ repos?: OrcaRepo[] }>(['repo', 'list'], 20_000, where)).repos ?? [], pr.repo)
  if (!repo) {
    const on = where ? ' on that paired server' : ''
    throw new AgentUnavailable('unconfigured', `Orca has no project for ${pr.repo}${on}. Add its folder as a project in Orca, then try again.`)
  }
  const agent = await chosenAgent(target.orcaAgent, where)
  // On this machine the branch is fetched here. A paired server's checkout is out of reach, so its agent fetches.
  if (!where) await fetchBranch(repo.path, pr.headRef)
  const listed = await orca<{ worktrees?: OrcaWorktree[] }>(['worktree', 'list', '--repo', `id:${repo.id}`], 20_000, where)
  const existing = worktreeOnBranch(listed.worktrees ?? [], pr.headRef)
  const launch = { pr, kind: request.kind, note: sessionNote(request), name: task.name, where }
  if (existing) return startInWorktree(existing, agent, { ...launch, prompt: `${task.prompt}\n\n${onBranchNote(pr.headRef, !where)}` })
  return startInNewWorktree(repo, agent, { ...launch, prompt: `${task.prompt}\n\n${where ? remoteWorktreeNote(pr.headRef) : worktreeNote(pr.headRef)}` })
}

/** A branch origin does not have, as on a pull request from a fork, stops the start here. */
async function fetchBranch(checkout: string, headRef: string): Promise<void> {
  try {
    await exec('git', ['-C', checkout, 'fetch', '--quiet', 'origin', `+refs/heads/${headRef}:refs/remotes/origin/${headRef}`], 120_000)
  } catch (error) {
    throw new Error(`Could not fetch ${headRef} from origin in ${checkout}: ${messageOf(error)}`)
  }
}

type Launch = { pr: PullRequest; kind: AgentKind; note: string | null; name: string; prompt: string; where: Where }

async function startInWorktree(worktree: OrcaWorktree, agent: string, launch: Launch): Promise<AgentSession> {
  const launched = await orca<unknown>(
    ['agent', 'launch', '--worktree', `id:${worktree.id}`, '--agent', agent, '--prompt', launch.prompt],
    120_000,
    launch.where,
  )
  return newSession('orca', {
    agentId: `${worktree.id}#run-${Date.now().toString(36)}`,
    runId: launchedRun(launched) ?? worktree.id,
    kind: launch.kind,
    prompt: launch.note,
    status: 'creating',
    environmentId: launch.where,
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
      // A paired server's copy of the branch may be missing or stale, so its worktree starts from the default base and its agent brings it level.
      ...(launch.where ? [] : ['--base-branch', `origin/${launch.pr.headRef}`]),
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
    launch.where,
  )
  const worktreeId = launchedWorktree(created)
  if (!worktreeId) throw new Error('Orca made the worktree without returning its id.')
  await tidy(worktreeId, launch.where, ['--workspace-status', 'in-progress'])
  return newSession('orca', {
    agentId: worktreeId,
    runId: launchedRun(created) ?? worktreeId,
    kind: launch.kind,
    prompt: launch.note,
    status: 'creating',
    environmentId: launch.where,
  })
}

/** Appended to the task when the agent works in a worktree already on the pull request's branch. */
export function onBranchNote(headRef: string, fetched: boolean): string {
  return [
    'How to push from here:',
    `- You are in an existing worktree on ${headRef}, the pull request's branch. Someone may be working here too.`,
    `- First check \`git status\`. Leave alone any changes you did not make: do not stash, reset or commit them.`,
    fetched
      ? `- origin/${headRef} has just been fetched. If ${headRef} is behind it, bring it level before you start.`
      : `- Run \`git fetch origin ${headRef}\`. If ${headRef} is behind origin/${headRef}, bring it level before you start.`,
    `- Commit your own changes, then push with \`git push origin HEAD:${headRef}\`.`,
    '- If the task rewrote history, push with `--force-with-lease`. Never use a plain `--force`.',
  ].join('\n')
}

/** Appended to the task in a new worktree on a paired server, which starts from the repository's default base. */
export function remoteWorktreeNote(headRef: string): string {
  return [
    'Before you start:',
    `- This new worktree was made from the repository's default branch, not from the pull request's. Nothing in it is anyone's work yet.`,
    `- Run \`git fetch origin ${headRef}\`, then \`git reset --hard origin/${headRef}\`, so you work on the pull request's code.`,
    '',
    worktreeNote(headRef),
  ].join('\n')
}

async function readOrcaSession(session: AgentSession): Promise<AgentSession> {
  const now = new Date().toISOString()
  try {
    const sessionId = await sessionOf(session)
    if (!sessionId) return session
    const read = await orca<OrcaRead>(['agent', 'read', `orca_session_id:${sessionId}`, '--limit', '10'], 20_000, session.environmentId)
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
  const where = session.environmentId
  const shared = SHARED_RUN.test(session.agentId)
  if (session.runId.startsWith(TERMINAL)) return terminalSession(worktreeId, where, session.runId.slice(TERMINAL.length), shared)
  if (session.runId !== worktreeId) return session.runId
  // In a worktree it shares, an agent that was there before the run started is someone else's.
  return newestIn(worktreeId, where, shared ? Date.parse(session.createdAt) : 0)
}

/** A terminal agent's session id, found by the pane its terminal is in. */
async function terminalSession(worktreeId: string, where: Where, handle: string, shared: boolean): Promise<string | null> {
  let terminal: OrcaTerminal | undefined
  try {
    terminal = (await orca<{ terminal?: OrcaTerminal }>(['terminal', 'show', '--terminal', handle], 20_000, where)).terminal
  } catch (error) {
    // Handles last as long as Orca runs. After a restart the run's agent can only be told apart in a worktree of its own.
    if (error instanceof OrcaRefused && error.code === 'terminal_handle_stale' && !shared) return newestIn(worktreeId, where)
    throw error
  }
  if (!terminal?.tabId || !terminal.leafId) return null
  const pane = `${terminal.tabId}:${terminal.leafId}`
  return (await agentsIn(worktreeId, where)).find((agent) => agent.paneKey === pane)?.orcaSessionId ?? null
}

/** The newest agent in a worktree that has been active since `since`. A worktree made for a run has that run's agent alone. */
async function newestIn(worktreeId: string, where: Where, since = 0): Promise<string | null> {
  const newest = [...(await agentsIn(worktreeId, where))]
    .filter((agent) => (agent.updatedAt ?? 0) >= since)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
  return newest?.orcaSessionId ?? null
}

async function agentsIn(worktreeId: string, where: Where): Promise<OrcaListedAgent[]> {
  const listed = await orca<{ agents?: OrcaListedAgent[] }>(['agent', 'list', '--worktree', `id:${worktreeId}`], 20_000, where)
  return (listed.agents ?? []).filter((agent) => agent.orcaSessionId)
}

/**
 * Keeps the Orca card of a worktree made for a run in step with it: in review with the reply's first line once
 * it finishes, and marked unread when it needs an answer. A worktree the run shares is the user's, and is left alone.
 */
async function tidyAfter(before: AgentSession, after: AgentSession): Promise<void> {
  if (before.status === after.status || SHARED_RUN.test(before.agentId)) return
  if (after.status === 'finished') {
    await tidy(before.agentId, before.environmentId, ['--workspace-status', 'in-review', ...(after.result ? ['--comment', cardLine(after.result)] : [])])
  } else if (after.status === 'waiting') {
    await tidy(before.agentId, before.environmentId, ['--unread'])
  }
}

/** A failed card update changes nothing about the run, so it is not reported. */
async function tidy(worktreeId: string, where: Where, flags: string[]): Promise<void> {
  await orca(['worktree', 'set', '--worktree', `id:${worktreeId}`, ...flags], 20_000, where).catch(() => undefined)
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
export async function openOrcaWorktree(session: AgentSession): Promise<void> {
  await orca(['worktree', 'activate', '--worktree', `id:${worktreeOf(session.agentId)}`], 20_000, session.environmentId)
}

/** Sends the user's answer to a run's agent through Orca's mail. A chat gets it whole; a terminal agent is told to read it. */
export async function replyToOrcaAgent(session: AgentSession, text: string): Promise<void> {
  const where = session.environmentId
  const worktreeId = worktreeOf(session.agentId)
  const sessionId = await sessionOf(session)
  if (!sessionId) throw new Error('The agent has not reported to Orca yet. Try again in a moment.')
  const agent = (await agentsIn(worktreeId, where)).find((item) => item.orcaSessionId === sessionId)
  const to = agent?.kind === 'terminal' ? await terminalHandle(worktreeId, where, agent.paneKey) : `orca_session_id:${sessionId}`
  if (!to) throw new Error('Orca has no open terminal for this agent. Open its worktree in Orca, then try again.')
  await orca(['orchestration', 'send', '--to', to, '--type', 'question', '--subject', 'Reply from PR Dash', '--body', text], 20_000, where)
}

async function terminalHandle(worktreeId: string, where: Where, paneKey: string | undefined): Promise<string | null> {
  if (!paneKey) return null
  const { terminals = [] } = await orca<{ terminals?: OrcaTerminal[] }>(['terminal', 'list', '--worktree', `id:${worktreeId}`], 20_000, where)
  return terminals.find((terminal) => `${terminal.tabId}:${terminal.leafId}` === paneKey)?.handle ?? null
}

/** Whether a run's worktree is one PR Dash made and may remove: not the user's, and not still at work. */
export function removable(session: AgentSession): boolean {
  return session.provider === 'orca' && !SHARED_RUN.test(session.agentId) && !sessionActive(session.status) && session.status !== 'expired'
}

/**
 * Removes a worktree PR Dash made for a run, with its branch when Git can prove that branch merged. Nothing is
 * forced: Orca refuses a worktree with changes in it, and that one stays. True once the worktree is gone.
 */
export async function removeOrcaWorktree(session: AgentSession): Promise<boolean> {
  try {
    await orca(['worktree', 'rm', '--worktree', `id:${worktreeOf(session.agentId)}`, '--delete-branch'], 60_000, session.environmentId)
    return true
  } catch (error) {
    if (error instanceof OrcaRefused && error.code === 'selector_not_found') return true
    return false
  }
}

/** The agents Orca can start on this machine, or on a paired server. */
export async function installedOrcaAgents(where: Where = null): Promise<OrcaAgentChoice[]> {
  const { agents = [] } = await orca<{ agents?: Partial<OrcaAgentChoice>[] }>(['agent', 'installed'], 20_000, where)
  return agents.flatMap((agent) => (agent.id ? [{ id: agent.id, name: agent.name || agent.id, default: agent.default === true }] : []))
}

/** The Orca servers this machine's Orca is paired with, and whether each answers now. */
export async function orcaEnvironments(): Promise<OrcaEnvironment[]> {
  const { environments = [] } = await orca<{ environments?: { id?: string; name?: string }[] }>(['environment', 'list'], 10_000, null)
  return Promise.all(
    environments.flatMap((environment) =>
      environment.id
        ? [
            orca<OrcaStatus>(['status'], 10_000, environment.id).then(
              (status) => ({
                id: environment.id as string,
                name: environment.name || (environment.id as string),
                reachable: status.runtime?.reachable === true,
                detail: status.runtime?.reachable ? null : 'Orca there is not answering.',
              }),
              (error) => ({ id: environment.id as string, name: environment.name || (environment.id as string), reachable: false, detail: messageOf(error) }),
            ),
          ]
        : [],
    ),
  )
}

/** The session, brought up to date from what Orca read back for its agent. */
export function orcaSession(session: AgentSession, read: OrcaRead, now: string): AgentSession {
  const status = orcaStatus(read.state)
  const reply = [...(read.entries ?? [])].reverse().find((entry) => entry.kind === 'message' && entry.role === 'assistant')
  const text = reply?.text?.trim() || null
  const next = {
    ...session,
    status,
    result: status === 'running' ? session.result : (text ?? session.result),
    updatedAt: now,
  }
  return withActivity(next, { note: activityNote(text), doing: null })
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

async function chosenAgent(chosen: string | null, where: Where): Promise<string> {
  const agents = await installedOrcaAgents(where)
  if (chosen) {
    if (agents.some((agent) => agent.id === chosen)) return chosen
    throw new AgentUnavailable('unconfigured', `Orca there does not have ${chosen} installed. Pick another agent under Agents in Settings.`)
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

async function orca<T>(args: string[], timeoutMs: number, where: Where): Promise<T> {
  let stdout: string
  try {
    stdout = await exec(process.env.ORCA_BIN || 'orca', [...args, ...(where ? ['--environment', where] : []), '--json'], timeoutMs)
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
  if (UNREACHABLE_CODES.has(code)) throw new AgentUnavailable('unreachable', where ? message.slice(0, 400) : NOT_RUNNING)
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
