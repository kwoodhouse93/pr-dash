import { sessionActive } from './agents.ts'
import type { AgentSession, AgentSessionStatus } from './types.ts'

/** A T3 Code thread that is going, as the Agents page lists it. */
export type AgentThread = {
  threadId: string
  /** The T3 Code environment it runs in. Null is this machine. */
  environmentId: string | null
  title: string
  /** Waiting is for an answer from the user. Paused is between turns, such as while it watches a pull request. */
  status: 'working' | 'waiting' | 'paused'
  /** Its open pull requests, whether or not they are on a list here. */
  pulls: { repo: string; number: number }[]
  /** Its page, in the form a session's link has. */
  url: string | null
  createdAt: string
}

/** `/api/agents/threads`. An environment is named by its id, or `local` for this machine. */
export type AgentThreads = {
  threads: AgentThread[]
  /** The name of the machine each environment is on. */
  machines: Record<string, string>
  /** The environments still being asked, with nothing recent known. That none of their threads are here says nothing. */
  unread: string[]
}

export const NO_THREADS: AgentThreads = { threads: [], machines: {}, unread: [] }

/** A session's status, or `paused` for one between turns, which only a list of threads can tell from waiting for an answer. */
export type ShownStatus = AgentSessionStatus | 'paused'

const threadKey = (environmentId: string | null, threadId: string) => `${environmentId ?? ''}:${threadId}`

/** The threads PR Dash did not start. One it did start is listed as its session. */
export function otherThreads(threads: AgentThread[], sessions: AgentSession[]): AgentThread[] {
  const own = new Set(sessions.filter((session) => session.provider === 't3').map((session) => threadKey(session.environmentId, session.agentId)))
  return threads.filter((thread) => !own.has(threadKey(thread.environmentId, thread.threadId)))
}

export function threadStatus(thread: AgentThread): ShownStatus {
  return thread.status === 'working' ? 'running' : thread.status
}

/** A session's own status, except that one going in T3 Code which only says it waits is shown as paused when its thread is. */
export function shownStatus(session: AgentSession, threads: AgentThread[]): ShownStatus {
  if (session.provider !== 't3' || !sessionActive(session.status)) return session.status
  const key = threadKey(session.environmentId, session.agentId)
  return threads.some((thread) => thread.status === 'paused' && threadKey(thread.environmentId, thread.threadId) === key) ? 'paused' : session.status
}
