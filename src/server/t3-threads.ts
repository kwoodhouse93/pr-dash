import type { AgentThread } from '../shared/agent-threads.ts'
import { t3Tool } from './t3-mcp.ts'
import { remoteThreadLink } from './t3.ts'

/** A T3 Code thread that is going, whoever started it. */
export type T3LiveThread = Pick<AgentThread, 'threadId' | 'environmentId' | 'title' | 'pulls' | 'url' | 'createdAt'> & {
  /** Waiting is for an answer from the user. Paused is between turns, such as while it watches a pull request. */
  status: 'working' | 'waiting' | 'paused'
  /** Null while its worktree is being made, and for a thread that works in the project's own folder. */
  worktree: string | null
}

type ListedThread = {
  threadId?: unknown
  title?: unknown
  status?: unknown
  waitingForInput?: unknown
  relationshipToParent?: unknown
  link?: unknown
  createdAt?: unknown
  pullRequests?: { repository?: unknown; number?: unknown; state?: unknown }[]
}

type Tool = <T>(name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<T>

const ACTIVE = ['preparing', 'queued', 'starting', 'running', 'waiting']
/** Until these are past, a thread may not have its worktree yet. */
const STARTING = new Set(['preparing', 'queued', 'starting'])
export const READ_MS = 10_000
/** After a read that failed, as when T3 Code is not signed in to or the other machine is off. */
export const RETRY_MS = 60_000
/** How long the last answer stands while T3 Code does not give another. */
export const STALE_MS = 60_000

/** Where a thread opens. Another machine's is addressed as a session's there is; this machine's is the link T3 Code gives. */
function pageOf(threadId: string, environmentId: string | null, link: unknown): string | null {
  if (environmentId) return remoteThreadLink(environmentId, threadId)
  return typeof link === 'string' && link.startsWith('https://') ? link : null
}

/** The threads in what `t3_thread_list` answered. A subagent works in its parent's worktree, so it is not one of its own. */
export function liveThreads(listed: ListedThread[], environmentId: string | null): Omit<T3LiveThread, 'worktree'>[] {
  return listed.flatMap((thread) => {
    if (typeof thread.threadId !== 'string' || typeof thread.status !== 'string') return []
    if (!ACTIVE.includes(thread.status) || thread.relationshipToParent === 'subagent') return []
    return [
      {
        threadId: thread.threadId,
        environmentId,
        title: typeof thread.title === 'string' && thread.title ? thread.title : 'T3 Code thread',
        status: thread.waitingForInput === true ? 'waiting' : thread.status === 'waiting' ? 'paused' : 'working',
        pulls: (thread.pullRequests ?? []).flatMap((pull) =>
          pull.state === 'open' && typeof pull.repository === 'string' && typeof pull.number === 'number'
            ? [{ repo: pull.repository, number: pull.number }]
            : [],
        ),
        url: pageOf(thread.threadId, environmentId, thread.link),
        createdAt: typeof thread.createdAt === 'string' ? thread.createdAt : new Date().toISOString(),
      } satisfies Omit<T3LiveThread, 'worktree'>,
    ]
  })
}

type Environment = { reading: boolean; failed: boolean; nextAt: number; readAt: number; threads: T3LiveThread[]; worktrees: Map<string, string | null> }

export type T3Threads = {
  /** What is known now of the threads going in these environments, null being the one on this machine. */
  going(environments: (string | null)[]): T3LiveThread[]
  /** Which of these are being read with nothing recent known, so that they gave no threads says nothing. */
  unread(environments: (string | null)[]): (string | null)[]
  /** Which of these have their threads listed. One T3 Code could not be asked about, as when it is not signed in to, has not. */
  listed(environments: (string | null)[]): (string | null)[]
}

/**
 * The threads going in each T3 Code environment asked about. Asking answers at once with what is known and reads
 * again when that is old, so T3 Code is left alone while nobody is looking. Each environment is read on its own,
 * so one that is slow to answer holds up no other.
 */
export function createT3Threads(tool: Tool = t3Tool, now: () => number = Date.now): T3Threads {
  const known = new Map<string | null, Environment>()

  async function read(id: string | null, environment: Environment) {
    const where = id ? { environmentId: id } : {}
    try {
      const { threads = [] } = await tool<{ threads?: ListedThread[] }>('t3_thread_list', { ...where, allProjects: true, statuses: ACTIVE, limit: 100 }, 20_000)
      const starting = new Set(threads.filter((thread) => STARTING.has(String(thread.status))).map((thread) => thread.threadId))
      const live = liveThreads(threads, id)
      // The list does not say where a thread works, so each new one is read once.
      const worktrees = new Map<string, string | null>()
      await Promise.all(
        live.map(async ({ threadId }) => {
          const seen = environment.worktrees.get(threadId)
          if (seen !== undefined) return worktrees.set(threadId, seen)
          const shown = await tool<{ thread?: { worktreePath?: unknown } }>(
            't3_thread_read',
            { ...where, threadId, limit: 1, maxCharsPerItem: 1 },
            20_000,
          ).catch(() => null)
          const worktree = typeof shown?.thread?.worktreePath === 'string' ? shown.thread.worktreePath : null
          if (worktree || (shown?.thread && !starting.has(threadId))) worktrees.set(threadId, worktree)
        }),
      )
      environment.worktrees = worktrees
      environment.threads = live.map((thread) => ({ ...thread, worktree: worktrees.get(thread.threadId) ?? null }))
      environment.readAt = now()
      environment.nextAt = now() + READ_MS
      environment.failed = false
    } catch {
      environment.failed = true
      environment.nextAt = now() + RETRY_MS
    } finally {
      environment.reading = false
    }
  }

  const recent = (environment: Environment) => now() - environment.readAt < STALE_MS

  return {
    going: (environments) =>
      environments.flatMap((id) => {
        const environment = known.get(id) ?? { reading: false, failed: false, nextAt: -Infinity, readAt: -Infinity, threads: [], worktrees: new Map() }
        known.set(id, environment)
        if (!environment.reading && now() >= environment.nextAt) {
          environment.reading = true
          void read(id, environment)
        }
        return recent(environment) ? environment.threads : []
      }),
    unread: (environments) =>
      environments.filter((id) => {
        const environment = known.get(id)
        return environment?.reading === true && !recent(environment)
      }),
    listed: (environments) =>
      environments.filter((id) => {
        const environment = known.get(id)
        // One not answered yet is taken to be listed, so nothing stands in for its threads for a moment first.
        return !environment?.failed || recent(environment)
      }),
  }
}
