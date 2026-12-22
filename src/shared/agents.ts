import { checkPhase, selectChecks } from './ci.ts'
import { cursorLinks } from './cursor.ts'
import type { AgentKind, AgentProviderId, AgentRouting, AgentSession, AgentSessionStatus, Check, PullRequest } from './types.ts'

export const AGENT_PROVIDERS: { id: AgentProviderId; label: string }[] = [
  { id: 'cursor', label: 'Grok Build' },
  { id: 'inspect', label: 'Inspect' },
  { id: 't3', label: 'T3 Code' },
  { id: 'orca', label: 'Orca' },
]

export const DEFAULT_ROUTING: AgentRouting = { defaultProvider: 'cursor', repos: {} }

export function isAgentProvider(value: unknown): value is AgentProviderId {
  return AGENT_PROVIDERS.some((provider) => provider.id === value)
}

export function providerLabel(id: AgentProviderId): string {
  return AGENT_PROVIDERS.find((provider) => provider.id === id)?.label ?? id
}

/** Its agents run in the provider's own cloud, and each has a page on the web from the start. */
export function isCloudProvider(id: AgentProviderId): boolean {
  return id === 'cursor' || id === 'inspect'
}

/** False for a provider switched off in Settings, which starts no agent. */
export function providerEnabled(routing: AgentRouting | null | undefined, id: AgentProviderId): boolean {
  return !routing?.disabledProviders?.includes(id)
}

/** The provider that starts agents for this repository. One set to a provider that is switched off follows the default. */
export function providerFor(routing: AgentRouting | null | undefined, repo: string | null): AgentProviderId {
  const chosen = routing ?? DEFAULT_ROUTING
  const own = repo ? chosen.repos[repo] : undefined
  return own && providerEnabled(chosen, own) ? own : chosen.defaultProvider
}

/** The repositories set to a provider that is switched off, which follow the default until one or the other changes. */
export function strandedRepos(routing: AgentRouting | null | undefined): string[] {
  if (!routing) return []
  return Object.keys(routing.repos).filter((repo) => !providerEnabled(routing, routing.repos[repo]!))
}

/** The providers to offer in place of one that cannot start an agent, in the order to try them. */
export function fallbackOrder(routing: AgentRouting, failed: AgentProviderId): AgentProviderId[] {
  const ids = AGENT_PROVIDERS.map((provider) => provider.id)
  const order = routing.fallbackProvider ? [routing.fallbackProvider, ...ids.filter((id) => id !== routing.fallbackProvider)] : ids
  return order.filter((id) => id !== failed && providerEnabled(routing, id))
}

/** The provider to try a failed run again with: the chosen fallback, or the repository's own when there is none or it is the one that failed. */
export function againProvider(routing: AgentRouting, repo: string, failed: AgentProviderId): AgentProviderId {
  const { fallbackProvider } = routing
  return fallbackProvider && fallbackProvider !== failed && providerEnabled(routing, fallbackProvider) ? fallbackProvider : providerFor(routing, repo)
}

/**
 * Where T3 Code sends the browser once the user has answered its approval page for PR Dash's sign-in.
 * It is outside `/api` because it arrives from T3 Code's page, which the API refuses as another site.
 */
export const T3_CONNECTED_PATH = '/agents/t3/connected'

/** The code inside a pairing link, for a T3 Code page that asks for one. Null when the link carries none. */
export function pairingCode(pairUrl: string): string | null {
  try {
    return new URLSearchParams(new URL(pairUrl).hash.slice(1)).get('token')
  } catch {
    return null
  }
}

/** A repository's environment setting that means this machine, whatever the default is. */
export const LOCAL_ENVIRONMENT = 'local'

/**
 * The T3 Code environment a repository's threads start in, or null for this machine.
 * `repo` is the repository's own setting: an environment, `LOCAL_ENVIRONMENT`, or null to follow `fallback`.
 */
export function environmentFor(fallback: string | null, repo: string | null): string | null {
  const chosen = repo ?? fallback
  return !chosen || chosen === LOCAL_ENVIRONMENT ? null : chosen
}

/** Another machine's T3 Code that the one on this machine is linked to. */
export type T3Environment = {
  id: string
  label: string
  /** Where it answers, without the scheme. Null when T3 Code gave no address. */
  host: string | null
  reachable: boolean
  /** Why it is not reachable. */
  detail: string | null
  /** The SSH login a pairing link for it was last made through, to offer again. Null before the first. */
  ssh: string | null
}

export function environmentName(environment: Pick<T3Environment, 'label' | 'host'>): string {
  return environment.host ? `${environment.label} (${environment.host})` : environment.label
}

/** Whether a provider can be used, and why not. */
export type AgentHealth =
  | { state: 'ready'; detail: string | null }
  /** Something the user has to set up: a key, the command, a checkout folder. */
  | { state: 'unconfigured'; detail: string }
  /** Set up, but not answering now. */
  | { state: 'unreachable'; detail: string }

/**
 * What Settings has to ask the providers for, which takes a while. The choices themselves, which provider,
 * environment and folder, come with the snapshot as its routing and are there at once.
 */
export type AgentChecks = {
  /** The address of the T3 Code running on this machine, or null when none is. */
  t3Origin: string | null
  providers: { id: AgentProviderId; health: AgentHealth }[]
  t3: {
    /** When PR Dash's own sign-in to T3 Code runs out. Null when it is not signed in. Threads on another environment need it. */
    connectedUntil: string | null
    /** The environments the T3 Code on this machine is linked to. */
    environments: T3Environment[]
    /** Why T3 Code could not say what it is linked to, or null. While set, `environments` is empty and says nothing about the links. */
    environmentsProblem: string | null
  }
  orca: {
    /** The agents Orca can start on this machine. Empty when Orca did not answer. */
    agents: { id: string; name: string; default: boolean }[]
    /** The Orca servers this machine's Orca is paired with, and whether each answers. */
    environments: { id: string; name: string; reachable: boolean; detail: string | null }[]
  }
  /** What T3 Code said about each repository, for the environment and folder it had then. */
  repos: Record<
    string,
    {
      /** The environment that was asked: where the repository's threads started then. Null is this machine. */
      environmentId: string | null
      /** The project T3 Code has for this repository there. On this machine it is used when no folder is set. */
      project: { title: string; folder: string } | null
      /** The folder set by hand that was checked, or null when none was set. */
      checkout: string | null
      /** Why T3 Code cannot use that folder, or null. */
      checkoutProblem: string | null
    }
  >
}

const STATUS_RANK: Record<AgentSessionStatus, number> = {
  waiting: 0,
  running: 1,
  creating: 2,
  failed: 3,
  finished: 4,
  cancelled: 5,
  expired: 6,
}

/** Still going, so a refresh reads it again. A session waiting for an answer is still going. */
export function sessionActive(status: AgentSessionStatus): boolean {
  return status === 'creating' || status === 'running' || status === 'waiting'
}

export function sessionStatusLabel(status: AgentSessionStatus): string {
  switch (status) {
    case 'creating':
      return 'Creating'
    case 'running':
      return 'Running'
    case 'waiting':
      return 'Needs input'
    case 'finished':
      return 'Finished'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
    case 'expired':
      return 'Expired'
  }
}

export type AgentsSummary = { running: number; waiting: number; label: string }

/** How many agents are at work and how many wait for an answer, in the few words a button has room for. One between turns is neither. */
export function agentsSummary(statuses: (AgentSessionStatus | 'paused')[]): AgentsSummary {
  const running = statuses.filter((status) => status === 'creating' || status === 'running').length
  const waiting = statuses.filter((status) => status === 'waiting').length
  const parts = [running > 0 ? `${running} running` : null, waiting > 0 ? `${waiting} waiting for you` : null].filter(Boolean)
  return { running, waiting, label: parts.length > 0 ? `Agents: ${parts.join(', ')}` : 'Agents' }
}

export function leadingStatus(statuses: AgentSessionStatus[]): AgentSessionStatus | null {
  if (statuses.length === 0) return null
  return [...statuses].sort((left, right) => STATUS_RANK[left] - STATUS_RANK[right])[0] ?? null
}

/**
 * A T3 Code thread's page in the T3 Code that runs on this machine, from the link T3 Code gives for it.
 * `origin` is that T3 Code's address, known once this browser is paired with it. Null without one.
 */
export function t3ThreadUrl(origin: string | null | undefined, link: string | null): string | null {
  if (!origin || !link) return null
  try {
    const { pathname } = new URL(link)
    return pathname.startsWith('/threads/') ? new URL(pathname, origin).toString() : null
  } catch {
    return null
  }
}

/**
 * Where a session opens. `webUrl` is a page to show in a tab. `appUrl` hands off to the provider's own app.
 * A T3 Code thread only has a page to show once this browser is paired with T3 Code; until then its link hands off.
 */
export function sessionLinks(
  session: Pick<AgentSession, 'provider' | 'agentId' | 'url'> & Partial<Pick<AgentSession, 'environmentId'>>,
  t3Origin?: string | null,
): { webUrl: string | null; appUrl: string | null } {
  // One that is still being started has nowhere to open yet.
  if (isStartingSession(session)) return { webUrl: null, appUrl: null }
  if (session.provider === 'cursor') {
    const links = cursorLinks(session.agentId)
    return { webUrl: session.url ?? links.webUrl, appUrl: links.desktopUrl }
  }
  if (session.provider === 'inspect') return { webUrl: session.url, appUrl: null }
  // Orca has no address for a run. It is opened by asking the server to show its worktree.
  if (session.provider === 'orca') return { webUrl: null, appUrl: null }
  // A thread on another environment has no page in the T3 Code on this machine.
  const local = session.environmentId ? null : t3ThreadUrl(t3Origin, session.url)
  return local ? { webUrl: local, appUrl: session.url } : { webUrl: session.url, appUrl: null }
}

/** A review thread, trimmed to what an agent needs in order to fix it. */
export type ThreadFix = {
  /** GitHub's node ID for the review thread, used to reply to and resolve it. */
  id: string | null
  path: string | null
  line: number | null
  startLine: number | null
  url: string | null
  outdated: boolean
  diffHunk: string | null
  /** Earlier comments or a long diff were left out. */
  truncated: boolean
  comments: { author: string | null; body: string }[]
}

export type AgentRequest =
  | { kind: 'conflict' }
  | { kind: 'ci' }
  | { kind: 'prompt'; prompt: string }
  /** One review thread. A run tried again sends its ID and no comments: the server reads the thread from GitHub. */
  | { kind: 'thread'; thread: ThreadFix; prompt: string | null }
  /** Every unresolved review thread. The browser sends none: the server reads them from GitHub when the agent starts. */
  | { kind: 'threads'; threads?: ThreadFix[] }
  /**
   * Every unresolved review thread across the stack, sent for its bottom pull request.
   * The browser sends none: the server reads the stack and its threads when the agent starts.
   */
  | { kind: 'stack-threads'; stack?: StackThreads[] }
  /** A code tour: the agent reads the change and answers with steps through it. It changes nothing. */
  | { kind: 'tour' }

/** One pull request of a stack, bottom first, with its unresolved threads. */
export type StackThreads = { pr: PullRequest; threads: ThreadFix[] }

export const PROMPT_LIMIT = 8000
const THREAD_COMMENTS = 30
const THREAD_BODY = 6000
const THREAD_HUNK = 16_000
const THREAD_PATH = 500

const KIND_LABEL: Record<AgentKind, string> = {
  conflict: 'Merge conflict',
  ci: 'CI failure',
  prompt: 'Prompt',
  thread: 'Review thread',
  threads: 'Review threads',
  'stack-threads': 'Stack review threads',
  tour: 'Code tour',
}

const KIND_WORK: Record<AgentKind, string> = {
  conflict: 'is resolving the merge conflict on this pull request.',
  ci: 'is investigating the failing checks on this pull request.',
  prompt: 'is working on this pull request.',
  thread: 'is fixing a review thread on this pull request.',
  threads: 'is working through the unresolved review threads on this pull request.',
  'stack-threads': 'is working through the unresolved review threads across this stack.',
  tour: 'is writing a code tour of this pull request.',
}

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === 'string' && Object.hasOwn(KIND_LABEL, value)
}

/** The desktop app is built with its own copy of this, so it can meet a kind from a newer server that it does not know. */
export function agentKindLabel(kind: AgentKind): string {
  return KIND_LABEL[kind] ?? 'Agent'
}

export function agentWork(kind: AgentKind, provider: AgentProviderId = 'cursor'): string {
  return `${providerLabel(provider)} ${KIND_WORK[kind]}`
}

export function failingChecks(pr: PullRequest): Check[] {
  return selectChecks(pr.checks).filter((check) => checkPhase(check) === 'fail')
}

export function activeSession(pr: PullRequest, kind: AgentKind): AgentSession | null {
  return (pr.agentSessions ?? []).find((session) => session.kind === kind && sessionActive(session.status)) ?? null
}

/**
 * Why this agent cannot start on this pull request, or null when it can.
 * A shortcut runs once at a time on a pull request. Prompts and review-thread fixes can run side by side.
 */
export function agentBlocker(pr: PullRequest, request: AgentRequest): string | null {
  switch (request.kind) {
    case 'conflict':
      if (!pr.conflict) return 'That pull request no longer has a merge conflict.'
      if (activeSession(pr, 'conflict')) return 'An agent is already resolving this conflict.'
      return null
    case 'ci':
      if (failingChecks(pr).length === 0) return 'That pull request has no failing checks.'
      if (activeSession(pr, 'ci')) return 'An agent is already investigating these checks.'
      return null
    case 'prompt':
      if (!request.prompt.trim()) return 'Write a prompt for the agent.'
      if (request.prompt.length > PROMPT_LIMIT) return `Keep the prompt under ${PROMPT_LIMIT.toLocaleString('en-US')} characters.`
      return null
    case 'thread':
      if (!request.thread.comments.some((comment) => comment.body.trim())) return 'That thread has nothing for an agent to fix.'
      if (request.prompt && request.prompt.length > PROMPT_LIMIT) return `Keep the prompt under ${PROMPT_LIMIT.toLocaleString('en-US')} characters.`
      return null
    case 'threads':
      if ((request.threads?.length ?? pr.unresolvedCount) === 0) return 'That pull request has no unresolved review threads.'
      if (activeSession(pr, 'threads')) return 'An agent is already working through these threads.'
      return null
    case 'stack-threads':
      if (request.stack && request.stack.length < 2) return 'That pull request is not part of a stack.'
      if (request.stack && !request.stack.some((item) => item.threads.length)) return 'That stack has no unresolved review threads.'
      if (activeSession(pr, 'stack-threads')) return 'An agent is already working through the threads on this stack.'
      return null
    case 'tour':
      if (activeSession(pr, 'tour')) return 'An agent is already writing a tour of this pull request.'
      return null
  }
}

/**
 * What to ask for to try a failed run again, or null when there is nothing to try: it did not fail, the same work
 * has been started since, or the pull request no longer needs it.
 */
export function againRequest(pr: PullRequest, session: AgentSession): AgentRequest | null {
  if (session.status !== 'failed' || pr.fromFork) return null
  const own = session.kind === 'prompt' || session.kind === 'thread'
  const since = (pr.agentSessions ?? []).some(
    (other) =>
      other.kind === session.kind &&
      other.createdAt > session.createdAt &&
      (!own || (other.prompt === session.prompt && (other.threadId ?? null) === (session.threadId ?? null))),
  )
  if (since) return null
  if (session.kind === 'thread') {
    if (!session.threadId) return null
    // The note is the thread's place, then whatever the user added.
    const [place = '', ...extra] = (session.prompt ?? '').split('\n\n')
    const thread = {
      id: session.threadId,
      path: place,
      line: null,
      startLine: null,
      url: null,
      outdated: false,
      diffHunk: null,
      truncated: false,
      comments: [],
    }
    return { kind: 'thread', thread, prompt: extra.join('\n\n') || null }
  }
  const request: AgentRequest = session.kind === 'prompt' ? { kind: 'prompt', prompt: session.prompt ?? '' } : { kind: session.kind }
  return agentBlocker(pr, request) ? null : request
}

/** Text stored on the session so the Agents column can say what was asked. */
export function sessionNote(request: AgentRequest): string | null {
  if (request.kind === 'prompt') return request.prompt.trim()
  if (request.kind === 'threads') {
    const count = request.threads?.length
    return count ? `${count} unresolved thread${count === 1 ? '' : 's'}` : 'Unresolved threads'
  }
  if (request.kind === 'stack-threads') {
    if (!request.stack) return 'Unresolved threads across the stack'
    const count = request.stack.reduce((sum, item) => sum + item.threads.length, 0)
    return `${count} unresolved thread${count === 1 ? '' : 's'} across ${request.stack.length} pull requests`
  }
  // A desktop app built before a kind existed names the agent by this, not by the kind.
  if (request.kind === 'tour') return 'Code tour'
  if (request.kind !== 'thread') return null
  const extra = request.prompt?.trim()
  const place = threadPlace(request.thread)
  return extra ? `${place}\n\n${extra}` : place
}

const STARTING_ID = 'starting:'
let startingCount = 0

/**
 * A session to show from the moment an agent is asked for. The provider can take a while to make the real
 * one: it may fetch the branch and set up a worktree first. This one stands in for it until then.
 */
export function startingSession(request: AgentRequest, provider: AgentProviderId, now = new Date()): AgentSession {
  const at = now.toISOString()
  return {
    provider,
    agentId: `${STARTING_ID}${++startingCount}`,
    runId: '',
    kind: request.kind,
    prompt: sessionNote(request),
    threadId: request.kind === 'thread' ? request.thread.id : null,
    status: 'creating',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: at,
    updatedAt: at,
  }
}

export function isStartingSession(session: Pick<AgentSession, 'agentId'>): boolean {
  return session.agentId.startsWith(STARTING_ID)
}

/** These pull requests with the sessions still being started put on the ones they are for, newest first as the rest are. */
export function withStartingSessions<T extends Pick<PullRequest, 'key' | 'agentSessions'>>(prs: T[], starting: { key: string; session: AgentSession }[]): T[] {
  if (starting.length === 0) return prs
  return prs.map((pr) => {
    const own = starting.filter((item) => item.key === pr.key).map((item) => item.session)
    return own.length > 0 ? { ...pr, agentSessions: [...own.reverse(), ...(pr.agentSessions ?? [])] } : pr
  })
}

const STARTING = 'pr-dash-agent='

/**
 * The address of the empty tab the dashboard opens for an agent it is about to start.
 * It names the pull request and what was asked, so the desktop app can file the tab before the agent exists.
 * `from` is where on the page the agent was started, so the app can show the task leaving from there.
 */
export function startingTabUrl(key: string, request: AgentRequest, from?: PressBox | null): string {
  const note = sessionNote(request)?.split('\n')[0]?.trim() || null
  const box = from ? [from.x, from.y, from.width, from.height].map(Math.round) : undefined
  return `about:blank#${STARTING}${encodeURIComponent(JSON.stringify({ key, kind: request.kind, prompt: note, from: box }))}`
}

/** A place on a page, measured from the top left of what can be seen. */
export type PressBox = { x: number; y: number; width: number; height: number }

export type StartingAgent = { key: string; kind: AgentKind; prompt: string | null; from?: PressBox | null }

export function startingAgent(url: string): StartingAgent | null {
  if (!url.startsWith(`about:blank#${STARTING}`)) return null
  try {
    const { key, kind, prompt, from } = JSON.parse(decodeURIComponent(url.slice(url.indexOf('=') + 1))) as Record<string, unknown>
    if (typeof key !== 'string' || !isAgentKind(kind)) return null
    const box = Array.isArray(from) && from.length === 4 && from.every((part) => typeof part === 'number' && Number.isFinite(part)) ? (from as number[]) : null
    return {
      key,
      kind,
      prompt: typeof prompt === 'string' ? prompt : null,
      from: box ? { x: box[0]!, y: box[1]!, width: box[2]!, height: box[3]! } : null,
    }
  } catch {
    return null
  }
}

export function threadPlace(thread: ThreadFix): string {
  const path = thread.path?.trim() || 'Discussion'
  if (thread.startLine && thread.line && thread.startLine !== thread.line) return `${path}:${thread.startLine}-${thread.line}`
  if (thread.line) return `${path}:${thread.line}`
  return path
}

export function parseAgentRequest(body: unknown): AgentRequest | null {
  if (!body || typeof body !== 'object') return null
  const { kind, prompt, thread } = body as { kind?: unknown; prompt?: unknown; thread?: unknown }
  if (kind === 'conflict' || kind === 'ci' || kind === 'threads' || kind === 'stack-threads' || kind === 'tour') return { kind }
  if (kind === 'prompt' && typeof prompt === 'string') return { kind, prompt }
  if (kind === 'thread') {
    const parsed = parseThreadFix(thread)
    if (!parsed) return null
    return { kind, thread: parsed, prompt: typeof prompt === 'string' ? prompt : null }
  }
  return null
}

function parseThreadFix(value: unknown): ThreadFix | null {
  if (!value || typeof value !== 'object') return null
  const thread = value as Record<string, unknown>
  if (!Array.isArray(thread.comments)) return null
  const id = thread.id == null ? null : typeof thread.id === 'string' && /^[\w-]{1,200}$/.test(thread.id) ? thread.id : undefined
  if (id === undefined) return null
  const path = clipText(thread.path, THREAD_PATH)
  const url = clipText(thread.url, THREAD_PATH)
  const line = clipLine(thread.line)
  const startLine = clipLine(thread.startLine)
  const hunk = clipText(thread.diffHunk, THREAD_HUNK)
  if (path === undefined || url === undefined || line === undefined || startLine === undefined || hunk === undefined) return null
  if (typeof thread.outdated !== 'boolean') return null
  let truncated = thread.truncated === true
  const raw = thread.comments
  if (raw.length > THREAD_COMMENTS) truncated = true
  const comments: ThreadFix['comments'] = []
  for (const item of raw.slice(0, THREAD_COMMENTS)) {
    if (!item || typeof item !== 'object') return null
    const comment = item as { author?: unknown; body?: unknown }
    if (comment.author !== null && typeof comment.author !== 'string') return null
    if (typeof comment.body !== 'string') return null
    const body = comment.body.length > THREAD_BODY ? comment.body.slice(0, THREAD_BODY) : comment.body
    if (body.length !== comment.body.length) truncated = true
    comments.push({ author: comment.author ?? null, body })
  }
  const diffHunk = hunk === null ? null : hunk.text
  if (hunk?.clipped) truncated = true
  return {
    id,
    path: path?.text ?? null,
    line,
    startLine,
    url: url?.text ?? null,
    outdated: thread.outdated,
    diffHunk,
    truncated,
    comments,
  }
}

export function clipLine(value: unknown): number | null | undefined {
  if (value == null) return null
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 1_000_000) return value
  return undefined
}

function clipText(value: unknown, limit: number): { text: string; clipped: boolean } | null | undefined {
  if (value == null) return null
  if (typeof value !== 'string') return undefined
  if (value.length <= limit) return { text: value, clipped: false }
  return { text: value.slice(0, limit), clipped: true }
}

/** Agents start from the repository's copy of the branch and push back to it, which a fork's branch is not. */
export function forkAgentNote(number: number): string {
  return `#${number}'s branch is on a fork, so an agent cannot work on it from here.`
}

/** The first line of prose in some Markdown, without its markup. */
export function firstLine(text: string): string {
  for (const raw of text.split('\n')) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[*`]|~~/g, '')
      .trim()
    if (line && !/^[-=_]{3,}$/.test(line)) return line
  }
  return ''
}

/** What to call a session: the first line of its prompt, or the job it was given. */
export function sessionTitle(session: Pick<AgentSession, 'kind' | 'prompt'>): string {
  return session.kind === 'prompt' && session.prompt ? firstLine(session.prompt) : agentKindLabel(session.kind)
}
