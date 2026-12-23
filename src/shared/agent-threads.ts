import { LOCAL_ENVIRONMENT, providerLabel, sessionActive } from './agents.ts'
import type { ModelTokens, OpenSession, SessionCache } from './machines.ts'
import type { HistorySpan } from './history.ts'
import type { AgentActivity, AgentProviderId, AgentSession, AgentSessionStatus } from './types.ts'

/** What lists a session: a provider PR Dash can start agents with, or a program open in a terminal, which its machine's station reports. */
export type ThreadSource = AgentProviderId | OpenSession['harness']

const TERMINAL_LABELS = { claude: 'Claude Code', codex: 'Codex' }

export function inTerminal(source: ThreadSource): source is OpenSession['harness'] {
  return source in TERMINAL_LABELS
}

export function sourceLabel(source: ThreadSource): string {
  return inTerminal(source) ? TERMINAL_LABELS[source] : providerLabel(source)
}

/** A session the Agents page lists from its provider's own list, whoever started it. */
export type AgentThread = {
  provider: ThreadSource
  threadId: string
  /** The T3 Code environment it runs in. Null is this machine, and every session of another provider. */
  environmentId: string | null
  /** The machine it runs on, or Cloud. Null when that is not known. */
  place: string | null
  /** It is open in a terminal on the machine the dashboard runs on. */
  here?: boolean
  title: string
  status: ShownStatus
  /** Its pull requests that are not known to be closed, whether or not they are on a list here. */
  pulls: { repo: string; number: number }[]
  /** Its page, in the form a session's link has. */
  url: string | null
  createdAt: string
  /** How long it took, once it has ended: the whole session in Inspect, and its latest run in Grok Build. */
  tookMs: number | null
  /** What it has cost in US dollars, where its provider says. */
  costUsd: number | null
  /** What it has used, by model, where that is known. */
  tokens?: ModelTokens[]
  branch?: string | null
  /** What Claude still has ready for its next reply, where that is known. */
  cache?: Pick<SessionCache, 'at' | 'until' | 'tokens'>
  /** What it is doing, what it last said, or what it asks, where its provider says. */
  activity?: AgentActivity | null
}

/** `/api/agents/threads`. A T3 Code environment is named by its id, or `local` for this machine. */
export type AgentThreads = {
  threads: AgentThread[]
  /** The T3 Code threads that stopped in the last few days, the last to stop first. Only the Agents page is given them. */
  stopped?: AgentThread[]
  /** The name of the machine each environment is on. */
  machines: Record<string, string>
  /** The environments and cloud providers still being asked, with nothing recent known. That none of their threads are here says nothing. */
  unread: string[]
  /** What each session was doing over the last day, by `sessionKey`, as the history has it. Only the Agents page is given it. */
  recent?: Record<string, HistorySpan[]>
}

export const NO_THREADS: AgentThreads = { threads: [], machines: {}, unread: [] }

/** A session's status, or `paused` for one between turns, which only a list of threads can tell from waiting for an answer. */
export type ShownStatus = AgentSessionStatus | 'paused'

/** What tells one session from every other, wherever it is listed. */
export const sessionKey = (provider: ThreadSource, environmentId: string | null, threadId: string) => `${provider}:${environmentId ?? ''}:${threadId}`
const keyOf = (thread: AgentThread) => sessionKey(thread.provider, thread.environmentId, thread.threadId)

/** Where a thread was read from, as `unread` names it. */
export function sourceOf(thread: AgentThread): string {
  return thread.provider === 't3' ? (thread.environmentId ?? LOCAL_ENVIRONMENT) : thread.provider
}

/** The threads PR Dash did not start. One it did start is listed as its session. */
export function otherThreads(threads: AgentThread[], sessions: AgentSession[]): AgentThread[] {
  const own = new Set(sessions.map((session) => sessionKey(session.provider, session.environmentId, session.agentId)))
  return threads.filter((thread) => !own.has(keyOf(thread)))
}

/** What its provider's own list says of a session PR Dash started, when it is there. */
export function threadOf(session: AgentSession, threads: AgentThread[]): AgentThread | null {
  const key = sessionKey(session.provider, session.environmentId, session.agentId)
  return threads.find((thread) => keyOf(thread) === key) ?? null
}

/** A session's own status, except that one going in T3 Code which only says it waits is shown as paused when its thread is. */
export function shownStatus(session: AgentSession, threads: AgentThread[]): ShownStatus {
  if (!sessionActive(session.status)) return session.status
  return threadOf(session, threads)?.status === 'paused' ? 'paused' : session.status
}
