import { sessionKey } from '../shared/agent-threads.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { SessionCache } from '../shared/machines.ts'
import { machineOf } from './machine-sessions.ts'
import type { T3LiveThread, T3StoppedThread } from './t3-threads.ts'

type Thread = Pick<T3LiveThread, 'threadId' | 'environmentId' | 'worktree' | 'createdAt'> & Pick<T3StoppedThread, 'settled'>

/**
 * What Claude still has ready for each T3 Code thread, by its `sessionKey`. T3 Code does not say which Claude session is
 * under a thread, so the two are joined by the worktree they work in, and only when no other thread is there. One the
 * user has put away has nothing to hurry for, so it is left out.
 */
export function threadCaches(
  threads: Thread[],
  caches: Map<string, SessionCache[]>,
  machines: MachineListing[],
  t3Origins: Record<string, string>,
): Map<string, SessionCache> {
  const homes = new Map<string, { thread: Thread; machine: string }[]>()
  for (const thread of threads) {
    const machine = machineOf({ provider: 't3', environmentId: thread.environmentId }, machines, { t3Origins, orcaNames: {} })
    if (!machine || !thread.worktree || thread.settled) continue
    const home = `${machine} ${thread.worktree}`
    homes.set(home, [...(homes.get(home) ?? []), { thread, machine }])
  }
  const found = new Map<string, SessionCache>()
  for (const [first, ...others] of homes.values()) {
    if (!first || others.length > 0) continue
    const { thread, machine } = first
    const cache = (caches.get(machine) ?? [])
      .filter((item) => item.tool === 'claude:t3-code' && item.worktree === thread.worktree && item.at >= Date.parse(thread.createdAt))
      .sort((left, right) => right.at - left.at)[0]
    if (cache) found.set(sessionKey('t3', thread.environmentId, thread.threadId), cache)
  }
  return found
}
