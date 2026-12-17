export type CiLevel = 'red' | 'yellow' | 'green' | 'pending' | 'none'

export type Check = {
  name: string
  status: string | null
  conclusion: string | null
  required: boolean
  url: string | null
  workflowName: string | null
  workflowRunId: number | null
  startedAt: string | null
  completedAt: string | null
  /** Required by the ruleset, but absent from the commit's check rollup. */
  unreported?: boolean
}

/** Head commit and combined check rollup. A later read can skip the full check list when this still matches. */
export type CheckRollup = {
  oid: string
  rollup: string | null
  count: number
}

/** Rollup from the last full check read, and when that read happened. */
export type CheckCursor = CheckRollup & {
  readAt: string
}

export type MergeMark = 'met' | 'unmet' | 'draft' | 'none'

export type Mergeable = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'

export type Reviewer = {
  login: string
  avatarUrl?: string | null
  human: boolean
  state: 'APPROVED' | 'CHANGES_REQUESTED'
  submittedAt: string | null
  /** The teams GitHub counts this review for, by id. Absent when it counts for none. */
  teams?: number[]
}

/** A person or team asked to review. A team's name is its org/slug. */
export type RequestedReviewer = {
  name: string
  avatarUrl: string | null
  team: boolean
}

/** A review that a ruleset requires from a team, for the paths a pull request changes. */
export type TeamReview = {
  teamId: number
  approvals: number
}

/** What a review bot reported, from its check on the head commit, a review, or a comment it keeps up to date. */
export type BotSignal = {
  /** A bot from `REVIEW_BOTS`. */
  bot: string
  state: 'ran' | 'running' | 'limited' | 'failed' | 'skipped'
  /** The commit it is about. Null when the bot did not say. */
  oid: string | null
  at: string | null
  /** What the bot said, such as why it skipped. */
  detail: string | null
  from: 'check' | 'review' | 'comment'
}

/**
 * A review bot's state on the head commit. `older` reviewed an earlier commit only. `waiting` and `missing`
 * have heard nothing from a bot that should have run, within the grace period after a push and past it.
 */
export type BotReview = {
  bot: string
  name: string
  state: 'ran' | 'older' | 'running' | 'waiting' | 'limited' | 'failed' | 'skipped' | 'missing'
  detail: string | null
  /** Worth the reader's attention: the bot did not review this pull request when it should have. */
  flagged: boolean
}

/** For each repository, the review bots turned on or off by hand. A bot left out follows its default. */
export type BotSettings = Record<string, Record<string, boolean>>

/** The bots that posted in a repository, counted over its listed pull requests, for the settings. */
export type RepoBots = {
  repo: string
  /** Listed pull requests a review bot is meant to look at: ready, and opened by a person. */
  total: number
  /** Known review bots, with how many of those pull requests each reported on, and how many it is flagged on. */
  reviewers: { bot: string; seen: number; flagged: number; limited: number }[]
  /** Every bot account that posted, with how many listed pull requests it posted on. */
  logins: { login: string; count: number }[]
}

export type LinearStatus = {
  id: string
  name: string
  type: string
  color: string
}

export type LinearAssignee = {
  id: string
  name: string
  avatarUrl: string | null
}

export type LinearIssue = {
  identifier: string
  title: string | null
  url: string | null
  projectId: string | null
  projectName: string | null
  teamId?: string | null
  status?: LinearStatus | null
  assignee?: LinearAssignee | null
}

export type PullRequest = {
  id: string
  key: string
  repo: string
  repoName: string
  number: number
  title: string
  url: string
  author: string
  authorAvatarUrl: string | null
  /** Opened by a bot account, such as Renovate. Missing on snapshots saved before this was read. */
  authorBot?: boolean
  isDraft: boolean
  createdAt: string
  /** When review could start: the last time it left draft, or when it was opened. Null on a draft, missing on snapshots saved before this was read. */
  readyAt?: string | null
  updatedAt: string
  committedAt: string | null
  additions: number
  deletions: number
  changedFiles: number
  baseRef: string
  headRef: string
  /** The head commit. Missing on snapshots saved before this was read. */
  headOid?: string | null
  /** The head branch lives in a fork, so this dashboard cannot fetch or push it from the repository. Missing on snapshots saved before this was read. */
  fromFork?: boolean
  defaultBranch: string
  squashMergeAllowed: boolean
  requiredApprovals: number
  dismissStale: boolean
  requiredCheckNames: string[]
  /** Required checks the repository marks as approvals. Absent when it marks none. */
  approvalCheckNames?: string[]
  /** The approval checks on this commit. They are kept out of `checks` and `ci`. */
  approvalChecks?: Check[]
  mergeable: Mergeable | null
  mergeStateStatus: string | null
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  mergeMark: MergeMark
  mergeDetail: string
  anyApproval: boolean
  humanApproval: boolean
  changesRequested: boolean
  reviewers: Reviewer[]
  /** People and teams asked to review who have not answered yet. Missing on snapshots saved before this was read. */
  requestedReviewers?: RequestedReviewer[]
  /** The team reviews its changed paths require. Absent when none do, and on snapshots saved before this was read. */
  teamReviews?: TeamReview[]
  /** When the signed-in viewer last submitted a review of any kind: an approval, a request for changes or comments. Missing on snapshots saved before this was read. */
  viewerReviewedAt?: string | null
  conflict: boolean
  behind: boolean
  checks: Check[]
  /** Set once checks have been read in full. Absent on snapshots saved before that. */
  checkCursor?: CheckCursor | null
  ci: CiLevel
  threadCount: number
  unresolvedCount: number
  awaitingYouCount: number
  unreadCount: number
  resolvedUnreadCount: number
  awaitingThreadUrl?: string | null
  unresolvedThreadUrl?: string | null
  unreadThreadUrl?: string | null
  resolvedUnreadThreadUrl?: string | null
  commentAwaitingCount: number
  reviewCommentAwaitingCount: number
  reviewPending: boolean
  threadsTruncated: boolean
  /** `updatedAt` the reply counts were loaded for. Missing means thread comments have not been read. */
  feedbackAt?: string | null
  linearIssues: LinearIssue[]
  initiativeIds: string[]
  /** Newest first. */
  agentSessions?: AgentSession[]
  /** The code tour an agent wrote for it, when there is one. Added when the snapshot is read; never stored with it. */
  tour?: TourMeta | null
  /** What the known review bots reported. Missing on snapshots saved before this was read. */
  botSignals?: BotSignal[]
  /** Every bot account that posted on the pull request, by login. */
  botLogins?: string[]
  /** Each review bot's state on the head commit, judged when the snapshot is read. Never stored. */
  botReviews?: BotReview[]
}

/** That a pull request has a stored code tour, and which agent wrote it. The tour itself is read when it is shown. */
export type TourMeta = { agentId: string; writtenAt: string }

export type AgentSessionStatus = 'creating' | 'running' | 'waiting' | 'finished' | 'failed' | 'cancelled' | 'expired'

export type AgentKind = 'conflict' | 'ci' | 'prompt' | 'thread' | 'threads' | 'stack-threads' | 'tour'

/** Where an agent runs. Each has a provider on the server. */
export type AgentProviderId = 'cursor' | 'inspect' | 't3' | 'orca'

export type AgentSession = {
  provider: AgentProviderId
  agentId: string
  runId: string
  kind: AgentKind
  /** The user's text, or the file a review-thread fix was aimed at. */
  prompt: string | null
  /** GitHub's ID for the review thread a review-thread fix was sent, so it can be sent again. Absent from sessions older than this. */
  threadId?: string | null
  status: AgentSessionStatus
  result: string | null
  branch: string | null
  /** The T3 Code environment the session runs in. Null is this machine, and every session of another provider. */
  environmentId: string | null
  /** The provider's page for the session, once it has one. */
  url: string | null
  /** When the provider stopped answering. While set, the status may be out of date. */
  unreachableSince: string | null
  /** How the provider's own app has filed the session. Absent when it keeps no such thing, as Cursor does not. */
  organized?: SessionOrganized | null
  /** How a running session is getting on, as far as its provider says. Cleared when it stops. */
  activity?: AgentActivity | null
  createdAt: string
  updatedAt: string
}

/** What a running agent last said and did. Either may be missing: not every provider shows both. */
export type AgentActivity = {
  /** The agent's newest note on its progress, in its own words. */
  note: string | null
  /** What it is doing now, such as `Reading t3.ts`. Only providers that show their tool calls give one. */
  doing: string | null
}

/** What the user did with a session in the provider's own app. Changing it is not news, so `updatedAt` stays. */
export type SessionOrganized = {
  /** Marked done there, so it is no longer unread here. */
  settled: boolean
  /** Put off until later there. It counts as read until the snooze ends. */
  snoozed: boolean
  /** Put away there, so it is not listed here either. */
  archived: boolean
}

/** Which provider starts agents: the default, and the repositories that use another. */
export type AgentRouting = {
  defaultProvider: AgentProviderId
  /** The providers switched off: none of them starts an agent, whatever a repository or a retry asks for. */
  disabledProviders?: AgentProviderId[]
  /** The provider to offer first when another cannot start an agent. Null offers whichever is ready. */
  fallbackProvider?: AgentProviderId | null
  repos: Record<string, AgentProviderId>
  /** The folder set by hand for T3 Code to work in on this machine, for each repository that has one. */
  checkouts?: Record<string, string>
  /** Where each repository's T3 Code threads start, for those that say: an environment, or `LOCAL_ENVIRONMENT`. */
  environments?: Record<string, string>
  /** Where T3 Code threads start unless a repository says otherwise. Null is this machine. */
  defaultEnvironmentId?: string | null
  /** Which of Orca's agents runs for each repository that says. */
  orcaAgents?: Record<string, string>
  /** Which of Orca's agents runs unless a repository says otherwise. Null is Orca's own default. */
  defaultOrcaAgent?: string | null
  /** Which machine's Orca runs each repository's agents, for those that say: a paired server, or `LOCAL_ENVIRONMENT`. */
  orcaEnvironments?: Record<string, string>
  /** The paired Orca server that runs agents unless a repository says otherwise. Null is this machine. */
  defaultOrcaEnvironment?: string | null
  /** Whether the Orca worktrees made for a pull request's agents are removed once it merges. */
  orcaCleanup?: boolean
}

export type RepoMark = { icon: string; color: string }

export type Initiative = {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

/** A pull request that left the lists because it merged or was closed, as it last looked on them. */
export type DepartedPull = {
  key: string
  repo: string
  repoName: string
  number: number
  title: string
  url: string
  author: string
  /** The list it was last on. */
  list: ListName
  outcome: 'merged' | 'closed'
  /** When it merged or closed. */
  at: string
  /** When the viewer last reviewed it, so a review still counts after the pull request has gone. */
  viewerReviewedAt?: string | null
  /** When review could start, so the time it took to merge can be told. Missing on one that left before this was kept. */
  readyAt?: string | null
  linearIssues: LinearIssue[]
  initiativeIds: string[]
  /** Newest first. */
  agentSessions: AgentSession[]
}

export type Snapshot = {
  viewer: string | null
  syncedAt: string | null
  mineSyncedAt: string | null
  reviewSyncedAt: string | null
  /** Lists the server is following on GitHub, so a change shows within seconds and they need no refresh. */
  live?: ListName[]
  /** Repositories a refresh is allowed to ask GitHub about. Empty until the user selects some. */
  repos: string[]
  /** Icon and colour the user picked for a repository. A repository without one gets a default from its name. */
  repoMarks?: Record<string, RepoMark>
  /** Required checks each repository treats as an approval rather than CI. */
  approvalChecks?: Record<string, string[]>
  /** Review bots turned on or off by hand, by repository. */
  botSettings?: BotSettings
  /** The bots that posted in each watched repository. */
  botsSeen?: RepoBots[]
  /** Absent on a snapshot from a server that only starts Cursor agents. */
  agents?: AgentRouting
  pullRequests: PullRequest[]
  reviewPullRequests: PullRequest[]
  /** Pull requests that merged or closed in the last 30 days, newest first. Absent on a snapshot from a server that does not keep them. */
  departed?: DepartedPull[]
  initiatives: Initiative[]
  linearConfigured: boolean
  warning: string | null
}

/** The two lists: the pull requests you wrote, and the ones that want your review. */
export type ListName = 'mine' | 'review'

export function isListName(value: unknown): value is ListName {
  return value === 'mine' || value === 'review'
}

export type SortKey = 'updated' | 'created' | 'size' | 'title' | 'repo' | 'ci'
export type SortDir = 'asc' | 'desc'
export type Sort = { key: SortKey; dir: SortDir }

export type Filters = {
  query: string
  repo: string | null
  hideDrafts: boolean
  ci: CiLevel | 'all'
  review: 'all' | 'unmet' | 'met' | 'human' | 'changes' | 'none'
  /** Whether the signed-in viewer's own approval should include or exclude a pull request. Only meaningful on the review tab. */
  approvedByMe: 'all' | 'only' | 'exclude'
  awaitingOnly: boolean
  /** Only pull requests your review was asked for, or that you have reviewed. Only meaningful on the review tab. */
  requestedOnly: boolean
  /** Only pull requests whose approval checks failed, so they still need a person's review. */
  approvalNeeded: boolean
  initiativeId: string | null
}

export const DEFAULT_SORT: Sort = { key: 'updated', dir: 'desc' }

export const DEFAULT_FILTERS: Filters = {
  query: '',
  repo: null,
  hideDrafts: false,
  ci: 'all',
  review: 'all',
  approvedByMe: 'all',
  awaitingOnly: false,
  requestedOnly: false,
  approvalNeeded: false,
  initiativeId: null,
}
