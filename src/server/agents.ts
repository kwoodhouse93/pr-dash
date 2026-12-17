import {
  AGENT_PROVIDERS,
  environmentFor,
  fallbackOrder,
  forkAgentNote,
  providerEnabled,
  providerFor,
  providerLabel,
  type AgentRequest,
  type AgentChecks,
  type T3Environment,
} from '../shared/agents.ts'
import { buildStacks, downstackKeys, restackChain, type Stack, stackOf } from '../shared/stacks.ts'
import type { AgentProviderId, AgentSession, PullRequest } from '../shared/types.ts'
import { AgentRefused, AgentUnavailable, type AgentProvider, type AgentTarget } from './agent-provider.ts'
import { agentTask } from './agent-tasks.ts'
import { cursorProvider } from './cursor.ts'
import type { DashboardDb, RepoAgent } from './db.ts'
import { Refused } from './errors.ts'
import { inspectProvider } from './inspect.ts'
import { installedOrcaAgents, orcaEnvironments, orcaProvider, removable, removeOrcaWorktree } from './orca.ts'
import { t3Origin } from './t3-home.ts'
import { t3ConnectedUntil } from './t3-mcp.ts'
import { checkoutProblem, shortFolder, t3Environments, t3Provider, t3ProjectsByRepo, t3RemoteProjects, type T3Project } from './t3.ts'

export const agentProviders: Record<AgentProviderId, AgentProvider> = {
  cursor: cursorProvider,
  inspect: inspectProvider,
  t3: t3Provider,
  orca: orcaProvider,
}

/** The chosen provider could not be used, or would not start the agent. `fallback` is another that is ready now. */
export class AgentLaunchUnavailable extends Refused {
  readonly provider: AgentProviderId
  readonly fallback: AgentProviderId | null

  constructor(message: string, provider: AgentProviderId, fallback: AgentProviderId | null) {
    super(message, 503)
    this.provider = provider
    this.fallback = fallback
  }

  override get detail() {
    return { provider: this.provider, fallback: this.fallback }
  }
}

/**
 * Starts an agent with the repository's provider, or with `override` for this one launch.
 * Another provider is only ever offered, never used unasked: it can cost money and run somewhere else.
 */
export async function launchAgent(db: DashboardDb, pr: PullRequest, request: AgentRequest, override: AgentProviderId | null): Promise<AgentSession> {
  if (pr.fromFork) throw new Refused(forkAgentNote(pr.number), 409)
  const routing = db.agentRouting()
  const id = override ?? providerFor(routing, pr.repo)
  // Checked here, where every agent starts, so nothing reaches a provider that was switched off.
  if (!providerEnabled(routing, id)) throw new Refused(`${providerLabel(id)} is switched off in Settings.`, 409)
  const repo = db.repoAgents().get(pr.repo)
  try {
    const environmentId = id === 't3' ? environmentFor(db.defaultEnvironment(), repo?.environmentId ?? null) : null
    // On this machine a folder set by hand wins. Without one, T3 Code's own project for the repository is used.
    // Another environment finds its own project for the repository.
    const checkout = environmentId ? null : (repo?.checkout ?? (id === 't3' ? ((await t3ProjectsByRepo()).get(pr.repo.toLowerCase())?.root ?? null) : null))
    const started = await agentProviders[id].start({
      pr,
      request,
      task: agentTask(pr, request, request.kind === 'conflict' ? upstackOf(db, pr) : []),
      target: { environmentId, checkout, ...(id === 'orca' ? orcaTarget(db, repo) : { orcaAgent: null, orcaEnvironment: null }) },
    })
    const session = request.kind === 'thread' ? { ...started, threadId: request.thread.id } : started
    db.saveAgentSession(pr.key, session)
    return session
  } catch (error) {
    // Any other error can come after an agent has started, and a second one would work on the same branch.
    if (!(error instanceof AgentUnavailable || error instanceof AgentRefused)) throw error
    throw new AgentLaunchUnavailable(error.message, id, await firstReady(fallbackOrder(db.agentRouting(), id)))
  }
}

/** Which of Orca's agents a repository's run starts, and on which machine. */
function orcaTarget(db: DashboardDb, repo: RepoAgent | undefined): Pick<AgentTarget, 'orcaAgent' | 'orcaEnvironment'> {
  const routing = db.agentRouting()
  return {
    orcaAgent: repo?.orcaAgent ?? routing.defaultOrcaAgent ?? null,
    orcaEnvironment: environmentFor(routing.defaultOrcaEnvironment ?? null, repo?.orcaEnvironment ?? null),
  }
}

/** Every open pull request stacked above this one on its own list, each after the one it is based on. */
function upstackOf(db: DashboardDb, pr: PullRequest): PullRequest[] {
  return chainFrom(db, pr, () => pr.key)?.slice(1) ?? []
}

/** Every open pull request in this one's stack, from the bottom up, each after the one it is based on. */
export function wholeStackOf(db: DashboardDb, pr: PullRequest): PullRequest[] {
  return chainFrom(db, pr, (stack) => downstackKeys(stack.parents, pr.key).at(-1) ?? pr.key) ?? [pr]
}

function chainFrom(db: DashboardDb, pr: PullRequest, start: (stack: Stack) => string): PullRequest[] | null {
  const snap = db.snapshot()
  const list = [snap.pullRequests, snap.reviewPullRequests].find((prs) => prs.some((item) => item.key === pr.key))
  const stack = list ? stackOf(buildStacks(list), pr.key) : null
  return stack ? restackChain(stack, start(stack)) : null
}

async function firstReady(ids: AgentProviderId[]): Promise<AgentProviderId | null> {
  for (const id of ids) {
    const health = await agentProviders[id].health().catch(() => null)
    if (health?.state === 'ready') return id
  }
  return null
}

/** Asks each provider whether it is ready, and T3 Code what it is linked to and which project it has for each repository. */
export async function agentChecks(db: DashboardDb): Promise<AgentChecks> {
  const agents = db.repoAgents()
  const fallback = db.defaultEnvironment()
  const [projects, links] = await Promise.all([
    t3ProjectsByRepo().catch(() => new Map<string, T3Project>()),
    // A failure is kept apart from an empty list: not being able to ask does not mean nothing is linked.
    t3Environments().then(
      (environments) => ({ environments, problem: null }),
      (error): { environments: T3Environment[]; problem: string | null } => ({
        environments: [],
        problem: error instanceof Error ? error.message : String(error),
      }),
    ),
  ])
  const { environments } = links
  const connectedUntil = t3ConnectedUntil()
  // The projects of each environment a repository runs in. One that cannot be asked reads as having none.
  const inUse = new Set(db.watchedRepos().flatMap((repo) => environmentFor(fallback, agents.get(repo)?.environmentId ?? null) ?? []))
  const remote = new Map<string, Map<string, T3Project>>()
  if (connectedUntil) {
    await Promise.all(
      [...inUse]
        .filter((id) => environments.some((environment) => environment.id === id && environment.reachable))
        .map(async (id) => {
          const found = await t3RemoteProjects(id).catch(() => null)
          if (found) remote.set(id, found)
        }),
    )
  }
  const [providers, repos, orcaAgents, orcaServers] = await Promise.all([
    Promise.all(
      AGENT_PROVIDERS.map(async ({ id }) => ({
        id,
        health: await agentProviders[id]
          .health()
          .catch((error) => ({ state: 'unreachable' as const, detail: error instanceof Error ? error.message : String(error) })),
      })),
    ),
    Promise.all(
      db.watchedRepos().map(async (repo) => {
        const agent = agents.get(repo)
        const checkout = agent?.checkout ?? null
        const environmentId = environmentFor(fallback, agent?.environmentId ?? null)
        const there = environmentId ? remote.get(environmentId)?.get(repo.toLowerCase()) : null
        const here = projects.get(repo.toLowerCase())
        const check = {
          environmentId,
          project: environmentId
            ? there
              ? { title: there.title, folder: there.root }
              : null
            : here
              ? { title: here.title, folder: shortFolder(here.root) }
              : null,
          checkout,
          checkoutProblem: checkout && !environmentId ? await checkoutProblem(repo, checkout).catch(() => null) : null,
        }
        return [repo, check] as const
      }),
    ),
    installedOrcaAgents().catch(() => []),
    orcaEnvironments().catch(() => []),
  ])
  return {
    t3Origin: t3Origin(),
    providers,
    t3: { connectedUntil, environments, environmentsProblem: links.problem },
    orca: { agents: orcaAgents, environments: orcaServers },
    repos: Object.fromEntries(repos),
  }
}

/** How long after a pull request merges its worktrees are still looked for. One that will not go is then left be. */
const CLEANUP_MS = 3 * 24 * 60 * 60 * 1000

/**
 * Removes the Orca worktrees PR Dash made for merged pull requests, once their runs have ended. The user's own
 * worktrees are never touched, and nothing is forced. A removed run reads as no longer in Orca.
 */
export async function cleanUpOrcaWorktrees(db: DashboardDb, now = Date.now()): Promise<void> {
  if (db.agentRouting().orcaCleanup === false) return
  const merged = new Set(db.mergedSince(new Date(now - CLEANUP_MS).toISOString()))
  if (merged.size === 0) return
  const due = db.agentSessions().filter(({ prKey, session }) => merged.has(prKey) && removable(session))
  for (const { prKey, session } of due) {
    if (await removeOrcaWorktree(session)) db.saveAgentSession(prKey, { ...session, status: 'expired' })
  }
}
