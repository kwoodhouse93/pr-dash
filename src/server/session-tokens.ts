import { sessionKey } from '../shared/agent-threads.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { ModelTokens, OpenSession } from '../shared/machines.ts'
import { addTokens } from '../shared/tokens.ts'
import { machineOf } from './machine-sessions.ts'
import type { T3LiveThread } from './t3-threads.ts'

export type SessionTokens = {
  /** What each of these T3 Code threads has used, by its `sessionKey`. One that cannot be told is left out. */
  ofThreads(
    threads: T3LiveThread[],
    open: Map<string, OpenSession[]>,
    machines: MachineListing[],
    t3Origins: Record<string, string>,
  ): Map<string, ModelTokens[]>
}

/**
 * T3 Code counts no tokens, but the program under each thread does. The two are joined by the worktree they work in, and
 * only when no other thread is going there, since then either could be the one. A subagent's program works in its
 * parent's worktree, so it counts towards the parent. The program may close between turns, so what it had used is
 * kept for as long as its thread is going.
 */
export function createSessionTokens(): SessionTokens {
  let known = new Map<string, Map<string, ModelTokens[]>>()
  return {
    ofThreads(threads, open, machines, t3Origins) {
      const placed = threads.flatMap((thread) => {
        const machine = machineOf({ provider: 't3', environmentId: thread.environmentId }, machines, { t3Origins, orcaNames: {} })
        return machine && thread.worktree ? [{ thread, machine, home: `${machine} ${thread.worktree}` }] : []
      })
      const sharing = new Map<string, number>()
      for (const { home } of placed) sharing.set(home, (sharing.get(home) ?? 0) + 1)
      const next: typeof known = new Map()
      for (const { thread, machine, home } of placed) {
        const key = sessionKey('t3', thread.environmentId, thread.threadId)
        const used = known.get(key) ?? new Map<string, ModelTokens[]>()
        next.set(key, used)
        if (sharing.get(home) !== 1) continue
        for (const session of open.get(machine) ?? []) {
          if (session.viaT3 && session.worktree === thread.worktree && session.tokens) used.set(`${session.harness}:${session.id}`, session.tokens)
        }
      }
      // While T3 Code or a station does not answer nothing is going, which is no reason to forget.
      if (threads.length > 0) known = next
      return new Map([...next].flatMap(([key, used]) => (used.size > 0 ? [[key, addTokens([...used.values()])] as const] : [])))
    },
  }
}
