import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_ROUTING, isAgentProvider } from '../shared/agents.ts'
import { type CodeTour, readTour, withoutTour } from '../shared/tour.ts'
import type { FeedbackCounts, LocalResolutions } from '../shared/feedback.ts'
import { pullKeyRepo, repoKeyLike } from '../shared/repos.ts'
import { ciLevel, selectChecks } from '../shared/ci.ts'
import { mergeLinkedIssues } from '../shared/linear.ts'
import { withApprovalChecks, withoutApprovalChecks } from '../shared/approval.ts'
import { botsSeen, withBotReviews } from '../shared/bots.ts'
import type { Activity, ActivityEvent, AgentRun } from '../shared/activity.ts'
import type {
  AgentProviderId,
  AgentRouting,
  AgentSession,
  BotSettings,
  SessionOrganized,
  AgentActivity,
  DepartedPull,
  Initiative,
  LinearIssue,
  PullRequest,
  RepoMark,
  Snapshot,
  ListName,
  TourMeta,
} from '../shared/types.ts'
import type { PathReview } from '../shared/rules.ts'
import type { TrainSource } from '../shared/trains.ts'
import { type MachineManifest, parseManifest } from '../shared/machines.ts'
import { pullGone, Refused } from './errors.ts'
import { attachQueue, type QueueStore } from './queue-store.ts'
import { migrate, reviewLogger } from './schema.ts'
import { tagOf } from './tag.ts'
import { diffSnapshot } from '../shared/snapshot-patch.ts'

export type CachedRules = {
  repo: string
  checks: string[]
  requiredApprovals: number
  dismissStale: boolean
  pathReviews?: PathReview[]
  fetchedAt: string
}

export type DashboardDb = {
  snapshot(): Snapshot
  /**
   * The snapshot as JSON, with a tag that changes when the JSON does. It is built again only after a write to the
   * database, or once a minute, since a little of it depends on the time. An open page asks for its tag several times a second.
   */
  snapshotJson(): { body: string; etag: string }
  /** What changed since the snapshot with this tag, or null when that one is no longer kept. */
  snapshotPatch(base: string): string | null
  /** Rows written since this connection opened. The same number means nothing has been written. */
  writes(): number
  saveSnapshot(input: {
    viewer: string
    syncedAt: string
    pullRequests: PullRequest[]
    reviewPullRequests?: PullRequest[]
    linearConfigured: boolean
    warning: string | null
    mineSyncedAt?: string | null
    reviewSyncedAt?: string | null
  }): Snapshot
  /** Changes the saved lists in place. Both are kept as read in full when they were. */
  changePulls(change: (list: PullRequest[], name: ListName) => PullRequest[], viewer?: string): Snapshot
  viewer(): string | null
  /** When each list was last read in full. */
  syncedAt(): Record<ListName, string | null>
  /** Says which lists are being followed. It is for this run of the server only, so it is not stored. */
  setLive(lists: ListName[]): void
  ruleCache(): CachedRules[]
  saveRules(repo: string, rules: { checks: string[]; requiredApprovals: number; dismissStale: boolean; pathReviews?: PathReview[] }, fetchedAt: string): void
  watchedRepos(): string[]
  /** The selected repositories, with when each was selected. */
  watchedSince(): Map<string, string>
  watchRepo(repo: string): void
  storedRepos(): string[]
  setRepoMark(repo: string, mark: RepoMark): void
  /** Saves the required checks a repository treats as an approval. An empty list clears them. */
  setApprovalChecks(repo: string, checks: string[]): void
  /** Turns a review bot on or off in a repository. Null goes back to its default. */
  setBotSetting(repo: string, bot: string, enabled: boolean | null): void
  forgetRepo(repo: string): void
  createInitiative(name: string): Initiative
  renameInitiative(id: string, name: string): Initiative
  deleteInitiative(id: string): void
  setAssignments(initiativeId: string, prKeys: string[], action: 'add' | 'remove'): void
  updateLinearIssue(identifier: string, patch: LinearIssue): Snapshot
  linearLinks(): Map<string, string[]>
  attachLinearIssue(prKey: string, issue: LinearIssue): Snapshot
  patchFeedback(key: string, counts: FeedbackCounts & { feedbackAt?: string | null }): void
  /** Conversation comments and review messages the viewer resolved on this dashboard only, by GitHub node ID, with when. */
  localResolutions(): LocalResolutions
  /** A null time takes the resolution back. */
  setLocalResolution(prKey: string, itemId: string, at: string | null): void
  /** Saves the session, and the tour in its answer when it wrote one. */
  saveAgentSession(prKey: string, session: AgentSession): void
  tour(prKey: string): CodeTour | null
  agentSessions(): { prKey: string; session: AgentSession }[]
  agentRouting(): AgentRouting
  setDefaultProvider(provider: AgentProviderId): void
  /** The provider offered first when another cannot start an agent. Null is whichever is ready. */
  setFallbackProvider(provider: AgentProviderId | null): void
  /** The T3 Code environment threads start in unless a repository says otherwise. Null is this machine. */
  defaultEnvironment(): string | null
  setDefaultEnvironment(environmentId: string | null): void
  /** Which of Orca's agents runs unless a repository says otherwise. Null is Orca's own default. */
  setDefaultOrcaAgent(agent: string | null): void
  /** The paired Orca server that runs agents unless a repository says otherwise. Null is this machine. */
  setDefaultOrcaEnvironment(environmentId: string | null): void
  setOrcaCleanup(on: boolean): void
  /** Switches a provider off, so that it starts no agent, or back on. */
  setProviderEnabled(provider: AgentProviderId, on: boolean): void
  /** The pull requests known to have merged since `at`. */
  mergedSince(at: string): string[]
  /** What each repository has set for agents. A repository with nothing set is left out. */
  repoAgents(): Map<string, RepoAgent>
  setRepoAgent(repo: string, agent: RepoAgent): void
  /** Pull requests that left the lists and are not yet known to have merged or closed. */
  pendingDepartures(): { key: string; repo: string; number: number }[]
  /** Records what GitHub says became of one. Open means it left the lists for another reason, so it is forgotten. */
  resolveDeparture(key: string, outcome: 'merged' | 'closed' | 'open', at: string | null): void
  /** Every merge of the viewer's own and every review they submitted that the dashboard has on record, oldest first. */
  activity(): Activity
  /** Where the release train config is kept, or null when none is set. */
  trainSource(): TrainSource | null
  setTrainSource(source: TrainSource | null): void
  /** The machines added in Settings, by name. */
  machines(): StoredMachine[]
  /** Adds a machine, or replaces its manifest and station when it is there already. Its switches are kept. */
  saveMachine(machine: Pick<StoredMachine, 'name' | 'manifest' | 'manifestReadAt' | 'stationUrl'>): void
  setMachineSwitches(name: string, switches: MachineSwitches): void
  forgetMachine(name: string): void
  hostSwitches(): { shown: boolean; alert: boolean }
  setHostSwitches(switches: MachineSwitches): void
  queue: QueueStore
}

export type StoredMachine = {
  name: string
  manifest: MachineManifest
  manifestReadAt: number
  stationUrl: string
  shown: boolean
  alert: boolean
  addedAt: number
}

export type MachineSwitches = { shown?: boolean; alert?: boolean }

export type RepoAgent = {
  /** Null follows the default. */
  provider: AgentProviderId | null
  /** The T3 Code environment to run in: one's id, `LOCAL_ENVIRONMENT` for this machine, or null to follow the default. */
  environmentId: string | null
  /** The repository's folder on this machine, for a thread that runs here. */
  checkout: string | null
  /** Which of Orca's agents runs here, or null to follow the default. */
  orcaAgent: string | null
  /** Which machine's Orca runs here: a paired server, `LOCAL_ENVIRONMENT`, or null to follow the default. */
  orcaEnvironment: string | null
}

type StoredDeparture = Pick<DepartedPull, 'key' | 'repo' | 'repoName' | 'number' | 'title' | 'url' | 'author' | 'linearIssues' | 'viewerReviewedAt' | 'readyAt'>
type Lists = { mine: PullRequest[]; review: PullRequest[] }

/** How far back the snapshot carries merged and closed pull requests. The table keeps them all. */
const DEPARTED_SHOWN_MS = 30 * 24 * 60 * 60 * 1000
const PENDING_KEPT_MS = 7 * 24 * 60 * 60 * 1000

type SnapshotRow = {
  viewer: string | null
  synced_at: string | null
  mine_synced_at: string | null
  review_synced_at: string | null
  linear_configured: number
  warning: string | null
  pull_requests: string
  review_pull_requests: string | null
}

/** Where the database file is. What else the server keeps on disk goes in the same folder. */
/** A page asks again as soon as it is told of a change, so it is rarely more than one behind. */
const RECENT_SNAPSHOTS = 5

export function databasePath(): string {
  return process.env.DATABASE_PATH ?? path.join(process.cwd(), 'data', 'pr-dash.sqlite')
}

type MachineRow = { name: string; manifest: string; manifest_read_at: number; station_url: string; shown: number; alert: number; added_at: number }

export function openDatabase(file = databasePath()): DashboardDb {
  mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  migrate(db)
  // A review is logged as a refresh sees it.
  const logReview = reviewLogger(db)

  const queue = attachQueue(db, {
    // The merge queue knows a merge landed before a refresh notices the pull request has gone.
    onMerged(prKey) {
      const row = readSnapshotRow.get() as SnapshotRow | undefined
      for (const [list, raw] of [
        ['mine', row?.pull_requests],
        ['review', row?.review_pull_requests],
      ] as const) {
        const pr = parseList(raw).find((item) => item.key === prKey)
        if (!pr) continue
        writeDeparture.run(prKey, list, 'merged', new Date().toISOString(), JSON.stringify(slimDeparted(pr)))
        return
      }
    },
  })
  const readSnapshotRow = db.prepare(
    'SELECT viewer, synced_at, mine_synced_at, review_synced_at, linear_configured, warning, pull_requests, review_pull_requests FROM snapshot WHERE id = 1',
  )
  // A merge the queue made is certain, so it replaces a guess; nothing replaces a merge.
  const writeDeparture = db.prepare(
    `INSERT INTO departed_pulls (pr_key, list, outcome, at, pull_request) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(pr_key) DO UPDATE SET outcome = excluded.outcome, at = excluded.at WHERE departed_pulls.outcome <> 'merged'`,
  )
  const readInitiatives = db.prepare('SELECT id, name, created_at, updated_at FROM initiatives ORDER BY created_at ASC')
  const readAssignments = db.prepare('SELECT initiative_id, pr_key FROM initiative_pull_requests')
  const readAgentSessions = db.prepare(
    `SELECT agent_id, pr_key, provider, kind, prompt, run_id, status, result, branch, environment_id, url, unreachable_since, organized, activity, thread_id, created_at, updated_at
     FROM agent_sessions ORDER BY created_at DESC, rowid DESC`,
  )
  const writeAgentSession = db.prepare(
    `INSERT INTO agent_sessions (agent_id, pr_key, provider, kind, prompt, run_id, status, result, branch, environment_id, url, unreachable_since, organized, activity, thread_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       run_id = excluded.run_id,
       status = excluded.status,
       result = excluded.result,
       branch = excluded.branch,
       url = excluded.url,
       unreachable_since = excluded.unreachable_since,
       organized = excluded.organized,
       activity = excluded.activity,
       updated_at = excluded.updated_at`,
  )

  // A newer session's tour replaces an older one's, and never the other way round.
  const writeTour = db.prepare(
    `INSERT INTO code_tours (pr_key, agent_id, tour, started_at, written_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(pr_key) DO UPDATE SET agent_id = excluded.agent_id, tour = excluded.tour, started_at = excluded.started_at, written_at = excluded.written_at
     WHERE excluded.started_at >= code_tours.started_at`,
  )

  function tourMetas(): Map<string, TourMeta> {
    const rows = db.prepare('SELECT pr_key, agent_id, written_at FROM code_tours').all() as { pr_key: string; agent_id: string; written_at: string }[]
    return new Map(rows.map((row) => [row.pr_key, { agentId: row.agent_id, writtenAt: row.written_at }]))
  }

  function initiatives(): Initiative[] {
    return (readInitiatives.all() as { id: string; name: string; created_at: string; updated_at: string }[]).map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  function assignments(): Map<string, string[]> {
    const map = new Map<string, string[]>()
    for (const row of readAssignments.all() as { initiative_id: string; pr_key: string }[]) {
      const list = map.get(row.pr_key) ?? []
      list.push(row.initiative_id)
      map.set(row.pr_key, list)
    }
    return map
  }

  function agentSessions(): { prKey: string; session: AgentSession }[] {
    return (
      readAgentSessions.all() as {
        agent_id: string
        pr_key: string
        provider: AgentProviderId
        kind: AgentSession['kind']
        prompt: string | null
        run_id: string
        status: AgentSession['status']
        result: string | null
        branch: string | null
        environment_id: string | null
        url: string | null
        unreachable_since: string | null
        organized: string | null
        activity: string | null
        thread_id: string | null
        created_at: string
        updated_at: string
      }[]
    ).map((row) => ({
      prKey: row.pr_key,
      session: {
        provider: row.provider,
        agentId: row.agent_id,
        runId: row.run_id,
        kind: row.kind,
        prompt: row.prompt,
        status: row.status,
        result: row.result,
        branch: row.branch,
        environmentId: row.environment_id,
        url: row.url,
        unreachableSince: row.unreachable_since,
        organized: row.organized ? (JSON.parse(row.organized) as SessionOrganized) : null,
        activity: row.activity ? (JSON.parse(row.activity) as AgentActivity) : null,
        threadId: row.thread_id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    }))
  }

  function repoAgents(): Map<string, RepoAgent> {
    const rows = db.prepare('SELECT repo, provider, environment_id, checkout, orca_agent, orca_environment FROM repo_agents').all() as {
      repo: string
      provider: string | null
      environment_id: string | null
      checkout: string | null
      orca_agent: string | null
      orca_environment: string | null
    }[]
    return new Map(
      rows.map((row) => [
        row.repo,
        {
          provider: isAgentProvider(row.provider) ? row.provider : null,
          environmentId: row.environment_id,
          checkout: row.checkout,
          orcaAgent: row.orca_agent,
          orcaEnvironment: row.orca_environment,
        },
      ]),
    )
  }

  function agentRouting(): AgentRouting {
    const row = db
      .prepare(
        'SELECT default_provider, fallback_provider, default_environment_id, orca_agent, orca_environment, orca_cleanup, disabled_providers FROM agent_settings WHERE id = 1',
      )
      .get() as
      | {
          default_provider: string
          fallback_provider: string | null
          default_environment_id: string | null
          orca_agent: string | null
          orca_environment: string | null
          orca_cleanup: number
          disabled_providers: string
        }
      | undefined
    const repos: AgentRouting['repos'] = {}
    const checkouts: Record<string, string> = {}
    const environments: Record<string, string> = {}
    const orcaAgents: Record<string, string> = {}
    const orcaEnvironments: Record<string, string> = {}
    for (const [repo, agent] of repoAgents()) {
      if (agent.provider) repos[repo] = agent.provider
      if (agent.checkout) checkouts[repo] = agent.checkout
      if (agent.environmentId) environments[repo] = agent.environmentId
      if (agent.orcaAgent) orcaAgents[repo] = agent.orcaAgent
      if (agent.orcaEnvironment) orcaEnvironments[repo] = agent.orcaEnvironment
    }
    return {
      defaultProvider: isAgentProvider(row?.default_provider) ? row.default_provider : DEFAULT_ROUTING.defaultProvider,
      fallbackProvider: isAgentProvider(row?.fallback_provider) ? row.fallback_provider : null,
      repos,
      checkouts,
      environments,
      defaultEnvironmentId: row?.default_environment_id ?? null,
      orcaAgents,
      defaultOrcaAgent: row?.orca_agent ?? null,
      orcaEnvironments,
      defaultOrcaEnvironment: row?.orca_environment ?? null,
      orcaCleanup: (row?.orca_cleanup ?? 1) === 1,
      disabledProviders: (row?.disabled_providers ?? '').split(',').filter(isAgentProvider),
    }
  }

  /** Each pull request's sessions as the browser sees them. A tour is left out of its answer: the review page reads it when shown. */
  function sessionsByPull(): Map<string, AgentSession[]> {
    const map = new Map<string, AgentSession[]>()
    for (const { prKey, session } of agentSessions()) {
      const list = map.get(prKey) ?? []
      list.push(session.kind === 'tour' ? { ...session, result: withoutTour(session.result) } : session)
      map.set(prKey, list)
    }
    return map
  }

  function linearLinks(): Map<string, string[]> {
    const map = new Map<string, string[]>()
    for (const row of db.prepare('SELECT pr_key, identifier FROM linear_links').all() as { pr_key: string; identifier: string }[]) {
      const list = map.get(row.pr_key) ?? []
      list.push(row.identifier)
      map.set(row.pr_key, list)
    }
    return map
  }

  function decorate(
    list: PullRequest[],
    tags: Map<string, string[]>,
    sessions: Map<string, AgentSession[]>,
    links: Map<string, string[]>,
    approvals: Record<string, string[]>,
    tours: Map<string, TourMeta>,
  ): PullRequest[] {
    return list.map((pr) => {
      const merged = mergeLinkedIssues(pr, links.get(pr.key) ?? [])
      const checks = Array.isArray(pr.checks) ? selectChecks(pr.checks) : pr.checks
      const decorated = {
        ...merged,
        checks,
        ci: Array.isArray(checks) ? ciLevel(checks) : pr.ci,
        initiativeIds: tags.get(pr.key) ?? [],
        agentSessions: sessions.get(pr.key) ?? [],
        tour: tours.get(pr.key) ?? null,
      }
      return Array.isArray(checks) ? withApprovalChecks(decorated, approvals[pr.repo] ?? []) : decorated
    })
  }

  function slimDeparted(pr: PullRequest): StoredDeparture {
    return {
      key: pr.key,
      repo: pr.repo,
      repoName: pr.repoName,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      author: pr.author,
      linearIssues: pr.linearIssues,
      viewerReviewedAt: pr.viewerReviewedAt ?? null,
      readyAt: pr.readyAt ?? null,
    }
  }

  /**
   * A pull request that was on a list and is not on either now has gone somewhere. It waits as pending
   * until GitHub says whether it merged, since leaving a list can also mean it closed or stopped asking for a review.
   */
  function noteDepartures(before: Lists, after: Lists) {
    const still = new Set([...after.mine, ...after.review].map((pr) => pr.key))
    const watched = new Set(watchedRepos())
    const now = new Date().toISOString()
    const add = db.prepare(`INSERT OR IGNORE INTO departed_pulls (pr_key, list, outcome, at, pull_request) VALUES (?, ?, 'pending', ?, ?)`)
    for (const [list, prs] of [
      ['mine', before.mine],
      ['review', before.review],
    ] as const) {
      for (const pr of prs) {
        if (!still.has(pr.key) && watched.has(pr.repo)) add.run(pr.key, list, now, JSON.stringify(slimDeparted(pr)))
      }
    }
    // One that is listed again is open again. A merge the queue made stays listed until a refresh drops it.
    const held = queue.heldKeys()
    for (const row of db.prepare('SELECT pr_key FROM departed_pulls').all() as { pr_key: string }[]) {
      if (still.has(row.pr_key) && !held.has(row.pr_key)) db.prepare('DELETE FROM departed_pulls WHERE pr_key = ?').run(row.pr_key)
    }
  }

  function departed(tags: Map<string, string[]>, sessions: Map<string, AgentSession[]>): DepartedPull[] {
    const since = new Date(Date.now() - DEPARTED_SHOWN_MS).toISOString()
    const rows = db
      .prepare(`SELECT pr_key, list, outcome, at, pull_request FROM departed_pulls WHERE outcome <> 'pending' AND at >= ? ORDER BY at DESC`)
      .all(since) as { pr_key: string; list: ListName; outcome: 'merged' | 'closed'; at: string; pull_request: string }[]
    return rows.map((row) => ({
      ...(JSON.parse(row.pull_request) as StoredDeparture),
      list: row.list,
      outcome: row.outcome,
      at: row.at,
      initiativeIds: tags.get(row.pr_key) ?? [],
      agentSessions: sessions.get(row.pr_key) ?? [],
    }))
  }

  function parseList(raw: string | null | undefined): PullRequest[] {
    if (!raw) return []
    return JSON.parse(raw) as PullRequest[]
  }

  function snapshot(): Snapshot {
    const row = readSnapshotRow.get() as SnapshotRow | undefined
    const tags = assignments()
    const sessions = sessionsByPull()
    const links = linearLinks()
    const approvals = approvalChecks()
    const tours = tourMetas()
    const bots = botSettings()
    const held = queue.heldKeys()
    const visible = (list: PullRequest[]) => (held.size === 0 ? list : list.filter((pr) => !held.has(pr.key)))
    const [pullRequests = [], reviewPullRequests = []] = row
      ? withBotReviews(
          [
            visible(decorate(parseList(row.pull_requests), tags, sessions, links, approvals, tours)),
            visible(decorate(parseList(row.review_pull_requests), tags, sessions, links, approvals, tours)),
          ],
          bots,
        )
      : []
    const repos = watchedRepos()
    return {
      viewer: row?.viewer ?? null,
      syncedAt: row?.synced_at ?? null,
      mineSyncedAt: row?.mine_synced_at ?? null,
      reviewSyncedAt: row?.review_synced_at ?? null,
      live,
      repos,
      repoMarks: repoMarks(),
      approvalChecks: approvals,
      botSettings: bots,
      botsSeen: botsSeen([pullRequests, reviewPullRequests], repos),
      agents: agentRouting(),
      pullRequests,
      reviewPullRequests,
      departed: departed(tags, sessions),
      initiatives: initiatives(),
      linearConfigured: row ? row.linear_configured === 1 : Boolean(process.env.LINEAR_API_KEY),
      warning: row?.warning ?? null,
    }
  }

  // Every write goes through this connection, so its running count of changed rows says whether the snapshot could differ.
  const readChanges = db.prepare('SELECT total_changes() AS changes')
  let live: ListName[] = []
  let built: { mark: string; body: string; etag: string; snap: Snapshot } | null = null
  /** The last few snapshots by tag, for telling a page that has one of them only what changed. */
  const recent = new Map<string, Snapshot>()
  function writes(): number {
    return (readChanges.get() as { changes: number }).changes
  }
  function snapshotJson() {
    const mark = `${writes()}:${Math.floor(Date.now() / 60_000)}:${live.join()}`
    if (built?.mark === mark) return built
    const snap = snapshot()
    const body = JSON.stringify(snap)
    // A rebuild that comes out the same keeps its tag, so a page that has it is told nothing changed.
    built = { mark, body, etag: tagOf(body), snap }
    recent.delete(built.etag)
    recent.set(built.etag, snap)
    for (const tag of recent.keys()) {
      if (recent.size <= RECENT_SNAPSHOTS) break
      recent.delete(tag)
    }
    return built
  }

  function snapshotPatch(base: string): string | null {
    const before = recent.get(base)
    return before ? JSON.stringify(diffSnapshot(base, before, snapshotJson().snap)) : null
  }

  function watchedRepos(): string[] {
    return (db.prepare('SELECT repo FROM watched_repos ORDER BY repo').all() as { repo: string }[]).map((row) => row.repo)
  }

  function repoMarks(): Record<string, RepoMark> {
    const rows = db.prepare('SELECT repo, icon, color FROM repo_marks').all() as { repo: string; icon: string; color: string }[]
    return Object.fromEntries(rows.map((row) => [row.repo, { icon: row.icon, color: row.color }]))
  }

  function approvalChecks(): Record<string, string[]> {
    const rows = db.prepare('SELECT repo, checks FROM repo_approval_checks').all() as { repo: string; checks: string }[]
    return Object.fromEntries(rows.map((row) => [row.repo, JSON.parse(row.checks) as string[]]))
  }

  function botSettings(): BotSettings {
    const rows = db.prepare('SELECT repo, bot, enabled FROM repo_bot_settings').all() as { repo: string; bot: string; enabled: number }[]
    const settings: BotSettings = {}
    for (const row of rows) settings[row.repo] = { ...settings[row.repo], [row.bot]: row.enabled === 1 }
    return settings
  }

  function storedRepos(): string[] {
    const names = new Set<string>()
    const row = readSnapshotRow.get() as SnapshotRow | undefined
    for (const pr of [...parseList(row?.pull_requests), ...parseList(row?.review_pull_requests)]) names.add(pr.repo)
    for (const rule of db.prepare('SELECT repo FROM repo_rules').all() as { repo: string }[]) names.add(rule.repo)
    for (const session of db.prepare('SELECT pr_key FROM agent_sessions').all() as { pr_key: string }[]) {
      const repo = pullKeyRepo(session.pr_key)
      if (repo) names.add(repo)
    }
    for (const repo of queue.repos()) names.add(repo)
    return [...names].sort()
  }

  function stripStored(list: PullRequest[]): PullRequest[] {
    return list.map((item) => {
      const { agentSessions: _sessions, botReviews: _bots, tour: _tour, ...pr } = withoutApprovalChecks(item)
      return { ...pr, initiativeIds: [] }
    })
  }

  function assertUniqueName(name: string, ignoreId?: string) {
    const existing = db.prepare('SELECT id FROM initiatives WHERE lower(name) = lower(?)').get(name) as { id: string } | undefined
    if (existing && existing.id !== ignoreId) {
      throw new Refused(`An initiative named "${name}" already exists.`, 409)
    }
  }

  return {
    snapshot,
    snapshotJson,
    snapshotPatch,
    writes,
    saveSnapshot(input) {
      const strip = stripStored
      const links = linearLinks()
      const keep = (list: PullRequest[]) => list.map((pr) => mergeLinkedIssues(pr, links.get(pr.key) ?? []))
      const existing = readSnapshotRow.get() as SnapshotRow | undefined
      const review = input.reviewPullRequests ?? parseList(existing?.review_pull_requests)
      noteDepartures({ mine: parseList(existing?.pull_requests), review: parseList(existing?.review_pull_requests) }, { mine: input.pullRequests, review })
      const watched = new Set(watchedRepos())
      for (const pr of review) {
        if (watched.has(pr.repo)) logReview(pr)
      }
      const mineSyncedAt = input.mineSyncedAt === undefined ? (existing?.mine_synced_at ?? null) : input.mineSyncedAt
      const reviewSyncedAt = input.reviewSyncedAt === undefined ? (existing?.review_synced_at ?? null) : input.reviewSyncedAt
      db.prepare(
        `INSERT INTO snapshot (id, viewer, synced_at, mine_synced_at, review_synced_at, linear_configured, warning, pull_requests, review_pull_requests)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           viewer = excluded.viewer,
           synced_at = excluded.synced_at,
           mine_synced_at = excluded.mine_synced_at,
           review_synced_at = excluded.review_synced_at,
           linear_configured = excluded.linear_configured,
           warning = excluded.warning,
           pull_requests = excluded.pull_requests,
           review_pull_requests = excluded.review_pull_requests`,
      ).run(
        input.viewer,
        input.syncedAt,
        mineSyncedAt,
        reviewSyncedAt,
        input.linearConfigured ? 1 : 0,
        input.warning,
        JSON.stringify(strip(keep(input.pullRequests))),
        JSON.stringify(strip(keep(review))),
      )
      return snapshot()
    },
    changePulls(change, viewer) {
      const row = readSnapshotRow.get() as SnapshotRow | undefined
      return this.saveSnapshot({
        viewer: viewer || row?.viewer || '',
        syncedAt: new Date().toISOString(),
        pullRequests: change(parseList(row?.pull_requests), 'mine'),
        reviewPullRequests: change(parseList(row?.review_pull_requests), 'review'),
        linearConfigured: row?.linear_configured === 1,
        warning: row?.warning ?? null,
      })
    },
    viewer() {
      return (readSnapshotRow.get() as SnapshotRow | undefined)?.viewer ?? null
    },
    syncedAt() {
      const row = readSnapshotRow.get() as SnapshotRow | undefined
      return { mine: row?.mine_synced_at ?? null, review: row?.review_synced_at ?? null }
    },
    setLive(lists) {
      live = lists
    },
    watchedSince() {
      const rows = db.prepare('SELECT repo, created_at FROM watched_repos').all() as { repo: string; created_at: string }[]
      return new Map(rows.map((row) => [row.repo, row.created_at]))
    },
    ruleCache() {
      return (
        db.prepare('SELECT repo, checks, required_approvals, dismiss_stale, path_reviews, fetched_at FROM repo_rules ORDER BY repo').all() as {
          repo: string
          checks: string
          required_approvals: number
          dismiss_stale: number
          path_reviews: string
          fetched_at: string
        }[]
      ).map((row) => ({
        repo: row.repo,
        checks: JSON.parse(row.checks) as string[],
        requiredApprovals: row.required_approvals,
        dismissStale: row.dismiss_stale === 1,
        ...(row.path_reviews === '[]' ? {} : { pathReviews: JSON.parse(row.path_reviews) as PathReview[] }),
        fetchedAt: row.fetched_at,
      }))
    },
    saveRules(repo, rules, fetchedAt) {
      db.prepare(
        `INSERT INTO repo_rules (repo, checks, required_approvals, dismiss_stale, path_reviews, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo) DO UPDATE SET
           checks = excluded.checks,
           required_approvals = excluded.required_approvals,
           dismiss_stale = excluded.dismiss_stale,
           path_reviews = excluded.path_reviews,
           fetched_at = excluded.fetched_at`,
      ).run(repo, JSON.stringify(rules.checks), rules.requiredApprovals, rules.dismissStale ? 1 : 0, JSON.stringify(rules.pathReviews ?? []), fetchedAt)
    },
    watchedRepos,
    watchRepo(repo) {
      db.prepare('INSERT INTO watched_repos (repo, created_at) VALUES (?, ?) ON CONFLICT(repo) DO NOTHING').run(repo, new Date().toISOString())
    },
    storedRepos,
    setRepoMark(repo, mark) {
      db.prepare(
        'INSERT INTO repo_marks (repo, icon, color) VALUES (?, ?, ?) ON CONFLICT(repo) DO UPDATE SET icon = excluded.icon, color = excluded.color',
      ).run(repo, mark.icon, mark.color)
    },
    setApprovalChecks(repo, checks) {
      if (checks.length === 0) db.prepare('DELETE FROM repo_approval_checks WHERE repo = ?').run(repo)
      else
        db.prepare('INSERT INTO repo_approval_checks (repo, checks) VALUES (?, ?) ON CONFLICT(repo) DO UPDATE SET checks = excluded.checks').run(
          repo,
          JSON.stringify(checks),
        )
    },
    trainSource() {
      const row = db.prepare('SELECT repo, path FROM train_source WHERE id = 1').get() as TrainSource | undefined
      return row ? { repo: row.repo, path: row.path } : null
    },
    setTrainSource(source) {
      if (!source) db.prepare('DELETE FROM train_source').run()
      else
        db.prepare('INSERT INTO train_source (id, repo, path) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET repo = excluded.repo, path = excluded.path').run(
          source.repo,
          source.path,
        )
    },
    machines() {
      const rows = db.prepare('SELECT * FROM machines ORDER BY name').all() as MachineRow[]
      return rows.flatMap((row) => {
        // A manifest stored by an older PR Dash that this one cannot read is left out, not allowed to break the list.
        const manifest = parseManifest(JSON.parse(row.manifest))
        if (!manifest) return []
        const { name, manifest_read_at, station_url, shown, alert, added_at } = row
        return [{ name, manifest, manifestReadAt: manifest_read_at, stationUrl: station_url, shown: shown === 1, alert: alert === 1, addedAt: added_at }]
      })
    },
    saveMachine(machine) {
      db.prepare(
        `INSERT INTO machines (name, manifest, manifest_read_at, station_url, added_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET manifest = excluded.manifest, manifest_read_at = excluded.manifest_read_at, station_url = excluded.station_url`,
      ).run(machine.name, JSON.stringify(machine.manifest), machine.manifestReadAt, machine.stationUrl, Date.now())
    },
    setMachineSwitches(name, { shown, alert }) {
      if (shown !== undefined) db.prepare('UPDATE machines SET shown = ? WHERE name = ?').run(shown ? 1 : 0, name)
      if (alert !== undefined) db.prepare('UPDATE machines SET alert = ? WHERE name = ?').run(alert ? 1 : 0, name)
    },
    forgetMachine(name) {
      db.prepare('DELETE FROM machines WHERE name = ?').run(name)
    },
    hostSwitches() {
      const row = db.prepare('SELECT shown, alert FROM host_machine WHERE id = 1').get() as { shown: number; alert: number } | undefined
      return { shown: (row?.shown ?? 1) === 1, alert: (row?.alert ?? 1) === 1 }
    },
    setHostSwitches({ shown, alert }) {
      db.prepare('INSERT INTO host_machine (id) VALUES (1) ON CONFLICT(id) DO NOTHING').run()
      if (shown !== undefined) db.prepare('UPDATE host_machine SET shown = ? WHERE id = 1').run(shown ? 1 : 0)
      if (alert !== undefined) db.prepare('UPDATE host_machine SET alert = ? WHERE id = 1').run(alert ? 1 : 0)
    },
    setBotSetting(repo, bot, enabled) {
      if (enabled === null) db.prepare('DELETE FROM repo_bot_settings WHERE repo = ? AND bot = ?').run(repo, bot)
      else
        db.prepare('INSERT INTO repo_bot_settings (repo, bot, enabled) VALUES (?, ?, ?) ON CONFLICT(repo, bot) DO UPDATE SET enabled = excluded.enabled').run(
          repo,
          bot,
          enabled ? 1 : 0,
        )
    },
    forgetRepo(repo) {
      if (queue.repoActive(repo)) {
        throw new Refused(`A merge is in progress for ${repo}. Cancel it before removing the repository.`, 409)
      }
      const like = repoKeyLike(repo)
      const row = readSnapshotRow.get() as SnapshotRow | undefined
      db.exec('BEGIN')
      try {
        queue.forgetRepo(repo)
        db.prepare('DELETE FROM repo_rules WHERE repo = ?').run(repo)
        db.prepare(`DELETE FROM agent_sessions WHERE pr_key LIKE ? ESCAPE '\\'`).run(like)
        db.prepare(`DELETE FROM code_tours WHERE pr_key LIKE ? ESCAPE '\\'`).run(like)
        db.prepare(`DELETE FROM initiative_pull_requests WHERE pr_key LIKE ? ESCAPE '\\'`).run(like)
        db.prepare(`DELETE FROM linear_links WHERE pr_key LIKE ? ESCAPE '\\'`).run(like)
        db.prepare(`DELETE FROM local_resolutions WHERE pr_key LIKE ? ESCAPE '\\'`).run(like)
        db.prepare(`DELETE FROM departed_pulls WHERE pr_key LIKE ? ESCAPE '\\'`).run(like)
        db.prepare(`DELETE FROM review_log WHERE pr_key LIKE ? ESCAPE '\\'`).run(like)
        db.prepare('DELETE FROM watched_repos WHERE repo = ?').run(repo)
        db.prepare('DELETE FROM repo_marks WHERE repo = ?').run(repo)
        db.prepare('DELETE FROM repo_approval_checks WHERE repo = ?').run(repo)
        db.prepare('DELETE FROM repo_bot_settings WHERE repo = ?').run(repo)
        db.prepare('DELETE FROM repo_agents WHERE repo = ?').run(repo)
        if (row) {
          const mine = stripStored(parseList(row.pull_requests).filter((pr) => pr.repo !== repo))
          const review = stripStored(parseList(row.review_pull_requests).filter((pr) => pr.repo !== repo))
          db.prepare('UPDATE snapshot SET pull_requests = ?, review_pull_requests = ? WHERE id = 1').run(JSON.stringify(mine), JSON.stringify(review))
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    createInitiative(name) {
      const trimmed = name.trim()
      if (!trimmed || trimmed.length > 80) throw new Refused('Initiative name must be 1–80 characters.')
      assertUniqueName(trimmed)
      const now = new Date().toISOString()
      const initiative: Initiative = { id: crypto.randomUUID(), name: trimmed, createdAt: now, updatedAt: now }
      db.prepare('INSERT INTO initiatives (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
        initiative.id,
        initiative.name,
        initiative.createdAt,
        initiative.updatedAt,
      )
      return initiative
    },
    renameInitiative(id, name) {
      const trimmed = name.trim()
      if (!trimmed || trimmed.length > 80) throw new Refused('Initiative name must be 1–80 characters.')
      assertUniqueName(trimmed, id)
      const now = new Date().toISOString()
      const result = db.prepare('UPDATE initiatives SET name = ?, updated_at = ? WHERE id = ?').run(trimmed, now, id)
      if (Number(result.changes) === 0) throw new Refused('Initiative not found.', 404)
      return { id, name: trimmed, createdAt: now, updatedAt: now }
    },
    deleteInitiative(id) {
      db.prepare('DELETE FROM initiatives WHERE id = ?').run(id)
    },
    setAssignments(initiativeId, prKeys, action) {
      const found = db.prepare('SELECT id FROM initiatives WHERE id = ?').get(initiativeId)
      if (!found) throw new Refused('Initiative not found.', 404)
      const now = new Date().toISOString()
      const insert = db.prepare('INSERT INTO initiative_pull_requests (initiative_id, pr_key, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      const remove = db.prepare('DELETE FROM initiative_pull_requests WHERE initiative_id = ? AND pr_key = ?')
      db.exec('BEGIN')
      try {
        for (const key of prKeys) {
          if (action === 'add') insert.run(initiativeId, key, now)
          else remove.run(initiativeId, key)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    pendingDepartures() {
      // One GitHub never answered for is not worth asking about for ever.
      db.prepare(`DELETE FROM departed_pulls WHERE outcome = 'pending' AND at < ?`).run(new Date(Date.now() - PENDING_KEPT_MS).toISOString())
      const rows = db.prepare(`SELECT pr_key, pull_request FROM departed_pulls WHERE outcome = 'pending'`).all() as { pr_key: string; pull_request: string }[]
      return rows.map((row) => {
        const pr = JSON.parse(row.pull_request) as StoredDeparture
        return { key: row.pr_key, repo: pr.repo, number: pr.number }
      })
    },
    resolveDeparture(key, outcome, at) {
      if (outcome === 'open') db.prepare(`DELETE FROM departed_pulls WHERE pr_key = ? AND outcome = 'pending'`).run(key)
      else
        db.prepare(`UPDATE departed_pulls SET outcome = ?, at = ? WHERE pr_key = ? AND outcome = 'pending'`).run(outcome, at ?? new Date().toISOString(), key)
    },
    activity() {
      const merges = db.prepare(`SELECT at, pull_request FROM departed_pulls WHERE list = 'mine' AND outcome = 'merged' ORDER BY at ASC`).all() as {
        at: string
        pull_request: string
      }[]
      const reviews = db.prepare('SELECT pull_request FROM review_log ORDER BY at ASC').all() as { pull_request: string }[]
      return {
        merged: merges.map((row) => {
          const pr = JSON.parse(row.pull_request) as StoredDeparture
          return { key: pr.key, repo: pr.repo, repoName: pr.repoName, number: pr.number, title: pr.title, url: pr.url, at: row.at, readyAt: pr.readyAt ?? null }
        }),
        reviewed: reviews.map((row) => JSON.parse(row.pull_request) as ActivityEvent),
        agents: agentSessions()
          .reverse()
          .flatMap(({ prKey, session }): AgentRun[] => {
            const repo = pullKeyRepo(prKey)
            const number = Number(prKey.slice(prKey.lastIndexOf('#') + 1))
            if (!repo || !Number.isInteger(number)) return []
            return [
              {
                id: session.agentId,
                key: prKey,
                repo,
                repoName: repo.slice(repo.indexOf('/') + 1),
                number,
                url: `https://github.com/${repo}/pull/${number}`,
                kind: session.kind,
                provider: session.provider,
                environmentId: session.environmentId,
                status: session.status,
                at: session.createdAt,
                changedAt: session.updatedAt,
              },
            ]
          }),
      }
    },
    agentSessions,
    saveAgentSession(prKey, session) {
      writeAgentSession.run(
        session.agentId,
        prKey,
        session.provider,
        session.kind,
        session.prompt,
        session.runId,
        session.status,
        session.result,
        session.branch,
        session.environmentId,
        session.url,
        session.unreachableSince,
        session.organized ? JSON.stringify(session.organized) : null,
        session.activity ? JSON.stringify(session.activity) : null,
        session.threadId ?? null,
        session.createdAt,
        session.updatedAt,
      )
      const tour = session.kind === 'tour' && session.status === 'finished' ? readTour(session.result) : null
      if (tour) writeTour.run(prKey, session.agentId, JSON.stringify(tour), session.createdAt, session.updatedAt)
    },
    tour(prKey) {
      const row = db.prepare('SELECT tour FROM code_tours WHERE pr_key = ?').get(prKey) as { tour: string } | undefined
      return row ? (JSON.parse(row.tour) as CodeTour) : null
    },
    agentRouting,
    setDefaultProvider(provider) {
      db.prepare(
        'INSERT INTO agent_settings (id, default_provider) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET default_provider = excluded.default_provider',
      ).run(provider)
    },
    setFallbackProvider(provider) {
      db.prepare(
        `INSERT INTO agent_settings (id, default_provider, fallback_provider) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET fallback_provider = excluded.fallback_provider`,
      ).run(DEFAULT_ROUTING.defaultProvider, provider)
    },
    defaultEnvironment() {
      const row = db.prepare('SELECT default_environment_id FROM agent_settings WHERE id = 1').get() as { default_environment_id: string | null } | undefined
      return row?.default_environment_id ?? null
    },
    setDefaultEnvironment(environmentId) {
      db.prepare(
        `INSERT INTO agent_settings (id, default_provider, default_environment_id) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET default_environment_id = excluded.default_environment_id`,
      ).run(DEFAULT_ROUTING.defaultProvider, environmentId)
    },
    setDefaultOrcaEnvironment(environmentId) {
      db.prepare(
        `INSERT INTO agent_settings (id, default_provider, orca_environment) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET orca_environment = excluded.orca_environment`,
      ).run(DEFAULT_ROUTING.defaultProvider, environmentId)
    },
    mergedSince(at) {
      const rows = db.prepare(`SELECT pr_key FROM departed_pulls WHERE outcome = 'merged' AND at >= ?`).all(at) as { pr_key: string }[]
      return rows.map((row) => row.pr_key)
    },
    setOrcaCleanup(on) {
      db.prepare(
        `INSERT INTO agent_settings (id, default_provider, orca_cleanup) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET orca_cleanup = excluded.orca_cleanup`,
      ).run(DEFAULT_ROUTING.defaultProvider, on ? 1 : 0)
    },
    setProviderEnabled(provider, on) {
      const off = new Set(agentRouting().disabledProviders)
      if (on) off.delete(provider)
      else off.add(provider)
      db.prepare(
        `INSERT INTO agent_settings (id, default_provider, disabled_providers) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET disabled_providers = excluded.disabled_providers`,
      ).run(DEFAULT_ROUTING.defaultProvider, [...off].join(','))
    },
    setDefaultOrcaAgent(agent) {
      db.prepare(
        `INSERT INTO agent_settings (id, default_provider, orca_agent) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET orca_agent = excluded.orca_agent`,
      ).run(DEFAULT_ROUTING.defaultProvider, agent)
    },
    repoAgents,
    setRepoAgent(repo, agent) {
      if (!agent.provider && !agent.environmentId && !agent.checkout && !agent.orcaAgent && !agent.orcaEnvironment) {
        db.prepare('DELETE FROM repo_agents WHERE repo = ?').run(repo)
        return
      }
      db.prepare(
        `INSERT INTO repo_agents (repo, provider, environment_id, checkout, orca_agent, orca_environment) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo) DO UPDATE SET provider = excluded.provider, environment_id = excluded.environment_id, checkout = excluded.checkout,
           orca_agent = excluded.orca_agent, orca_environment = excluded.orca_environment`,
      ).run(repo, agent.provider, agent.environmentId, agent.checkout, agent.orcaAgent, agent.orcaEnvironment)
    },
    queue,
    localResolutions() {
      const rows = db.prepare('SELECT item_id, at FROM local_resolutions').all() as { item_id: string; at: string }[]
      return Object.fromEntries(rows.map((row) => [row.item_id, row.at]))
    },
    setLocalResolution(prKey, itemId, at) {
      if (at === null) {
        db.prepare('DELETE FROM local_resolutions WHERE item_id = ?').run(itemId)
        return
      }
      db.prepare(
        'INSERT INTO local_resolutions (item_id, pr_key, at) VALUES (?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET pr_key = excluded.pr_key, at = excluded.at',
      ).run(itemId, prKey, at)
    },
    patchFeedback(key, counts) {
      const row = readSnapshotRow.get() as SnapshotRow | undefined
      if (!row) return
      const apply = (list: PullRequest[]) => list.map((pr) => (pr.key === key ? { ...pr, ...counts } : pr))
      const strip = (list: PullRequest[]) => list.map((pr) => ({ ...pr, initiativeIds: [] }))
      db.prepare('UPDATE snapshot SET pull_requests = ?, review_pull_requests = ? WHERE id = 1').run(
        JSON.stringify(strip(apply(parseList(row.pull_requests)))),
        JSON.stringify(strip(apply(parseList(row.review_pull_requests)))),
      )
    },
    updateLinearIssue(identifier, patch) {
      const row = readSnapshotRow.get() as SnapshotRow | undefined
      if (!row) throw new Error('Refresh pull requests before updating a Linear issue.')
      const pullRequests = parseList(row.pull_requests)
      const reviewPullRequests = parseList(row.review_pull_requests)
      const id = identifier.toUpperCase()
      let found = false
      for (const pr of [...pullRequests, ...reviewPullRequests]) {
        for (const issue of pr.linearIssues) {
          if (issue.identifier.toUpperCase() !== id) continue
          found = true
          if (patch.title) issue.title = patch.title
          if (patch.url) issue.url = patch.url
          issue.projectId = patch.projectId
          issue.projectName = patch.projectName
          issue.teamId = patch.teamId
          issue.status = patch.status
          issue.assignee = patch.assignee
        }
      }
      if (!found) throw new Error(`Issue ${identifier} is not on an open pull request.`)
      const strip = (list: PullRequest[]) => list.map((pr) => ({ ...pr, initiativeIds: [] }))
      db.prepare('UPDATE snapshot SET pull_requests = ?, review_pull_requests = ? WHERE id = 1').run(
        JSON.stringify(strip(pullRequests)),
        JSON.stringify(strip(reviewPullRequests)),
      )
      return snapshot()
    },
    linearLinks,
    attachLinearIssue(prKey, issue) {
      const row = readSnapshotRow.get() as SnapshotRow | undefined
      if (!row) throw new Error('Refresh pull requests before linking an issue.')
      const stored = { ...issue, identifier: issue.identifier.toUpperCase() }
      let found = false
      const add = (list: PullRequest[]) =>
        list.map((pr) => {
          if (pr.key !== prKey) return pr
          found = true
          const issues = pr.linearIssues ?? []
          const index = issues.findIndex((item) => item.identifier.toUpperCase() === stored.identifier)
          const linearIssues = index === -1 ? [...issues, stored] : issues.map((item, position) => (position === index ? { ...item, ...stored } : item))
          return { ...pr, linearIssues }
        })
      const pullRequests = add(parseList(row.pull_requests))
      const reviewPullRequests = add(parseList(row.review_pull_requests))
      if (!found) throw pullGone()
      const strip = (list: PullRequest[]) => list.map((pr) => ({ ...pr, initiativeIds: [] }))
      db.exec('BEGIN')
      try {
        db.prepare('INSERT INTO linear_links (pr_key, identifier) VALUES (?, ?) ON CONFLICT DO NOTHING').run(prKey, stored.identifier)
        db.prepare('UPDATE snapshot SET pull_requests = ?, review_pull_requests = ? WHERE id = 1').run(
          JSON.stringify(strip(pullRequests)),
          JSON.stringify(strip(reviewPullRequests)),
        )
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return snapshot()
    },
  }
}
