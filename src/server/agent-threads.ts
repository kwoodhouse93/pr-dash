import type { AgentThreads } from '../shared/agent-threads.ts'
import { LOCAL_ENVIRONMENT, t3ThreadUrl } from '../shared/agents.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import { machineOf } from './machine-sessions.ts'
import type { T3Threads } from './t3-threads.ts'

/** A machine is named as Settings has it. One that is not there goes by the first part of its T3 Code's address. */
function nameOf(environmentId: string | null, machines: MachineListing[], t3Origins: Record<string, string>): string | null {
  const id = machineOf({ provider: 't3', environmentId }, machines, { t3Origins, orcaNames: {} })
  const machine = machines.find((item) => item.id === id)
  if (machine) return machine.name
  const origin = environmentId ? t3Origins[environmentId] : null
  return origin ? (URL.parse(origin)?.hostname.split('.')[0] ?? null) : null
}

/**
 * Every thread going in this machine's T3 Code and in each linked one PR Dash knows the address of, for the Agents
 * page. Unlike the Machines popover's, these include threads on a machine that is not in Settings.
 */
export function agentThreads(t3Threads: T3Threads | undefined, t3Origins: Record<string, string>, machines: MachineListing[]): AgentThreads {
  const environments = [null, ...Object.keys(t3Origins)]
  const names = environments.flatMap((id) => {
    const name = nameOf(id, machines, t3Origins)
    return name ? [[id ?? LOCAL_ENVIRONMENT, name] as const] : []
  })
  const threads = t3Threads?.going(environments) ?? []
  return {
    threads: threads.map(({ worktree: _, ...thread }) => ({
      ...thread,
      // A browser paired with that machine's T3 Code shows the thread at its own address.
      url: t3ThreadUrl(thread.environmentId ? t3Origins[thread.environmentId] : null, thread.url) ?? thread.url,
    })),
    machines: Object.fromEntries(names),
    unread: (t3Threads?.unread(environments) ?? []).map((id) => id ?? LOCAL_ENVIRONMENT),
  }
}
