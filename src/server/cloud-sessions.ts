import type { AgentThread } from '../shared/agent-threads.ts'
import type { AgentProviderId } from '../shared/types.ts'
import { recentCursorAgents } from './cursor.ts'
import { recentInspectSessions } from './inspect.ts'

/** A cloud provider's own list of the user's sessions: every one going, and every one that ended since `since`. */
export type ListRecent = (since: number) => Promise<AgentThread[]>

export const CLOUD_READ_MS = 30_000
/** After a read that failed, as when its key is missing or turned down. */
export const CLOUD_RETRY_MS = 2 * 60_000
/** How long the last answer stands while the provider does not give another. */
export const CLOUD_STALE_MS = 5 * 60_000
/** How long a session stays listed once it has ended. */
export const CLOUD_KEPT_MS = 3 * 24 * 60 * 60_000

export type CloudSessions = {
  /** What is known now of these providers' sessions. */
  recent(providers: AgentProviderId[]): AgentThread[]
  /** Which of these are being read with nothing recent known. */
  unread(providers: AgentProviderId[]): AgentProviderId[]
}

type Known = { reading: boolean; nextAt: number; readAt: number; sessions: AgentThread[] }

/** The user's sessions at each cloud provider, whoever started them. Asking answers at once with what is known, and reads again when that is old. */
export function createCloudSessions(
  lists: Partial<Record<AgentProviderId, ListRecent>> = { inspect: recentInspectSessions, cursor: recentCursorAgents },
  now: () => number = Date.now,
): CloudSessions {
  const known = new Map<AgentProviderId, Known>()

  async function read(list: ListRecent, entry: Known) {
    try {
      entry.sessions = await list(now() - CLOUD_KEPT_MS)
      entry.readAt = now()
      entry.nextAt = now() + CLOUD_READ_MS
    } catch {
      entry.nextAt = now() + CLOUD_RETRY_MS
    } finally {
      entry.reading = false
    }
  }

  const fresh = (entry: Known) => now() - entry.readAt < CLOUD_STALE_MS

  return {
    recent: (providers) =>
      providers.flatMap((id) => {
        const list = lists[id]
        if (!list) return []
        const entry = known.get(id) ?? { reading: false, nextAt: -Infinity, readAt: -Infinity, sessions: [] }
        known.set(id, entry)
        if (!entry.reading && now() >= entry.nextAt) {
          entry.reading = true
          void read(list, entry)
        }
        return fresh(entry) ? entry.sessions : []
      }),
    unread: (providers) =>
      providers.filter((id) => {
        const entry = known.get(id)
        return entry?.reading === true && !fresh(entry)
      }),
  }
}
