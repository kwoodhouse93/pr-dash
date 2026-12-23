import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { type Context, Hono } from 'hono'
import { createChangeFeed } from '../server/change-feed.ts'
import { agentThreads } from '../server/agent-threads.ts'
import { createSessionTokens } from '../server/session-tokens.ts'
import { machineSessions, startedByHand } from '../server/machine-sessions.ts'
import { createMachineStreams, machineStream } from '../server/machine-streams.ts'
import type { T3LiveThread, T3StoppedThread } from '../server/t3-threads.ts'
import { tagOf } from '../server/tag.ts'
import type { AgentThread } from '../shared/agent-threads.ts'
import { parseAgentRequest, providerFor, sessionNote } from '../shared/agents.ts'
import { stackMethodOf, type MergeEntry, type StackMethod } from '../shared/queue.ts'
import { validRepoMark } from '../shared/repo-marks.ts'
import type { AgentProviderId, AgentSession, PullRequest, Snapshot } from '../shared/types.ts'
import type { Answers } from '../shared/transcript.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { SessionCache } from '../shared/machines.ts'
import {
  mergedPulls,
  activity,
  agentChecks,
  catalog,
  diff,
  feedback,
  fileText,
  ISSUES,
  queue,
  snapshot,
  STATUSES,
  syncStatus,
  tour,
  USERS,
  withApprovals,
  botLists,
  trains,
  machines as demoMachines,
  VIEWER,
} from './data.ts'
import { demoHistoryDay, demoHistoryDays, demoRecent } from './history.ts'
import { demoFleet } from './fleet.ts'
import { demoUsage } from './usage.ts'
import { demoStations, demoTokens } from './machine-feed.ts'
import { DEMO_IMAGE, demoAnswer, demoAsks, demoSay, demoStop, demoTranscript } from './transcripts.ts'

// The dashboard on invented data, for screenshots and recordings. It answers the page's requests from memory:
// it reads no token, asks GitHub, Linear and the agent providers nothing, and forgets every change when it stops.

const snap: Snapshot = snapshot()
const merges = queue(snap)
const events = activity()
const releases = trains()
let made = 0
let machines: MachineListing[] = demoMachines()

const app = new Hono()

async function body<T extends object>(c: Context): Promise<Partial<T>> {
  const sent: unknown = await c.req.json().catch(() => null)
  return sent && typeof sent === 'object' ? (sent as Partial<T>) : {}
}

function everyPull(): PullRequest[] {
  return [...snap.pullRequests, ...snap.reviewPullRequests]
}

function pullAt(key: unknown): PullRequest | undefined {
  return [...everyPull(), ...mergedPulls(snap)].find((pr) => pr.key === key)
}

const sameSnapshot = (c: Context) => c.json(snap)

app.get('/api/snapshot', sameSnapshot)
app.get(
  '/api/changes',
  createChangeFeed(() => ({ snapshot: tagOf(JSON.stringify(snap)), queue: tagOf(JSON.stringify(merges)) })),
)
app.get('/api/status', (c) => c.json(syncStatus(snap)))
app.get('/api/activity', (c) => c.json(events))
app.get('/api/repos', (c) => c.json(catalog(snap)))
app.get('/api/agents/checks', (c) => c.json(agentChecks(snap)))
app.get('/api/merge-queue', (c) => c.json(merges))
app.get('/api/trains', (c) => c.json(releases))
app.get('/api/trains/kept', (c) => c.json(null))
app.post('/api/trains/source', (c) => c.json(releases))
// A hold is set or lifted a few seconds later, as the workflow would.
// A cut takes as long, and what was ready goes into a train that waits for approval.
app.post('/api/trains/hold', async (c) => {
  const { repo, action, reason } = await body<{ repo: string; action: string; reason: string }>(c)
  const line = releases.lines.find((item) => item.repo === repo)
  if (line && (action === 'set' || action === 'release')) {
    const at = new Date().toISOString()
    line.holdChange = { action, at, late: false }
    setTimeout(() => {
      line.hold = action === 'set' ? { by: VIEWER, reason: reason ?? '', at } : null
      line.holdChange = null
    }, 6000)
  }
  return c.json(releases)
})
app.post('/api/trains/cut', async (c) => {
  const { repo } = await body<{ repo: string }>(c)
  const line = releases.lines.find((item) => item.repo === repo)
  if (line?.next && line.cutUrl) {
    const at = new Date().toISOString()
    const { ready, staging } = line.next
    line.cut = { state: 'cutting', at, url: line.cutUrl }
    setTimeout(() => {
      const carried = line.current?.stage === 'waiting' ? line.current.pulls : []
      const run = { id: Date.now(), tag: 'v2.42.0', sha: ready[0]?.sha ?? '', url: line.cutUrl ?? '', stage: 'waiting' as const, startedAt: at, updatedAt: at }
      line.current = { ...run, pulls: [...ready, ...carried], steps: [], canApprove: true }
      line.day?.runs.push({ tag: run.tag, stage: run.stage, at })
      line.next = { ready: [], staging }
      line.cut = null
    }, 6000)
  }
  return c.json(releases)
})
app.post('/api/trains/approve', (c) => c.json(releases))
app.post('/api/trains/rerun', (c) => c.json(releases))

// Nothing is read from anywhere, so a refresh has nothing new to say.
app.post('/api/refresh', sameSnapshot)
app.post('/api/pulls/refresh', sameSnapshot)
app.post('/api/rebase', sameSnapshot)
app.post('/api/sync', (c) => c.json(syncStatus(snap)))
app.post('/api/sync/:id/cancel', (c) => c.json(syncStatus(snap)))
app.post('/api/feedback', (c) => c.json({ snapshot: snap, pending: 0, paused: false }))

app.post('/api/pulls/ready', async (c) => {
  const pr = pullAt((await body<{ key: string }>(c)).key)
  if (pr) Object.assign(pr, { isDraft: false, readyAt: new Date().toISOString(), mergeMark: 'unmet', reviewDecision: 'REVIEW_REQUIRED' })
  return c.json(snap)
})

app.post('/api/repos', async (c) => {
  const { repo } = await body<{ repo: string }>(c)
  if (repo && !snap.repos.includes(repo)) snap.repos = [...snap.repos, repo].sort()
  return c.json(snap)
})

app.post('/api/repos/remove', async (c) => {
  const { repo } = await body<{ repo: string }>(c)
  snap.repos = snap.repos.filter((name) => name !== repo)
  return c.json(snap)
})

app.post('/api/repos/approval-checks', async (c) => {
  const { repo, checks } = await body<{ repo: string; checks: string[] }>(c)
  if (repo && Array.isArray(checks)) {
    const approvals = { ...snap.approvalChecks, [repo]: checks }
    snap.approvalChecks = approvals
    snap.pullRequests = withApprovals(snap.pullRequests, approvals)
    snap.reviewPullRequests = withApprovals(snap.reviewPullRequests, approvals)
  }
  return c.json(snap)
})

app.post('/api/repos/bot-reviewers', async (c) => {
  const { repo, bot, enabled } = await body<{ repo: string; bot: string; enabled: boolean | null }>(c)
  if (repo && bot) {
    const settings: Record<string, boolean> = { ...snap.botSettings?.[repo] }
    if (typeof enabled !== 'boolean') delete settings[bot]
    else settings[bot] = enabled
    snap.botSettings = { ...snap.botSettings, [repo]: settings }
    Object.assign(snap, botLists(snap.pullRequests, snap.reviewPullRequests, snap.botSettings, snap.repos))
  }
  return c.json(snap)
})

app.post('/api/repos/mark', async (c) => {
  const mark = await body<{ repo: string; icon: string; color: string }>(c)
  const { repo } = mark
  if (repo && validRepoMark(mark)) snap.repoMarks = { ...snap.repoMarks, [repo]: { icon: mark.icon, color: mark.color } }
  return c.json(snap)
})

app.post('/api/initiatives', async (c) => {
  const name = (await body<{ name: string }>(c)).name?.trim()
  const now = new Date().toISOString()
  if (name) snap.initiatives = [...snap.initiatives, { id: `initiative-${++made}`, name, createdAt: now, updatedAt: now }]
  return c.json(snap)
})

app.patch('/api/initiatives/:id', async (c) => {
  const name = (await body<{ name: string }>(c)).name?.trim()
  const found = snap.initiatives.find((initiative) => initiative.id === c.req.param('id'))
  if (found && name) found.name = name
  return c.json(snap)
})

app.delete('/api/initiatives/:id', (c) => {
  const id = c.req.param('id')
  snap.initiatives = snap.initiatives.filter((initiative) => initiative.id !== id)
  for (const pr of everyPull()) pr.initiativeIds = pr.initiativeIds.filter((held) => held !== id)
  return c.json(snap)
})

app.post('/api/assignments', async (c) => {
  const { initiativeId, prKeys, action } = await body<{ initiativeId: string; prKeys: string[]; action: 'add' | 'remove' }>(c)
  for (const pr of everyPull()) {
    if (!initiativeId || !prKeys?.includes(pr.key)) continue
    const kept = pr.initiativeIds.filter((held) => held !== initiativeId)
    pr.initiativeIds = action === 'add' ? [...kept, initiativeId] : kept
  }
  return c.json(snap)
})

app.post('/api/agents', async (c) => {
  const { defaultProvider, fallbackProvider, defaultEnvironmentId, defaultOrcaAgent, defaultOrcaEnvironment, orcaCleanup, provider, enabled } = await body<{
    provider: AgentProviderId
    enabled: boolean
    defaultProvider: AgentProviderId
    fallbackProvider: AgentProviderId | null
    defaultEnvironmentId: string | null
    defaultOrcaAgent: string | null
    defaultOrcaEnvironment: string | null
    orcaCleanup: boolean
  }>(c)
  if (!snap.agents) return c.json(snap)
  if (provider && enabled !== undefined) {
    const off = (snap.agents.disabledProviders ?? []).filter((id) => id !== provider)
    snap.agents.disabledProviders = enabled ? off : [...off, provider]
    if (!enabled && snap.agents.fallbackProvider === provider) snap.agents.fallbackProvider = null
  } else if (orcaCleanup !== undefined) snap.agents.orcaCleanup = orcaCleanup
  else if (fallbackProvider !== undefined) snap.agents.fallbackProvider = fallbackProvider
  else if (defaultOrcaEnvironment !== undefined) snap.agents.defaultOrcaEnvironment = defaultOrcaEnvironment
  else if (defaultOrcaAgent !== undefined) snap.agents.defaultOrcaAgent = defaultOrcaAgent
  else if (defaultEnvironmentId !== undefined) snap.agents.defaultEnvironmentId = defaultEnvironmentId
  else if (defaultProvider) snap.agents.defaultProvider = defaultProvider
  return c.json(snap)
})

app.post('/api/agents/repo', async (c) => {
  const { repo, provider, environmentId, orcaAgent, orcaEnvironment } = await body<{
    repo: string
    provider: AgentProviderId | null
    environmentId: string | null
    orcaAgent: string | null
    orcaEnvironment: string | null
  }>(c)
  if (!snap.agents || !repo) return c.json(snap)
  const without = <T>(map: Record<string, T> | undefined) => Object.fromEntries(Object.entries(map ?? {}).filter(([name]) => name !== repo))
  snap.agents.repos = provider ? { ...snap.agents.repos, [repo]: provider } : without(snap.agents.repos)
  if (environmentId !== undefined)
    snap.agents.environments = environmentId ? { ...snap.agents.environments, [repo]: environmentId } : without(snap.agents.environments)
  if (orcaAgent !== undefined) snap.agents.orcaAgents = orcaAgent ? { ...snap.agents.orcaAgents, [repo]: orcaAgent } : without(snap.agents.orcaAgents)
  if (orcaEnvironment !== undefined)
    snap.agents.orcaEnvironments = orcaEnvironment ? { ...snap.agents.orcaEnvironments, [repo]: orcaEnvironment } : without(snap.agents.orcaEnvironments)
  return c.json(snap)
})

app.post('/api/agents/t3/disconnect', sameSnapshot)
app.post('/api/agents/orca/open', (c) => c.json({ opened: true }))
app.post('/api/agents/orca/reply', (c) => c.json({ sent: true }))

// An agent is listed as started and stays running, since there is nothing behind it to finish.
app.post('/api/pulls/agents', async (c) => {
  const sent = await body<{ key: string; provider: AgentProviderId }>(c)
  const request = parseAgentRequest(sent)
  const pr = pullAt(sent.key)
  if (!pr || !request) return c.json({ error: 'A pull request and an agent kind are required.' }, 400)
  const provider = sent.provider ?? providerFor(snap.agents, pr.repo)
  const now = new Date().toISOString()
  const agentId = `agent-demo-${++made}`
  const session: AgentSession = {
    provider,
    agentId,
    runId: `run-${agentId}`,
    kind: request.kind,
    prompt:
      request.kind === 'prompt'
        ? request.prompt
        : request.kind === 'thread'
          ? request.thread.path
          : request.kind === 'threads' || request.kind === 'stack-threads'
            ? sessionNote(request)
            : null,
    status: 'running',
    result: null,
    branch: pr.headRef,
    environmentId: provider === 't3' ? (snap.agents?.environments?.[pr.repo] ?? null) : null,
    url: null,
    unreachableSince: null,
    activity: { note: 'Reading the pull request and its diff.', doing: `Running \`gh pr diff ${pr.number}\`` },
    createdAt: now,
    updatedAt: now,
  }
  pr.agentSessions = [session, ...(pr.agentSessions ?? [])]
  return c.json({ snapshot: snap, agentId, provider, url: null, environmentId: session.environmentId })
})

// A queued merge waits its turn and never gets one, since nothing here merges.
app.post('/api/merge-queue', async (c) => {
  const { key, scope, method } = await body<{ key: string; scope: 'pr' | 'downstack' | 'unapproved'; method?: StackMethod }>(c)
  const pr = pullAt(key)
  if (!pr) return c.json({ error: 'That pull request is no longer on your lists.' }, 404)
  const now = new Date().toISOString()
  const id = `merge-demo-${++made}`
  const entry: MergeEntry = {
    id,
    position: merges.entries.length,
    kind: scope === 'unapproved' ? 'unapproved' : scope === 'downstack' ? 'stack' : 'pr',
    method: stackMethodOf(method),
    repo: pr.repo,
    trunk: pr.defaultBranch,
    title: pr.title,
    status: 'queued',
    error: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    steps: [
      {
        id: `step-${id}`,
        position: 0,
        prKey: pr.key,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        headRef: pr.headRef,
        headOid: `${pr.number}`.padEnd(40, 'a'),
        baseRef: pr.baseRef,
        baseOid: null,
        role: 'merge',
        status: 'queued',
        detail: null,
      },
    ],
    logs: [],
  }
  merges.entries.push(entry)
  return c.json(merges)
})

app.post('/api/merge-queue/:id/cancel', (c) => {
  merges.entries = merges.entries.filter((entry) => entry.id !== c.req.param('id'))
  return c.json(merges)
})

app.post('/api/merge-queue/:id/retry', (c) => c.json(merges))

app.post('/api/merge-queue/:id/move', async (c) => {
  const { direction } = await body<{ direction: 'up' | 'down' }>(c)
  const from = merges.entries.findIndex((entry) => entry.id === c.req.param('id'))
  const to = direction === 'up' ? from - 1 : from + 1
  if (from >= 0 && to >= 0 && to < merges.entries.length) {
    const [moved] = merges.entries.splice(from, 1)
    merges.entries.splice(to, 0, moved!)
    merges.entries.forEach((entry, position) => {
      entry.position = position
    })
  }
  return c.json(merges)
})

app.post('/api/rerun', (c) => c.json({ reran: 1, errors: [], runs: [] }))

app.get('/api/linear/statuses', (c) => c.json({ statuses: STATUSES }))
app.get('/api/linear/users', (c) => c.json({ users: USERS }))

app.get('/api/linear/issues', (c) => {
  const asked = (c.req.query('q') ?? '').toLowerCase()
  const issues = Object.values(ISSUES).filter((issue) => `${issue.identifier} ${issue.title}`.toLowerCase().includes(asked))
  return c.json({ issues: issues.map(({ identifier, title, url }) => ({ identifier, title, url })) })
})

app.post('/api/linear/links', async (c) => {
  const { key, identifier } = await body<{ key: string; identifier: string }>(c)
  const pr = pullAt(key)
  const issue = Object.values(ISSUES).find((known) => known.identifier === identifier)
  if (pr && issue && !pr.linearIssues.some((linked) => linked.identifier === identifier)) pr.linearIssues = [...pr.linearIssues, issue]
  return c.json(snap)
})

app.post('/api/linear/issues/:identifier', async (c) => {
  const { statusId, assigneeId } = await body<{ statusId: string; assigneeId: string | null }>(c)
  for (const pr of everyPull()) {
    for (const issue of pr.linearIssues) {
      if (issue.identifier !== c.req.param('identifier')) continue
      if (statusId) issue.status = STATUSES.find((status) => status.id === statusId) ?? issue.status
      if (assigneeId !== undefined) issue.assignee = USERS.find((user) => user.id === assigneeId) ?? null
    }
  }
  return c.json(snap)
})

// The threads read the same after a reply or a resolve: the demo shows the drawer, and keeps no conversation.
const threads = async (c: Context) => {
  const key = c.req.method === 'GET' ? c.req.query('key') : (await body<{ key: string }>(c)).key
  const pr = pullAt(key)
  return pr ? c.json(feedback(pr)) : c.json({ error: 'That pull request is no longer on your lists.' }, 404)
}
app.get('/api/feedback', threads)
app.post('/api/feedback/reply', threads)
app.post('/api/feedback/note', threads)
app.post('/api/feedback/resolve', threads)
app.post('/api/feedback/local', threads)

app.get('/api/pull', (c) => {
  const key = c.req.query('key')
  const listed = everyPull().find((pr) => pr.key === key)
  if (listed) return c.json({ pull: listed, state: 'open' })
  const merged = pullAt(key)
  return merged ? c.json({ pull: merged, state: 'merged' }) : c.json({ error: 'The demo has no such pull request.' }, 404)
})
app.get('/api/diff', (c) => {
  const pr = pullAt(c.req.query('key'))
  return pr ? c.json(diff(pr)) : c.json({ error: 'That pull request is no longer on your lists.' }, 404)
})
app.get('/api/tour', (c) => {
  const pr = pullAt(c.req.query('key'))
  const written = pr && tour(pr)
  return written ? c.json({ tour: written }) : c.json({ error: 'This pull request has no tour.' }, 404)
})
app.get('/api/diff/file', (c) => {
  const pr = pullAt(c.req.query('key'))
  const text = pr ? fileText(pr, c.req.query('path') ?? '') : null
  return text === null ? c.json({ error: 'That file is not in the pull request at that commit.' }, 404) : c.json({ text })
})
// Every demo stack starts on the trunk, so there is nothing below one to find.
app.get('/api/stack/below', (c) => c.json({ below: [] }))
// Every video in the demo's descriptions plays the same short clip.
app.get('/api/attachment', (c) =>
  c.body(readFileSync(path.resolve('src/demo/media/checkout.mp4')), 200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' }),
)
// A review is taken and forgotten: the demo shows the drawer, and GitHub hears nothing.
app.post('/api/review', (c) => c.json({ ok: true }))

app.get('/api/machines', (c) => c.json({ machines }))
// T3 Code's demo environment is devbox-ada, so the sessions started there are listed under it.
const t3Origins = () => ({ 'env-studio': machines.find((machine) => machine.id === 'devbox-ada')?.stationUrl ?? '' })
// Threads ada started in T3 Code itself: one on work that has no pull request yet, one at work on a pull request, and one watching another.
const t3Threads: T3LiveThread[] = [
  {
    threadId: 'demo-ledger',
    environmentId: 'env-studio',
    title: 'Import ledger entries from CSV',
    status: 'waiting',
    pulls: [],
    worktree: '/home/ada/worktrees/ledger/import',
    branch: 'feat/ledger-import',
    activity: { note: 'Two of the columns hold dates in different formats. Should I reject the file, or read both?', doing: null },
    url: 'https://t3.example/threads/env-studio/demo-ledger',
    createdAt: new Date(Date.now() - 40 * 60_000).toISOString(),
  },
  {
    threadId: 'demo-confirmation',
    environmentId: 'env-studio',
    title: 'Answer the review of the confirmation page',
    status: 'working',
    pulls: snap.pullRequests.filter((pr) => pr.number === 814).map(({ repo, number }) => ({ repo, number })),
    worktree: '/home/ada/worktrees/web/confirmation',
    activity: { note: 'The order number is there now. Checking it on a narrow screen.', doing: 'Running `npm test -- confirmation`' },
    url: 'https://t3.example/threads/env-studio/demo-confirmation',
    createdAt: new Date(Date.now() - 74 * 60_000).toISOString(),
  },
  {
    threadId: 'demo-watch',
    environmentId: null,
    title: 'See the guest checkout form through review',
    status: 'paused',
    pulls: snap.pullRequests.filter((pr) => pr.number === 812).map(({ repo, number }) => ({ repo, number })),
    worktree: '/Users/ada/worktrees/web/guest-checkout',
    activity: { note: 'The checks are green. Waiting for a review.', doing: null },
    url: 'https://t3.example/threads/local/demo-watch',
    createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
  },
]
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
// Ones that have stopped, the last to stop first.
const t3Stopped: T3StoppedThread[] = [
  {
    threadId: 'demo-rounding',
    environmentId: 'env-studio',
    title: 'Why do two invoices round differently?',
    worktree: '/home/ada/worktrees/api/rounding',
    status: 'finished',
    pulls: [],
    branch: null,
    activity: { note: 'One rounds each line and the other rounds the total. `invoiceTotal` should do the rounding for both.', doing: null },
    url: 'https://t3.example/threads/env-studio/demo-rounding',
    createdAt: minutesAgo(78),
    endedAt: minutesAgo(52),
  },
  {
    threadId: 'demo-fonts',
    environmentId: null,
    title: 'Load the fonts from our own server',
    worktree: null,
    status: 'cancelled',
    pulls: [],
    branch: 'chore/self-host-fonts',
    activity: { note: 'The fonts are copied over. Two pages still ask for the old address.', doing: null },
    url: 'https://t3.example/threads/local/demo-fonts',
    createdAt: minutesAgo(7 * 60),
    endedAt: minutesAgo(6 * 60 + 12),
  },
  {
    threadId: 'demo-seeds',
    environmentId: 'env-studio',
    title: 'Speed up seeding the test database',
    worktree: null,
    status: 'finished',
    pulls: [],
    branch: 'chore/faster-seeds',
    activity: { note: 'Seeding takes 4 seconds, down from 31. The rows go in together now.', doing: null },
    url: 'https://t3.example/threads/env-studio/demo-seeds',
    createdAt: minutesAgo(27 * 60),
    endedAt: minutesAgo(26 * 60),
  },
]
// One started in Inspect itself.
const cloudSessions: AgentThread[] = [
  {
    provider: 'inspect',
    threadId: 'demo-flaky',
    place: 'Cloud',
    environmentId: null,
    title: 'Find why the refund tests are flaky',
    status: 'finished',
    pulls: [],
    url: 'https://app.inspect.com/sessions/demo-flaky',
    createdAt: new Date(Date.now() - 5 * 60 * 60_000).toISOString(),
    tookMs: 14 * 60_000,
    costUsd: 1.36,
    tokens: demoTokens('claude-opus-5-5', 14),
  },
]
const sessionTokens = createSessionTokens()
/** What Claude still has ready, by machine: how long ago each was last used, and its size. */
function demoCaches(): Map<string, SessionCache[]> {
  const cache = (session: string, tool: string, worktree: string, minutes: number, tokens: number): SessionCache => {
    const at = Date.now() - minutes * 60_000
    return { session, tool, worktree, at, until: at + 60 * 60_000, tokens }
  }
  return new Map([
    [
      'devbox-ada',
      [
        cache('demo-ledger-engine', 'claude:t3-code', '/home/ada/worktrees/ledger/import', 6, 148_000),
        cache('demo-rounding-engine', 'claude:t3-code', '/home/ada/worktrees/api/rounding', 52, 213_000),
      ],
    ],
    ['devbox-milton', [cache('demo-claude', 'claude:cli', '/home/milton/code/ledger', 19, 96_000)]],
    ['local', [cache('demo-watch-engine', 'claude:t3-code', '/Users/ada/worktrees/web/guest-checkout', 34, 306_000)]],
  ])
}
app.get('/api/agents/threads', (c) =>
  c.json({
    recent: demoRecent(Date.now()),
    ...agentThreads(
      {
        t3: {
          // One that waited goes back to work once it is answered.
          going: () =>
            t3Threads.map((thread) =>
              thread.status === 'waiting' && !demoAsks(thread.threadId)
                ? { ...thread, status: 'working' as const, activity: { note: null, doing: 'Editing `parse-ledger.ts`' } }
                : thread,
            ),
          stopped: () => t3Stopped.filter((thread) => demoTranscript(thread.threadId)?.ended),
          unread: () => [],
          listed: (environments) => environments,
        },
        cloud: { recent: () => cloudSessions, unread: () => [] },
        open: machineStreams.open(),
        pulls: everyPull(),
        tokens: sessionTokens,
        caches: demoCaches(),
      },
      t3Origins(),
      machines,
      null,
      { activity: true },
    ),
  }),
)
app.get('/api/agents/session', (c) => {
  const transcript = demoTranscript(c.req.query('thread') ?? '')
  return transcript ? c.json(transcript) : c.json({ error: 'There is no such session.' }, 404)
})
app.get('/api/agents/session/image', (c) => c.body(DEMO_IMAGE, 200, { 'content-type': 'image/svg+xml' }))
app.post('/api/agents/session/message', async (c) => {
  const { thread = '', text = '' } = await body<{ thread: string; text: string }>(c)
  demoSay(thread, text)
  return c.json({ sent: true })
})
app.post('/api/agents/session/stop', async (c) => {
  demoStop((await body<{ thread: string }>(c)).thread ?? '')
  return c.json({ stopped: true })
})
app.post('/api/agents/session/answer', async (c) => {
  const { thread = '', answers = {} } = await body<{ thread: string; answers: Answers }>(c)
  demoAnswer(thread, answers)
  return c.json({ sent: true })
})
app.get('/api/history', (c) => c.json(demoHistoryDays(Date.now())))
app.get('/api/history/:day', (c) => c.json(demoHistoryDay(c.req.param('day'), machines, Date.now())))
app.get('/api/fleet', (c) => c.json(demoFleet(machines, Date.now())))
app.get('/api/usage', (c) => c.json(demoUsage(Number(c.req.query('days')), Date.now())))
const machineStreams = createMachineStreams(() => machines, {
  connect: demoStations(Date.now()),
  sessions: (shown, worktrees, open) =>
    machineSessions(
      shown,
      everyPull(),
      worktrees,
      { t3Origins: t3Origins(), orcaNames: {} },
      t3Threads,
      startedByHand(open, everyPull(), new Set(['devbox-ada'])),
    ),
})
machineStreams.start()
app.get('/api/machines/stream', machineStream(machineStreams))
app.get('/api/machines/suggestions', (c) =>
  c.json({
    suggestions: [
      { name: 'devbox-peter', online: true },
      { name: 'devbox-samir', online: false },
    ],
  }),
)
// Nothing is on the demo's tailnet, so adding a machine says what a real one would on a name it cannot reach.
app.post('/api/machines', async (c) => {
  const { name, stationUrl } = await body<{ name: string; stationUrl: string }>(c)
  return c.json(
    {
      error: `Nothing answered at ${stationUrl || `https://${name}.tailinitech.ts.net:7311`}. Check the machine is running and its station is served to the tailnet.`,
    },
    503,
  )
})
app.patch('/api/machines/:id', async (c) => {
  const { shown, alert } = await body<{ shown: boolean; alert: boolean }>(c)
  machines = machines.map((machine) =>
    machine.id === c.req.param('id') ? { ...machine, shown: shown ?? machine.shown, alert: alert ?? machine.alert } : machine,
  )
  return c.json({ machines })
})
app.delete('/api/machines/:id', (c) => {
  machines = machines.filter((machine) => machine.host || machine.id !== c.req.param('id'))
  return c.json({ machines })
})
// A start or stop takes a few seconds, as a real box's would, so the page shows it under way.
app.post('/api/machines/:id/power', async (c) => {
  const { action } = await body<{ action: string }>(c)
  const id = c.req.param('id')
  const set = (patch: Partial<MachineListing>) => {
    machines = machines.map((machine) => (machine.id === id ? { ...machine, ...patch } : machine))
  }
  if (action === 'start') {
    set({ power: 'starting', startedAt: Date.now() })
    setTimeout(() => set({ power: 'running' }), 6000)
  } else if (action === 'stop') {
    set({ power: 'stopping' })
    setTimeout(() => set({ power: 'stopped' }), 6000)
  }
  return c.json({ machines })
})
app.post('/api/machines/:id/manifest', (c) => {
  machines = machines.map((machine) => (machine.id === c.req.param('id') ? { ...machine, manifestReadAt: Date.now() } : machine))
  return c.json({ machines })
})

app.all('/api/*', (c) => c.json({ error: 'The demo does not do that.' }, 501))

const webRoot = path.resolve('dist/web')
if (!existsSync(path.join(webRoot, 'index.html'))) {
  console.error('There is no built page in dist/web. Run `npm run demo`, which builds it first.')
  process.exit(1)
}
app.use('/assets/*', serveStatic({ root: webRoot }))
app.get('*', (c) => c.html(readFileSync(path.join(webRoot, 'index.html'), 'utf8')))

const port = Number(process.env.DEMO_PORT ?? 4400)
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
  console.log(`pr-dash demo on http://127.0.0.1:${port}`)
})
