import type { AgentThread } from '../shared/agent-threads.ts'
import type { AgentActivity } from '../shared/types.ts'
import { activityNote, t3Activity, type T3ActivityItem } from './agent-activity.ts'
import { t3Tool } from './t3-mcp.ts'
import { remoteThreadLink } from './t3.ts'

/** A T3 Code thread that is going, whoever started it. */
export type T3LiveThread = Pick<AgentThread, 'threadId' | 'environmentId' | 'title' | 'pulls' | 'url' | 'createdAt'> & {
  /** Waiting is for an answer from the user. Paused is between turns, such as while it watches a pull request. */
  status: 'working' | 'waiting' | 'paused'
  /** Null while its worktree is being made, and for a thread that works in the project's own folder. */
  worktree: string | null
  branch?: string | null
  /** What it is doing, what it last said, or what it asks. Read only while someone is looking. */
  activity?: AgentActivity | null
}

type ListedThread = {
  threadId?: unknown
  title?: unknown
  status?: unknown
  waitingForInput?: unknown
  relationshipToParent?: unknown
  link?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  latestRunId?: unknown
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
/** How long after someone last looked the threads' activity is still read. */
export const LOOKED_MS = 30_000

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

/** What a thread's own page says and the list does not. */
type Detail = Pick<T3LiveThread, 'worktree'> & {
  branch: string | null
  activity: AgentActivity | null
  /** The question it waited on when it was last read. */
  asks: string | null
  /** Its worktree can still come. */
  unplaced: boolean
  /** When the thread had last changed as its activity was read, or null when that has not been read. */
  activityAt: string | null
}

type Environment = {
  reading: boolean
  failed: boolean
  nextAt: number
  readAt: number
  /** When someone last looked at what the threads are doing. */
  lookedAt: number
  threads: T3LiveThread[]
  details: Map<string, Detail>
}

export type T3Threads = {
  /** What is known now of the threads going in these environments, null being the one on this machine. `activity` reads what each is doing too. */
  going(environments: (string | null)[], options?: { activity?: boolean }): T3LiveThread[]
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

  /** The question a thread waits on, which its newest messages may not say. */
  async function question(where: object, threadId: string): Promise<string | null> {
    const { requestIds = [] } = await tool<{ requestIds?: string[] }>('t3_pending_request', { ...where, threadId, action: 'list' }, 20_000)
    if (!requestIds[0]) return null
    const asked = await tool<{ questions?: { question?: string }[] }>(
      't3_pending_request',
      { ...where, threadId, action: 'read', requestId: requestIds[0] },
      20_000,
    )
    return activityNote(asked.questions?.[0]?.question)
  }

  /** One thread's detail, read again only where something may have changed. A read that fails leaves what was known. */
  async function detail(where: object, listed: ListedThread, live: { threadId: string; status: T3LiveThread['status'] }, looked: boolean, seen?: Detail) {
    const { threadId } = live
    // Without a time of its last change, it may always have changed.
    const changedAt = typeof listed.updatedAt === 'string' ? listed.updatedAt : null
    const active = looked && (!changedAt || seen?.activityAt !== changedAt)
    if (seen && !seen.unplaced && !active) return seen
    const args = active ? { view: 'activity', limit: 20, maxCharsPerItem: 400 } : { limit: 1, maxCharsPerItem: 1 }
    const [shown, asks] = await Promise.all([
      tool<{ thread?: { worktreePath?: unknown; branch?: unknown }; items?: T3ActivityItem[] }>(
        't3_thread_read',
        { ...where, threadId, ...args },
        20_000,
      ).catch(() => null),
      active && live.status === 'waiting' ? question(where, threadId).catch(() => null) : null,
    ])
    if (!shown?.thread) return seen
    const worktree = typeof shown.thread.worktreePath === 'string' ? shown.thread.worktreePath : null
    const activity = active ? t3Activity(shown.items ?? [], String(listed.latestRunId ?? '')) : null
    return {
      worktree,
      branch: typeof shown.thread.branch === 'string' ? shown.thread.branch : null,
      unplaced: !worktree && STARTING.has(String(listed.status)),
      activity: activity ? { note: activity.note ?? seen?.activity?.note ?? null, doing: activity.doing } : (seen?.activity ?? null),
      asks: active ? asks : (seen?.asks ?? null),
      activityAt: active ? changedAt : (seen?.activityAt ?? null),
    } satisfies Detail
  }

  async function read(id: string | null, environment: Environment) {
    const where = id ? { environmentId: id } : {}
    try {
      const { threads = [] } = await tool<{ threads?: ListedThread[] }>('t3_thread_list', { ...where, allProjects: true, statuses: ACTIVE, limit: 100 }, 20_000)
      const live = liveThreads(threads, id)
      const listed = new Map(threads.map((thread) => [thread.threadId, thread]))
      const looked = now() - environment.lookedAt < LOOKED_MS
      const details = new Map<string, Detail>()
      await Promise.all(
        live.map(async (thread) => {
          const found = await detail(where, listed.get(thread.threadId)!, thread, looked, environment.details.get(thread.threadId))
          if (found) details.set(thread.threadId, found)
        }),
      )
      environment.details = details
      environment.threads = live.map((thread) => {
        const { worktree = null, branch = null, activity = null, asks = null } = details.get(thread.threadId) ?? {}
        return { ...thread, worktree, branch, activity: asks ? { note: asks, doing: activity?.doing ?? null } : activity }
      })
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
    going: (environments, { activity = false } = {}) =>
      environments.flatMap((id) => {
        const environment = known.get(id) ?? {
          reading: false,
          failed: false,
          nextAt: -Infinity,
          readAt: -Infinity,
          lookedAt: -Infinity,
          threads: [],
          details: new Map(),
        }
        known.set(id, environment)
        if (activity) {
          // Someone has just started looking, so what is known lacks what each thread is doing.
          if (now() - environment.lookedAt >= LOOKED_MS && !environment.failed) environment.nextAt = -Infinity
          environment.lookedAt = now()
        }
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
