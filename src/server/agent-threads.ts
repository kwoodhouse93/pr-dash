import type { AgentThread, AgentThreads } from '../shared/agent-threads.ts'
import { sessionKey } from '../shared/agent-threads.ts'
import { AGENT_PROVIDERS, isCloudProvider, LOCAL_ENVIRONMENT, providerEnabled, t3ThreadUrl } from '../shared/agents.ts'
import { HOST_MACHINE_ID, type MachineListing } from '../shared/machine-list.ts'
import type { OpenSession, SessionCache } from '../shared/machines.ts'
import type { AgentRouting, PullRequest } from '../shared/types.ts'
import type { CloudSessions } from './cloud-sessions.ts'
import { machineOf, startedByHand, t3Machines } from './machine-sessions.ts'
import { threadCaches } from './session-caches.ts'
import type { SessionTokens } from './session-tokens.ts'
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
 * What each provider lists as the user's, for the Agents page: every thread going in this machine's T3 Code and in
 * each linked one PR Dash knows the address of, the sessions open in a terminal on each machine, and the recent sessions
 * at the cloud providers that are switched on. Unlike the Machines page's, these include threads on a machine that is
 * not in Settings. With `activity`, as for the page itself, the T3 Code threads that stopped lately are given too.
 */
export function agentThreads(
  from: {
    t3?: T3Threads
    cloud?: CloudSessions
    open?: Map<string, OpenSession[]>
    pulls?: PullRequest[]
    tokens?: SessionTokens
    caches?: Map<string, SessionCache[]>
  },
  t3Origins: Record<string, string>,
  machines: MachineListing[],
  routing: AgentRouting | null = null,
  { activity = false }: { activity?: boolean } = {},
): AgentThreads {
  const environments = [null, ...Object.keys(t3Origins)]
  const clouds = AGENT_PROVIDERS.map((provider) => provider.id).filter((id) => isCloudProvider(id) && providerEnabled(routing, id))
  const names = environments.flatMap((id) => {
    const name = nameOf(id, machines, t3Origins)
    return name ? [[id ?? LOCAL_ENVIRONMENT, name] as const] : []
  })
  /** A thread where it runs. A browser paired with that machine's T3 Code shows it at its own address. */
  const placed = (thread: { environmentId: string | null; url: string | null }) => ({
    provider: 't3' as const,
    place: nameOf(thread.environmentId, machines, t3Origins),
    url: t3ThreadUrl(thread.environmentId ? t3Origins[thread.environmentId] : null, thread.url) ?? thread.url,
    costUsd: null,
  })
  const live = from.t3?.going(environments, { activity }) ?? []
  const used = from.tokens?.ofThreads(live, from.open ?? new Map(), machines, t3Origins)
  const ended = activity ? (from.t3?.stopped(environments) ?? []) : null
  const ready = threadCaches([...live, ...(ended ?? [])], from.caches ?? new Map(), machines, t3Origins)
  const cacheOf = (cache: SessionCache | undefined) => (cache ? { cache: { at: cache.at, until: cache.until, tokens: cache.tokens } } : {})
  const readyFor = (thread: { environmentId: string | null; threadId: string }) => cacheOf(ready.get(sessionKey('t3', thread.environmentId, thread.threadId)))
  const going = live.map(({ worktree: _, status, ...thread }) => ({
    ...thread,
    ...placed(thread),
    status: status === 'working' ? ('running' as const) : status,
    tookMs: null,
    tokens: used?.get(sessionKey('t3', thread.environmentId, thread.threadId)),
    ...readyFor(thread),
  }))
  const stopped =
    ended?.map(({ endedAt, worktree: _, settled: __, ...thread }) => ({
      ...thread,
      ...placed(thread),
      tookMs: Math.max(0, Date.parse(endedAt) - Date.parse(thread.createdAt)),
      ...readyFor(thread),
    })) ?? null
  const t3Listed = t3Machines(from.t3?.listed(environments) ?? [], machines, t3Origins)
  const open = startedByHand(from.open ?? new Map(), from.pulls ?? [], t3Listed).map(
    ({ machine, session, pull }): AgentThread => ({
      provider: session.harness,
      threadId: session.id,
      environmentId: null,
      place: machines.find((item) => item.id === machine)?.name ?? null,
      here: machine === HOST_MACHINE_ID,
      title: session.title,
      status: session.status === 'idle' ? 'paused' : session.status === 'working' ? 'running' : 'waiting',
      pulls: pull ? [{ repo: pull.repo, number: pull.number }] : [],
      url: null,
      createdAt: new Date(session.startedAt).toISOString(),
      tookMs: null,
      costUsd: null,
      tokens: session.tokens,
      ...cacheOf(from.caches?.get(machine)?.find((cache) => session.harness === 'claude' && cache.session === session.id)),
      branch: session.branch,
    }),
  )
  return {
    threads: [...going, ...open, ...(from.cloud?.recent(clouds) ?? [])],
    ...(stopped ? { stopped } : {}),
    machines: Object.fromEntries(names),
    unread: [...(from.t3?.unread(environments) ?? []).map((id) => id ?? LOCAL_ENVIRONMENT), ...(from.cloud?.unread(clouds) ?? [])],
  }
}
