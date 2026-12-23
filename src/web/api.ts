import type { Activity } from '../shared/activity.ts'
import type { Answers, SessionRef, Transcript } from '../shared/transcript.ts'
import type { AgentThreads } from '../shared/agent-threads.ts'
import type { AgentChecks, AgentRequest } from '../shared/agents.ts'
import type { PullDiff, ReviewRequest, StackNeighbour } from '../shared/diff.ts'
import type { FeedbackPayload } from '../shared/feedback.ts'
import type { FleetReport } from '../shared/fleet.ts'
import type { HistoryDay, HistoryDays } from '../shared/history.ts'
import type { UsageDays, UsageReport } from '../shared/usage.ts'
import type { QueueSnapshot, StackMethod } from '../shared/queue.ts'
import type { MachineListing, MachinePowerAction, MachineSuggestion } from '../shared/machine-list.ts'
import type { RepoCatalog } from '../shared/repos.ts'
import { applyPatch, type SnapshotPatch } from '../shared/snapshot-patch.ts'
import type { CodeTour } from '../shared/tour.ts'
import type { TrainsSnapshot } from '../shared/trains.ts'
import type { PullState } from '../shared/diff.ts'
import { SYNC_CANCELLED, type FeedbackLoad, type SyncStatus } from '../shared/sync.ts'
import type { AgentProviderId, LinearAssignee, LinearStatus, PullRequest, RepoMark, Snapshot, ListName } from '../shared/types.ts'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return read<T>(await fetch(path, init))
}

async function read<T>(response: Response): Promise<T> {
  const text = await response.text()
  let body: { error?: string; code?: string } = {}
  if (text) {
    try {
      body = JSON.parse(text) as { error?: string; code?: string }
    } catch {
      if (!response.ok) throw new Error(text.slice(0, 240))
      throw new Error('The server returned an unreadable response.')
    }
  }
  // The body rides along for callers that act on more than the message.
  if (!response.ok) throw Object.assign(new Error(body.error || response.statusText), { body })
  return body as T
}

// The snapshot and the merge queue are read again whenever the server says they changed, and both are large. The
// server tags each answer, so one that has not changed comes back empty and the last is used again.
const lastRead = new Map<string, { etag: string; body: unknown }>()

async function readTagged<T>(name: string, path: string, whole: (body: unknown, known: unknown) => T = (body) => body as T): Promise<T> {
  const known = lastRead.get(name)
  const response = await fetch(path, { cache: 'no-store', headers: known ? { 'If-None-Match': known.etag } : undefined })
  if (response.status === 304 && known) return known.body as T
  const body = whole(await read<unknown>(response), known?.body)
  const etag = response.headers.get('ETag')
  if (etag) lastRead.set(name, { etag, body })
  else lastRead.delete(name)
  return body
}

function readSnapshot(focus?: ListName): Promise<Snapshot> {
  return readTagged('snapshot', focus ? `/api/snapshot?patch=1&focus=${focus}` : '/api/snapshot?patch=1', (body, known) => {
    const answer = body as Snapshot | SnapshotPatch
    return 'base' in answer ? applyPatch(known as Snapshot, answer) : answer
  })
}

/** A refresh that was cancelled to make way for another. Nothing went wrong, so nothing is said. */
export function syncCancelled(caught: unknown): boolean {
  return (caught as { body?: { code?: unknown } } | null)?.body?.code === SYNC_CANCELLED
}

function post<T>(path: string, payload: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
}

export type { FeedbackLoad, SyncHistoryEntry, SyncJob, SyncKind, SyncStatus } from '../shared/sync.ts'

const named = ({ provider, threadId, environmentId }: SessionRef) => ({ provider, thread: threadId, environment: environmentId })

export const api = {
  snapshot: readSnapshot,
  status: () => request<SyncStatus>('/api/status'),
  repos: () => request<RepoCatalog>('/api/repos'),
  machines: () => request<{ machines: MachineListing[] }>('/api/machines'),
  machineSuggestions: () => request<{ suggestions: MachineSuggestion[] }>('/api/machines/suggestions'),
  addMachine: (input: { name: string } | { stationUrl: string }) => post<{ machine: MachineListing; machines: MachineListing[] }>('/api/machines', input),
  removeMachine: (id: string) => request<{ machines: MachineListing[] }>(`/api/machines/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setMachineSwitches: (id: string, switches: { shown?: boolean; alert?: boolean }) =>
    request<{ machines: MachineListing[] }>(`/api/machines/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(switches),
    }),
  readMachineManifest: (id: string) => post<{ machines: MachineListing[] }>(`/api/machines/${encodeURIComponent(id)}/manifest`, {}),
  machinePower: (id: string, action: MachinePowerAction, confirm = false) =>
    post<{ machines: MachineListing[] }>(`/api/machines/${encodeURIComponent(id)}/power`, { action, confirm }),
  addRepo: (repo: string) => post<Snapshot>('/api/repos', { repo }),
  removeRepo: (repo: string) => post<Snapshot>('/api/repos/remove', { repo }),
  setRepoMark: (repo: string, mark: RepoMark) => post<Snapshot>('/api/repos/mark', { repo, ...mark }),
  setApprovalChecks: (repo: string, checks: string[]) => post<Snapshot>('/api/repos/approval-checks', { repo, checks }),
  setBotReviewer: (repo: string, bot: string, enabled: boolean | null) => post<Snapshot>('/api/repos/bot-reviewers', { repo, bot, enabled }),
  refresh: (focus: ListName = 'mine', full = false, interactive = false) => post<Snapshot>('/api/refresh', { focus, full, interactive }),
  enqueueSync: (kind: 'full' | 'rules', focus: ListName) => post<SyncStatus>('/api/sync', { kind, focus }),
  cancelSync: (id: string) => post<SyncStatus>(`/api/sync/${encodeURIComponent(id)}/cancel`, {}),
  feedback: (focus: ListName) => post<FeedbackLoad>('/api/feedback', { focus }),
  refreshPull: (key: string) => post<Snapshot>('/api/pulls/refresh', { key }),
  markReady: (key: string) => post<Snapshot>('/api/pulls/ready', { key }),
  createInitiative: (name: string) => post<Snapshot>('/api/initiatives', { name }),
  renameInitiative: (id: string, name: string) =>
    request<Snapshot>(`/api/initiatives/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  deleteInitiative: (id: string) => request<Snapshot>(`/api/initiatives/${id}`, { method: 'DELETE' }),
  assign: (initiativeId: string, prKeys: string[], action: 'add' | 'remove') => post<Snapshot>('/api/assignments', { initiativeId, prKeys, action }),
  rerun: (keys: string[], mode: 'failed' | 'all') =>
    post<{ reran: number; errors: string[]; runs: { repo: string; runId: number }[] }>('/api/rerun', { keys, mode }),
  startAgent: (key: string, request: AgentRequest, provider?: AgentProviderId) =>
    post<{ snapshot: Snapshot; agentId: string; provider: AgentProviderId; url: string | null; environmentId?: string | null }>('/api/pulls/agents', {
      key,
      ...request,
      provider,
    }),
  agentChecks: () => request<AgentChecks>('/api/agents/checks'),
  history: () => request<HistoryDays>('/api/history'),
  fleet: () => request<FleetReport>('/api/fleet'),
  usage: (days: UsageDays) => request<UsageReport>(`/api/usage?days=${days}`),
  historyDay: (day: string) => request<HistoryDay>(`/api/history/${day}`),
  agentThreads: (shown: boolean) => request<AgentThreads>(`/api/agents/threads${shown ? '?shown=1' : ''}`),
  agentSession: ({ provider, threadId, environmentId }: SessionRef, before: Transcript['earlier'] = null) => {
    const params = new URLSearchParams({ provider, thread: threadId })
    if (environmentId) params.set('environment', environmentId)
    if (before !== null) params.set('before', String(before))
    return request<Transcript>(`/api/agents/session?${params}`)
  },
  pairT3: () => post<{ pairUrl: string; origin: string }>('/api/agents/t3/pair', {}),
  /** A code for approving PR Dash's sign-in on T3 Code's page, which can carry more than a browser's pairing. */
  t3SignInCode: () => post<{ pairUrl: string; origin: string }>('/api/agents/t3/pair', { signIn: true }),
  pairT3Remote: (environmentId: string, ssh: string) => post<{ pairUrl: string; origin: string }>('/api/agents/t3/pair', { environmentId, ssh }),
  connectT3: () => post<{ authorizeUrl: string }>('/api/agents/t3/connect', {}),
  disconnectT3: () => post<Snapshot>('/api/agents/t3/disconnect', {}),
  openInOrca: (agentId: string) => post<{ opened: boolean }>('/api/agents/orca/open', { agentId }),
  sessionImage: ({ provider, threadId }: SessionRef, src: string) => `/api/agents/session/image?${new URLSearchParams({ provider, thread: threadId, src })}`,
  messageSession: (session: SessionRef, text: string, sendId: string) =>
    post<{ sent: boolean }>('/api/agents/session/message', { ...named(session), text, sendId }),
  stopSession: (session: SessionRef) => post<{ stopped: boolean }>('/api/agents/session/stop', named(session)),
  answerSession: (session: SessionRef, requestId: string, answers: Answers) =>
    post<{ sent: boolean }>('/api/agents/session/answer', { ...named(session), requestId, answers }),
  replyToOrca: (agentId: string, text: string) => post<{ sent: boolean }>('/api/agents/orca/reply', { agentId, text }),
  setDefaultOrcaAgent: (defaultOrcaAgent: string | null) => post<Snapshot>('/api/agents', { defaultOrcaAgent }),
  setDefaultOrcaEnvironment: (defaultOrcaEnvironment: string | null) => post<Snapshot>('/api/agents', { defaultOrcaEnvironment }),
  setAgentProviderEnabled: (provider: AgentProviderId, enabled: boolean) => post<Snapshot>('/api/agents', { provider, enabled }),
  setOrcaCleanup: (orcaCleanup: boolean) => post<Snapshot>('/api/agents', { orcaCleanup }),
  setDefaultAgent: (defaultProvider: AgentProviderId) => post<Snapshot>('/api/agents', { defaultProvider }),
  setFallbackAgent: (fallbackProvider: AgentProviderId | null) => post<Snapshot>('/api/agents', { fallbackProvider }),
  setDefaultEnvironment: (defaultEnvironmentId: string | null) => post<Snapshot>('/api/agents', { defaultEnvironmentId }),
  setRepoAgent: (
    repo: string,
    agent: {
      provider: AgentProviderId | null
      checkout: string | null
      environmentId?: string | null
      orcaAgent?: string | null
      orcaEnvironment?: string | null
    },
  ) => post<Snapshot>('/api/agents/repo', { repo, ...agent }),
  rebase: (key: string) => post<Snapshot>('/api/rebase', { key }),
  activity: () => request<Activity>('/api/activity'),
  mergeQueue: () => readTagged<QueueSnapshot>('mergeQueue', '/api/merge-queue'),
  trains: () => readTagged<TrainsSnapshot>('trains', '/api/trains'),
  keptTrains: () => request<TrainsSnapshot | null>('/api/trains/kept'),
  setTrainSource: (source: string | null) => post<TrainsSnapshot>('/api/trains/source', { source }),
  approveTrain: (repo: string, runId: number, decision: 'approved' | 'rejected', comment: string) =>
    post<TrainsSnapshot>('/api/trains/approve', { repo, runId, decision, comment }),
  holdTrains: (repo: string, action: 'set' | 'release', reason: string) => post<TrainsSnapshot>('/api/trains/hold', { repo, action, reason }),
  cutTrain: (repo: string) => post<TrainsSnapshot>('/api/trains/cut', { repo }),
  rerunChecks: (repo: string, runId: number) => post<TrainsSnapshot>('/api/trains/rerun', { repo, runId }),
  enqueue: (key: string, scope: 'pr' | 'downstack' | 'unapproved', method?: StackMethod) =>
    post<QueueSnapshot>('/api/merge-queue', method ? { key, scope, method } : { key, scope }),
  cancelMerge: (id: string) => post<QueueSnapshot>(`/api/merge-queue/${id}/cancel`, {}),
  retryMerge: (id: string) => post<QueueSnapshot>(`/api/merge-queue/${id}/retry`, {}),
  moveMerge: (id: string, direction: 'up' | 'down') => post<QueueSnapshot>(`/api/merge-queue/${id}/move`, { direction }),
  linearStatuses: (query: { teamId?: string | null; issue: string }) => {
    const key = query.teamId || query.issue
    return cached(statusRequests, key, () => {
      const params = query.teamId ? `teamId=${encodeURIComponent(query.teamId)}` : `issue=${encodeURIComponent(query.issue)}`
      return request<{ statuses: LinearStatus[] }>(`/api/linear/statuses?${params}`).then((body) => body.statuses)
    })
  },
  linearUsers: () => cached(userRequest, 'users', () => request<{ users: LinearAssignee[] }>('/api/linear/users').then((body) => body.users)),
  updateLinearIssue: (identifier: string, patch: { statusId?: string; assigneeId?: string | null }) =>
    post<Snapshot>(`/api/linear/issues/${encodeURIComponent(identifier)}`, patch),
  searchLinearIssues: (query: string) =>
    request<{ issues: { identifier: string; title: string | null; url: string | null }[] }>(`/api/linear/issues?q=${encodeURIComponent(query)}`).then(
      (body) => body.issues,
    ),
  linkLinearIssue: (key: string, identifier: string) => post<Snapshot>('/api/linear/links', { key, identifier }),
  setLocallyResolved: (key: string, itemId: string, resolved: boolean) => post<FeedbackPayload>('/api/feedback/local', { key, itemId, resolved }),
  /** Any pull request the token can read, on a list or not, with whether it is still open. */
  pull: (key: string) => request<{ pull: PullRequest; state: PullState }>(`/api/pull?key=${encodeURIComponent(key)}`),
  pullDiff: (key: string) => request<PullDiff>(`/api/diff?key=${encodeURIComponent(key)}`),
  fileText: (key: string, path: string, ref: string) => request<{ text: string }>(`/api/diff/file?${new URLSearchParams({ key, path, ref })}`),
  tour: (key: string) => request<{ tour: CodeTour }>(`/api/tour?key=${encodeURIComponent(key)}`),
  stackBelow: (key: string) => request<{ below: StackNeighbour[] }>(`/api/stack/below?key=${encodeURIComponent(key)}`),
  submitReview: (review: ReviewRequest) => post<{ ok: true }>('/api/review', review),
  pullFeedback: (key: string) => request<FeedbackPayload>(`/api/feedback?key=${encodeURIComponent(key)}`),
  replyToThread: (key: string, threadId: string, body: string) => post<FeedbackPayload>('/api/feedback/reply', { key, threadId, body }),
  replyToNote: (key: string, noteId: string, body: string) => post<FeedbackPayload>('/api/feedback/note', { key, noteId, body }),
  setThreadResolved: (key: string, threadId: string, resolved: boolean) => post<FeedbackPayload>('/api/feedback/resolve', { key, threadId, resolved }),
}

const statusRequests = new Map<string, Promise<LinearStatus[]>>()
const userRequest = new Map<string, Promise<LinearAssignee[]>>()

function cached<T>(slot: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const existing = slot.get(key)
  if (existing) return existing
  const pending = load().catch((error) => {
    slot.delete(key)
    throw error
  })
  slot.set(key, pending)
  return pending
}
