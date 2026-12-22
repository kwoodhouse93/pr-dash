import { agentKindLabel, firstLine, isCloudProvider, providerLabel, sessionActive } from '../shared/agents.ts'
import type { MachineListing, MachineSession } from '../shared/machine-list.ts'
import type { WorktreeUsage } from '../shared/machines.ts'
import type { PlaceSessions } from './machine-streams.ts'
import type { AgentSession, PullRequest } from '../shared/types.ts'

/** Where agent sessions on other machines are, as far as PR Dash can tell. */
export type SessionPlaces = {
  /** Each linked T3 Code environment's address, such as `https://devbox-kieron.tailae7780.ts.net`. */
  t3Origins: Record<string, string>
  /** Each paired Orca server's name. */
  orcaNames: Record<string, string>
}

type Placed = { pr: PullRequest; session: AgentSession }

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
export function machineOf(session: AgentSession, machines: MachineListing[], places: SessionPlaces): string | null {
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

function titleOf(session: AgentSession): string {
  return session.kind === 'prompt' && session.prompt ? firstLine(session.prompt) : agentKindLabel(session.kind)
}

/** The pull request a worktree has checked out: by branch, and by repository where the worktree's path names one. */
function pullFor(usage: WorktreeUsage, pulls: PullRequest[]): PullRequest | null {
  const matches = pulls.filter((pr) => pr.headRef === usage.branch)
  if (matches.length <= 1) return matches[0] ?? null
  const folders = (usage.path ?? '').toLowerCase().split('/')
  return matches.find((pr) => folders.includes(pr.repo.split('/')[1]!.toLowerCase())) ?? matches[0]!
}

/**
 * What runs on each machine: its agent sessions that are still going, with the memory and CPU of the worktree on
 * the same branch where the station reports one, then the station's other worktrees and Docker. Most memory first.
 */
export function machineSessions(
  machines: MachineListing[],
  pulls: PullRequest[],
  worktrees: Map<string, WorktreeUsage[]>,
  places: SessionPlaces,
): Map<string, MachineSession[]> {
  const placed = new Map<string, Placed[]>()
  const seen = new Set<string>()
  for (const pr of pulls) {
    for (const session of pr.agentSessions ?? []) {
      const id = `${session.provider}:${session.agentId}`
      if (!sessionActive(session.status) || seen.has(id)) continue
      seen.add(id)
      const machine = machineOf(session, machines, places)
      if (machine) placed.set(machine, [...(placed.get(machine) ?? []), { pr, session }])
    }
  }

  const result = new Map<string, MachineSession[]>()
  for (const machine of machines) {
    const agents = placed.get(machine.id) ?? []
    const usage = worktrees.get(machine.id) ?? []
    const claimed = new Set<WorktreeUsage>()
    const lines: MachineSession[] = agents.map(({ pr, session }) => {
      const branch = session.branch ?? pr.headRef
      const worktree = usage.find((item) => item.kind === 'worktree' && item.branch === branch && !claimed.has(item))
      if (worktree) claimed.add(worktree)
      return {
        kind: 'agent' as const,
        status: session.status === 'waiting' ? 'waiting' : 'working',
        number: pr.number,
        title: titleOf(session),
        harness: providerLabel(session.provider),
        memoryBytes: worktree?.memoryBytes ?? null,
        cpu: worktree?.cpu ?? null,
      }
    })
    for (const item of usage) {
      if (claimed.has(item)) continue
      const pr = item.kind === 'worktree' ? pullFor(item, pulls) : null
      lines.push({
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
}): PlaceSessions {
  let writes = -1
  let pulls: PullRequest[] = []
  const t3 = { readAt: -Infinity, origins: {} as Record<string, string> }
  const orca = { readAt: -Infinity, names: {} as Record<string, string>, asking: false }
  return (machines, worktrees) => {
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
    return machineSessions(machines, pulls, worktrees, { t3Origins: t3.origins, orcaNames: orca.names })
  }
}
