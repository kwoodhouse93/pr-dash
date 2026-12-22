import { isCloudProvider, providerLabel, sessionActive, sessionTitle } from '../shared/agents.ts'
import { sessionKey, sourceLabel } from '../shared/agent-threads.ts'
import type { MachineListing, MachineSession } from '../shared/machine-list.ts'
import type { OpenSession, WorktreeUsage } from '../shared/machines.ts'
import type { PlaceSessions } from './machine-streams.ts'
import type { T3LiveThread, T3Threads } from './t3-threads.ts'
import type { AgentSession, PullRequest } from '../shared/types.ts'

/** Where agent sessions on other machines are, as far as PR Dash can tell. */
export type SessionPlaces = {
  /** Each linked T3 Code environment's address, such as `https://devbox-kieron.tailae7780.ts.net`. */
  t3Origins: Record<string, string>
  /** Each paired Orca server's name. */
  orcaNames: Record<string, string>
}

/** An agent on a machine, before it is joined to the worktree it works in. */
type Placed = { line: Omit<MachineSession, 'memoryBytes' | 'cpu'>; worktree: string | null; branch: string | null; pulls: T3LiveThread['pulls'] }

const hostOf = (url: string | null): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * The machine an agent session runs on. A T3 Code session in a linked environment is on the machine whose station
 * shares that environment's host; an Orca session on a paired server is on the machine of the same name; one with
 * neither runs here. A cloud agent is on no machine.
 */
export function machineOf(session: Pick<AgentSession, 'provider' | 'environmentId'>, machines: MachineListing[], places: SessionPlaces): string | null {
  if (isCloudProvider(session.provider)) return null
  const host = machines.find((machine) => machine.host)?.id ?? null
  if (!session.environmentId) return host
  if (session.provider === 't3') {
    const wanted = hostOf(places.t3Origins[session.environmentId] ?? null)
    return wanted ? (machines.find((machine) => hostOf(machine.stationUrl) === wanted)?.id ?? null) : null
  }
  if (session.provider === 'orca') {
    const name = places.orcaNames[session.environmentId]?.toLowerCase()
    return name ? (machines.find((machine) => machine.name.toLowerCase() === name)?.id ?? null) : null
  }
  return null
}

/** The machines these T3 Code environments are on. */
export function t3Machines(environments: (string | null)[], machines: MachineListing[], t3Origins: Record<string, string>): Set<string> {
  return new Set(environments.flatMap((environmentId) => machineOf({ provider: 't3', environmentId }, machines, { t3Origins, orcaNames: {} }) ?? []))
}

/** The pull request a worktree has checked out: by branch, and by repository where the worktree's path names one. */
function pullFor(usage: Pick<WorktreeUsage, 'branch' | 'path'>, pulls: PullRequest[]): PullRequest | null {
  // One from a fork's own main would match every checkout on main.
  const matches = pulls.filter((pr) => pr.headRef === usage.branch && pr.headRef !== pr.baseRef)
  if (matches.length <= 1) return matches[0] ?? null
  const folders = (usage.path ?? '').toLowerCase().split('/')
  return matches.find((pr) => folders.includes(pr.repo.split('/')[1]!.toLowerCase())) ?? matches[0]!
}

export type PlacedSession = { machine: string; session: OpenSession; pull: PullRequest | null }

/**
 * The sessions someone started themselves, from all that the stations report. T3 Code and Orca run the same programs
 * underneath, and those are listed as their thread or agent, so a session is left out when T3 Code started it on a
 * machine in `t3Listed`, whose threads are known, or when an agent of theirs is going on its branch.
 */
export function startedByHand(open: Map<string, OpenSession[]>, pulls: PullRequest[], t3Listed: Set<string>): PlacedSession[] {
  const branches = (provider: 't3' | 'orca') =>
    new Set(
      pulls.flatMap((pr) =>
        (pr.agentSessions ?? []).flatMap((agent) => (agent.provider === provider && sessionActive(agent.status) ? [agent.branch ?? pr.headRef] : [])),
      ),
    )
  const inT3 = branches('t3')
  const inOrca = branches('orca')
  return [...open].flatMap(([machine, sessions]) =>
    sessions.flatMap((session) => {
      const { branch, worktree, viaT3 } = session
      if (viaT3 ? t3Listed.has(machine) || (branch && inT3.has(branch)) : branch && inOrca.has(branch)) return []
      return [{ machine, session, pull: branch ? pullFor({ branch, path: worktree }, pulls) : null }]
    }),
  )
}

const lineStatus = (thread: T3LiveThread): MachineSession['status'] => (thread.status === 'paused' ? 'other' : thread.status)

/** The pull request to show for a thread: the one its worktree has checked out, or the only one it has open. */
function numberFor(thread: Placed, worktree: WorktreeUsage | undefined, pulls: PullRequest[]): number | null {
  const own = worktree ? pullFor(worktree, pulls) : null
  if (own && thread.pulls.some((pull) => pull.number === own.number && pull.repo.toLowerCase() === own.repo.toLowerCase())) return own.number
  return thread.pulls.length === 1 ? thread.pulls[0]!.number : null
}

/**
 * What runs on each machine: its agent sessions that are still going, whether PR Dash or someone in T3 Code started
 * them, and the sessions open in a terminal in `open`, with the memory and CPU of the worktree each works in where the
 * station reports it, then the station's other worktrees and Docker. Most memory first. Agents sharing a worktree cannot
 * be told apart in it, so the first has its figures and the rest have none.
 */
export function machineSessions(
  machines: MachineListing[],
  pulls: PullRequest[],
  worktrees: Map<string, WorktreeUsage[]>,
  places: SessionPlaces,
  threads: T3LiveThread[] = [],
  open: PlacedSession[] = [],
): Map<string, MachineSession[]> {
  const placed = new Map<string, Placed[]>()
  const place = (machine: string | null, agent: Placed) => {
    if (machine) placed.set(machine, [...(placed.get(machine) ?? []), agent])
  }
  const threadKey = (environmentId: string | null, threadId: string) => `${environmentId ?? ''}:${threadId}`
  const unclaimed = new Map(threads.map((thread) => [threadKey(thread.environmentId, thread.threadId), thread]))
  const seen = new Set<string>()
  for (const pr of pulls) {
    for (const session of pr.agentSessions ?? []) {
      const id = `${session.provider}:${session.agentId}`
      if (!sessionActive(session.status) || seen.has(id)) continue
      seen.add(id)
      const key = threadKey(session.environmentId, session.agentId)
      const thread = session.provider === 't3' ? unclaimed.get(key) : undefined
      if (thread) unclaimed.delete(key)
      place(machineOf(session, machines, places), {
        line: {
          id: sessionKey(session.provider, session.environmentId, session.agentId),
          kind: 'agent',
          // T3 Code tells a thread waiting for you from one between turns, which a session's status does not.
          status: thread ? lineStatus(thread) : session.status === 'waiting' ? 'waiting' : 'working',
          number: pr.number,
          title: sessionTitle(session),
          harness: providerLabel(session.provider),
        },
        worktree: thread?.worktree ?? null,
        branch: session.branch ?? pr.headRef,
        pulls: [],
      })
    }
  }
  for (const thread of unclaimed.values()) {
    place(machineOf({ provider: 't3', environmentId: thread.environmentId }, machines, places), {
      line: {
        id: sessionKey('t3', thread.environmentId, thread.threadId),
        kind: 'agent',
        status: lineStatus(thread),
        number: null,
        title: thread.title,
        harness: providerLabel('t3'),
      },
      worktree: thread.worktree,
      branch: null,
      pulls: thread.pulls,
    })
  }

  for (const { machine, session, pull } of open) {
    place(machine, {
      line: {
        id: sessionKey(session.harness, null, session.id),
        kind: 'agent',
        status: session.status === 'idle' ? 'other' : session.status,
        number: pull?.number ?? null,
        title: session.title,
        harness: sourceLabel(session.harness),
      },
      worktree: session.worktree,
      branch: null,
      pulls: [],
    })
  }

  const result = new Map<string, MachineSession[]>()
  for (const machine of machines) {
    const agents = placed.get(machine.id) ?? []
    const usage = worktrees.get(machine.id) ?? []
    const claimed = new Set<WorktreeUsage>()
    const homes = new Map<Placed, WorktreeUsage>()
    const claim = (agent: Placed, worktree: WorktreeUsage | undefined) => {
      if (!worktree) return
      claimed.add(worktree)
      homes.set(agent, worktree)
    }
    // A known path is certain and a branch is a guess, so every path is matched before any branch is.
    for (const agent of agents)
      if (agent.worktree)
        claim(
          agent,
          usage.find((item) => item.path === agent.worktree && !claimed.has(item)),
        )
    for (const agent of agents) {
      if (agent.worktree || !agent.branch) continue
      claim(
        agent,
        usage.find((item) => item.kind === 'worktree' && item.branch === agent.branch && !claimed.has(item)),
      )
    }
    const lines: MachineSession[] = agents.map((agent) => {
      const worktree = homes.get(agent)
      return {
        ...agent.line,
        number: agent.line.number ?? numberFor(agent, worktree, pulls),
        memoryBytes: worktree?.memoryBytes ?? null,
        cpu: worktree?.cpu ?? null,
      }
    })
    for (const item of usage) {
      if (claimed.has(item)) continue
      const pr = item.kind === 'worktree' ? pullFor(item, pulls) : null
      lines.push({
        id: null,
        kind: item.kind,
        status: 'other',
        number: pr?.number ?? null,
        title: item.kind === 'docker' ? 'Docker' : (pr?.title ?? item.branch ?? item.path ?? 'Worktree'),
        harness: null,
        memoryBytes: item.memoryBytes,
        cpu: item.cpu,
      })
    }
    result.set(
      machine.id,
      lines.sort((a, b) => (b.memoryBytes ?? -1) - (a.memoryBytes ?? -1)),
    )
  }
  return result
}

/** How often the linked T3 Code environments are read again, and the paired Orca servers asked for their names. */
const T3_READ_MS = 30_000
const ORCA_READ_MS = 5 * 60_000

/**
 * Places the sessions on the dashboard's lists, read again only when the database has been written to. Orca is
 * asked for its servers' names only while an Orca session on one is going, since asking runs its command line.
 */
export function createSessionPlacer(source: {
  writes: () => number
  pulls: () => PullRequest[]
  t3Origins: () => Record<string, string>
  orcaNames: () => Promise<Record<string, string>>
  t3Threads: T3Threads
}): PlaceSessions {
  let writes = -1
  let pulls: PullRequest[] = []
  const t3 = { readAt: -Infinity, origins: {} as Record<string, string> }
  const orca = { readAt: -Infinity, names: {} as Record<string, string>, asking: false }
  return (machines, worktrees, open) => {
    if (source.writes() !== writes) {
      writes = source.writes()
      pulls = source.pulls()
    }
    const now = Date.now()
    if (now - t3.readAt > T3_READ_MS) Object.assign(t3, { readAt: now, origins: source.t3Origins() })
    const onOrca = pulls.some((pr) =>
      pr.agentSessions?.some((session) => session.provider === 'orca' && session.environmentId && sessionActive(session.status)),
    )
    if (onOrca && !orca.asking && now - orca.readAt > ORCA_READ_MS) {
      orca.asking = true
      source
        .orcaNames()
        .then((names) => {
          orca.names = names
        })
        .catch(() => undefined)
        .finally(() => Object.assign(orca, { asking: false, readAt: Date.now() }))
    }
    const places = { t3Origins: t3.origins, orcaNames: orca.names }
    // Only the environments on a machine being shown. Nothing could be done with the others' threads.
    const environments = [null, ...Object.keys(t3.origins)].filter((environmentId) => machineOf({ provider: 't3', environmentId }, machines, places))
    const threads = source.t3Threads.going(environments)
    const t3Listed = t3Machines(source.t3Threads.listed(environments), machines, t3.origins)
    return machineSessions(machines, pulls, worktrees, places, threads, startedByHand(open, pulls, t3Listed))
  }
}
