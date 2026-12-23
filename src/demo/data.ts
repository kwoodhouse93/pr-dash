import type { Activity, ActivityEvent, AgentRun } from '../shared/activity.ts'
import type { AgentChecks } from '../shared/agents.ts'
import { mergeReview, withApprovalChecks, withoutApprovalChecks } from '../shared/approval.ts'
import { botsSeen, withBotReviews } from '../shared/bots.ts'
import { ciLevel } from '../shared/ci.ts'
import { parsePatch, type PullDiff } from '../shared/diff.ts'
import type { FeedbackPayload } from '../shared/feedback.ts'
import { HOST_MACHINE_ID, type MachineListing } from '../shared/machine-list.ts'
import { MANIFEST_FORMAT, type MachineManifest } from '../shared/machines.ts'
import type { CodeTour } from '../shared/tour.ts'
import type { MergeEntry, MergeStep, QueueSnapshot } from '../shared/queue.ts'
import type { RepoCatalog } from '../shared/repos.ts'
import type { SyncStatus } from '../shared/sync.ts'
import type { ShipRow, StagedPull, TrainPull, TrainRun, TrainStage, TrainsSnapshot } from '../shared/trains.ts'
import type {
  AgentSession,
  BotSettings,
  BotSignal,
  Check,
  DepartedPull,
  LinearAssignee,
  LinearIssue,
  LinearStatus,
  PullRequest,
  Reviewer,
  Snapshot,
} from '../shared/types.ts'

// An invented company's pull requests, for screenshots that show nobody's real work. Every time is counted back
// from the moment the demo starts, so the ages on screen read the same whenever it is run.

const HOUR = 60 * 60 * 1000
const started = Date.now()

/** The time `hours` before the demo started. */
export function ago(hours: number): string {
  return new Date(started - hours * HOUR).toISOString()
}

export const VIEWER = 'ada'
const ORG = 'initech'

export const STATUSES: LinearStatus[] = [
  { id: 'status-todo', name: 'Todo', type: 'unstarted', color: '#e2e2e2' },
  { id: 'status-progress', name: 'In Progress', type: 'started', color: '#f2c94c' },
  { id: 'status-review', name: 'In Review', type: 'started', color: '#5e6ad2' },
  { id: 'status-done', name: 'Done', type: 'completed', color: '#4cb782' },
]

export const USERS: LinearAssignee[] = [
  { id: 'user-ada', name: 'Ada Marsh', avatarUrl: null },
  { id: 'user-grace', name: 'Grace Okafor', avatarUrl: null },
  { id: 'user-linus', name: 'Linus Berg', avatarUrl: null },
  { id: 'user-margaret', name: 'Margaret Chen', avatarUrl: null },
]

function issue(number: number, title: string, project: string | null, status: number, assignee: number | null): LinearIssue {
  const identifier = `ENG-${number}`
  return {
    identifier,
    title,
    url: `https://linear.app/${ORG}/issue/${identifier}`,
    projectId: project ? `project-${project.toLowerCase().replaceAll(' ', '-')}` : null,
    projectName: project,
    teamId: 'team-eng',
    status: STATUSES[status]!,
    assignee: assignee === null ? null : USERS[assignee]!,
  }
}

export const ISSUES = {
  guest: issue(412, 'Check out without an account', 'Checkout redesign', 2, 0),
  confirmation: issue(415, 'Confirm a guest’s order', 'Checkout redesign', 1, 0),
  cards: issue(418, 'Save a card for next time', 'Checkout redesign', 1, 0),
  address: issue(424, 'Remember the delivery address', 'Checkout redesign', 2, 0),
  summary: issue(421, 'Order summary beside the form', 'Checkout redesign', 2, 1),
  metering: issue(431, 'Meter API calls for each workspace', 'Usage billing', 1, 0),
  proration: issue(436, 'Prorate a plan change mid-cycle', 'Usage billing', 2, 3),
  limits: issue(440, 'Rate limit the public API', null, 2, 0),
  events: issue(447, 'Paginate the events endpoint', null, 2, 2),
}

const LAUNCH = 'initiative-launch'

function check(name: string, state: 'pass' | 'fail' | 'running', required: boolean, endedHoursAgo: number, run: number): Check {
  return {
    name,
    status: state === 'running' ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion: state === 'running' ? null : state === 'pass' ? 'SUCCESS' : 'FAILURE',
    required,
    url: null,
    workflowName: 'CI',
    workflowRunId: run,
    startedAt: ago(endedHoursAgo + 0.2),
    completedAt: state === 'running' ? null : ago(endedHoursAgo),
  }
}

function checks(state: 'pass' | 'fail' | 'running' | 'flaky', hoursAgo: number, run: number): Check[] {
  return [
    check('Typecheck', 'pass', true, hoursAgo, run),
    check('Unit tests', state === 'running' ? 'running' : 'pass', true, hoursAgo, run),
    check('End to end', state === 'fail' ? 'fail' : state === 'running' ? 'running' : 'pass', true, hoursAgo, run),
    check('Preview deploy', state === 'flaky' ? 'fail' : 'pass', false, hoursAgo, run),
  ]
}

/** The api repository's rules require an approval check, which the demo marks as one. */
const REVIEW_CHECK = 'Engineering review'
const APPROVAL_REPO = 'api'

function requiredNames(repo: string): string[] {
  return ['Typecheck', 'Unit tests', 'End to end', ...(repo === APPROVAL_REPO ? [REVIEW_CHECK] : [])]
}

/** Applies the repositories' approval checks to the pull requests, as the server does when it reads the snapshot. */
export function withApprovals(list: PullRequest[], approvals: Record<string, string[]>): PullRequest[] {
  return list.map((pr) => withApprovalChecks(withoutApprovalChecks(pr), approvals[pr.repo] ?? []))
}

function approval(login: string, hoursAgo: number, state: Reviewer['state'] = 'APPROVED'): Reviewer {
  return { login, avatarUrl: null, human: true, state, submittedAt: ago(hoursAgo) }
}

function session(over: Partial<AgentSession> & Pick<AgentSession, 'agentId' | 'kind' | 'status'>, hoursAgo: number): AgentSession {
  return {
    provider: 't3',
    runId: `run-${over.agentId}`,
    prompt: null,
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: ago(hoursAgo),
    updatedAt: ago(Math.max(hoursAgo - 0.3, hoursAgo / 2)),
    ...over,
  }
}

type Sketch = {
  repo: string
  number: number
  title: string
  author?: string
  head: string
  base?: string
  /** Hours since it was opened, and since it last changed. */
  opened: number
  updated: number
  size: [additions: number, deletions: number, files: number]
  ci: 'pass' | 'fail' | 'running' | 'flaky'
  review: PullRequest['reviewDecision']
  reviewers?: Reviewer[]
  draft?: boolean
  issues?: LinearIssue[]
  /** How each review bot did. Unset, CodeRabbit and Graphite reviewed the head, and Codex too on the viewer's own. */
  bots?: Partial<Record<'coderabbit' | 'graphite' | 'codex', BotSignal['state'] | 'older' | 'none'>>
  over?: Partial<PullRequest>
}

const DEMO_LOGINS: Record<string, string> = { coderabbit: 'coderabbitai', graphite: 'graphite-app', codex: 'chatgpt-codex-connector' }

/** The bot accounts that posted: the review bots that reported, Linear where an issue is linked, and Vercel's previews on web. */
function demoLogins(sketch: Sketch, signals: BotSignal[]): string[] {
  const logins = signals.map((signal) => DEMO_LOGINS[signal.bot] ?? signal.bot)
  if (sketch.issues?.length) logins.push('linear')
  if (sketch.repo === 'web') logins.push('vercel')
  if (sketch.number === 815) logins.push('copilot-pull-request-reviewer')
  return [...new Set(logins)].sort()
}

function botSignals(sketch: Sketch, head: string): BotSignal[] {
  const plan = { coderabbit: 'ran', graphite: 'ran', codex: (sketch.author ?? VIEWER) === VIEWER ? 'ran' : 'none', ...sketch.bots }
  return Object.entries(plan).flatMap(([bot, state]): BotSignal[] => {
    if (state === 'none') return []
    const at = ago(sketch.updated)
    const from = bot === 'codex' ? 'comment' : 'check'
    if (state === 'older') return [{ bot, state: 'ran', oid: `${head}-before`, at: ago(sketch.updated + 4), detail: null, from: 'review' }]
    const detail = state === 'limited' ? 'Rate limited' : null
    return [{ bot, state: state as BotSignal['state'], oid: head, at, detail, from }]
  })
}

function pull(sketch: Sketch): PullRequest {
  const repo = `${ORG}/${sketch.repo}`
  const reviewers = sketch.reviewers ?? []
  const isDraft = sketch.draft === true
  const merge = mergeReview(sketch.review, isDraft)
  const head = `${sketch.repo}-${sketch.number}-head`
  const list = [
    ...checks(sketch.ci, sketch.updated, sketch.number * 10),
    ...(sketch.repo === APPROVAL_REPO ? [check(REVIEW_CHECK, sketch.review === 'APPROVED' ? 'pass' : 'fail', true, sketch.updated, sketch.number * 10)] : []),
  ]
  return {
    id: `pull-${sketch.repo}-${sketch.number}`,
    key: `${repo}#${sketch.number}`,
    repo,
    repoName: sketch.repo,
    number: sketch.number,
    title: sketch.title,
    url: `https://github.com/${repo}/pull/${sketch.number}`,
    author: sketch.author ?? VIEWER,
    authorAvatarUrl: null,
    isDraft,
    createdAt: ago(sketch.opened),
    readyAt: isDraft ? null : ago(sketch.opened - 0.5),
    updatedAt: ago(sketch.updated),
    committedAt: ago(sketch.updated),
    additions: sketch.size[0],
    deletions: sketch.size[1],
    changedFiles: sketch.size[2],
    baseRef: sketch.base ?? 'main',
    headRef: sketch.head,
    headOid: head,
    defaultBranch: 'main',
    squashMergeAllowed: true,
    requiredApprovals: 1,
    dismissStale: false,
    requiredCheckNames: requiredNames(sketch.repo),
    mergeable: 'MERGEABLE',
    mergeStateStatus: sketch.review === 'APPROVED' && sketch.ci !== 'fail' && sketch.ci !== 'running' ? 'CLEAN' : 'BLOCKED',
    reviewDecision: sketch.review,
    mergeMark: merge.mark,
    mergeDetail: merge.detail,
    anyApproval: reviewers.some((reviewer) => reviewer.state === 'APPROVED'),
    humanApproval: reviewers.some((reviewer) => reviewer.state === 'APPROVED' && reviewer.human),
    changesRequested: reviewers.some((reviewer) => reviewer.state === 'CHANGES_REQUESTED'),
    reviewers,
    viewerReviewedAt: reviewers.find((reviewer) => reviewer.login === VIEWER)?.submittedAt ?? null,
    conflict: false,
    behind: false,
    checks: list,
    ci: ciLevel(list),
    threadCount: 0,
    unresolvedCount: 0,
    awaitingYouCount: 0,
    unreadCount: 0,
    resolvedUnreadCount: 0,
    commentAwaitingCount: 0,
    reviewCommentAwaitingCount: 0,
    reviewPending: false,
    threadsTruncated: false,
    feedbackAt: ago(sketch.updated),
    linearIssues: sketch.issues ?? [],
    initiativeIds: [],
    agentSessions: [],
    botSignals: isDraft ? [] : botSignals(sketch, head),
    botLogins: demoLogins(sketch, isDraft ? [] : botSignals(sketch, head)),
    ...sketch.over,
  }
}

/** The pull request whose review threads the demo can open. */
export const THREADS_KEY = `${ORG}/web#806`

function minePulls(): PullRequest[] {
  return [
    pull({
      repo: 'web',
      number: 812,
      title: 'Add the guest checkout form',
      head: 'ada/guest-checkout-form',
      opened: 52,
      updated: 3,
      size: [318, 24, 9],
      ci: 'pass',
      review: 'APPROVED',
      reviewers: [approval('grace', 5)],
      issues: [ISSUES.guest],
      over: { initiativeIds: [LAUNCH] },
    }),
    pull({
      repo: 'web',
      number: 813,
      title: 'Check a guest’s email and address before paying',
      head: 'ada/guest-checkout-validation',
      base: 'ada/guest-checkout-form',
      opened: 50,
      updated: 3,
      size: [142, 8, 5],
      ci: 'pass',
      review: 'APPROVED',
      reviewers: [approval('grace', 4)],
      issues: [ISSUES.guest],
      bots: { coderabbit: 'limited' },
      over: { initiativeIds: [LAUNCH], threadCount: 2, unresolvedCount: 0 },
    }),
    pull({
      repo: 'web',
      number: 814,
      title: 'Show a confirmation page to a guest',
      head: 'ada/guest-checkout-confirmation',
      base: 'ada/guest-checkout-validation',
      opened: 30,
      updated: 0.3,
      size: [96, 2, 4],
      ci: 'running',
      review: null,
      issues: [ISSUES.confirmation],
      over: { initiativeIds: [LAUNCH], threadCount: 2, unresolvedCount: 2, requestedReviewers: [{ name: 'grace', avatarUrl: null, team: false }] },
    }),
    pull({
      repo: 'web',
      number: 818,
      title: 'Remember the delivery address',
      head: 'ada/remember-address',
      opened: 20,
      updated: 1,
      size: [84, 11, 4],
      ci: 'pass',
      review: 'APPROVED',
      reviewers: [approval('barbara', 2)],
      issues: [ISSUES.address],
      bots: { graphite: 'none', codex: 'older' },
      over: { initiativeIds: [LAUNCH] },
    }),
    pull({
      repo: 'web',
      number: 806,
      title: 'Save a card for next time',
      head: 'ada/saved-cards',
      opened: 75,
      updated: 6,
      size: [412, 61, 14],
      ci: 'fail',
      review: 'CHANGES_REQUESTED',
      reviewers: [approval('grace', 20, 'CHANGES_REQUESTED')],
      issues: [ISSUES.cards],
      over: {
        initiativeIds: [LAUNCH],
        requestedReviewers: [
          { name: 'linus', avatarUrl: null, team: false },
          { name: `${ORG}/payments`, avatarUrl: null, team: true },
        ],
        threadCount: 5,
        unresolvedCount: 4,
        awaitingYouCount: 2,
        unreadCount: 1,
        awaitingThreadUrl: `https://github.com/${ORG}/web/pull/806#discussion_r1`,
        unresolvedThreadUrl: `https://github.com/${ORG}/web/pull/806#discussion_r1`,
        unreadThreadUrl: `https://github.com/${ORG}/web/pull/806#discussion_r2`,
        tour: { agentId: 'agent-tour-806', writtenAt: ago(0.1) },
        agentSessions: [
          session(
            {
              agentId: 'agent-tour-806',
              kind: 'tour',
              status: 'finished',
              url: 'https://t3.example/threads/agent-tour-806',
              result: 'Read the diff and the checkout module around it.',
            },
            0.2,
          ),
          session(
            {
              agentId: 'agent-ci-806',
              kind: 'ci',
              status: 'running',
              branch: 'ada/saved-cards',
              url: 'https://t3.example/threads/agent-ci-806',
              activity: {
                note: 'The lint job fails on an unused import in the card form. Removing it, then running lint again.',
                doing: 'Running `npm run lint`',
              },
            },
            0.4,
          ),
        ],
      },
    }),
    pull({
      repo: 'api',
      number: 1290,
      title: 'Count API calls for each workspace',
      head: 'ada/usage-counters',
      opened: 28,
      updated: 9,
      size: [264, 37, 11],
      ci: 'pass',
      review: 'REVIEW_REQUIRED',
      issues: [ISSUES.metering],
      over: {
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        conflict: true,
        agentSessions: [
          session(
            {
              agentId: 'agent-conflict-1290',
              kind: 'conflict',
              status: 'waiting',
              branch: 'ada/usage-counters',
              environmentId: 'env-studio',
              url: 'https://t3.example/threads/agent-conflict-1290',
              result: 'Both sides renamed `recordCall`. Should the counter keep the name from main, `trackCall`, or yours?',
            },
            1.5,
          ),
        ],
      },
    }),
    pull({
      repo: 'api',
      number: 1284,
      title: 'Rate limit requests by API key',
      head: 'ada/rate-limit-by-key',
      opened: 120,
      updated: 26,
      size: [187, 12, 6],
      ci: 'pass',
      review: 'APPROVED',
      reviewers: [approval('linus', 30), approval('margaret', 27)],
      issues: [ISSUES.limits],
      over: {
        behind: true,
        mergeStateStatus: 'BEHIND',
        agentSessions: [
          session(
            {
              agentId: 'agent-prompt-1284',
              kind: 'prompt',
              status: 'failed',
              prompt: 'Add a test for a key that goes over its limit twice in one window.',
              result: 'You have reached your usage limit. It resets at 18:00.',
              url: 'https://t3.example/threads/agent-prompt-1284',
            },
            0.8,
          ),
        ],
      },
    }),
    pull({
      repo: 'billing',
      number: 233,
      title: 'Put metered usage on the invoice',
      head: 'ada/metered-invoice-lines',
      opened: 16,
      updated: 14,
      size: [58, 3, 3],
      ci: 'flaky',
      review: null,
      draft: true,
      issues: [ISSUES.metering],
    }),
    pull({
      repo: 'infra',
      number: 77,
      title: 'Build the CI images on Node 22',
      head: 'ada/ci-node-22',
      opened: 200,
      updated: 44,
      size: [12, 12, 4],
      ci: 'pass',
      review: 'APPROVED',
      reviewers: [approval('alan', 46)],
      over: {
        agentSessions: [
          session(
            {
              provider: 'cursor',
              agentId: 'agent-prompt-77',
              kind: 'prompt',
              status: 'finished',
              prompt: 'Update the Dockerfiles that still pin Node 20.',
              result: 'Moved the three remaining images to Node 22 and pushed one commit.',
              branch: 'ada/ci-node-22',
              url: 'https://cursor.com/agents?id=agent-prompt-77',
            },
            47,
          ),
          session(
            {
              provider: 'inspect',
              agentId: 'demo77ci',
              kind: 'ci',
              status: 'finished',
              result: 'The image build failed on a stale lockfile. Regenerated it on Node 22 and pushed one commit.',
              branch: null,
              url: 'https://app.inspect.com/sessions/demo77ci',
            },
            20,
          ),
          session(
            {
              provider: 'orca',
              agentId: 'repo-infra::/Users/ada/orca/workspaces/infra/ada-ci-node-22#run-mxf0a1',
              kind: 'prompt',
              status: 'waiting',
              prompt: 'Drop the Node 20 images from the release matrix.',
              result: 'The release matrix still builds `node20-slim` for the legacy worker. Should I drop that image too, or keep it until the worker moves?',
              branch: null,
              url: null,
            },
            0.6,
          ),
        ],
      },
    }),
  ]
}

function reviewPulls(): PullRequest[] {
  return [
    pull({
      repo: 'web',
      number: 809,
      title: 'Keep the order summary beside the form',
      author: 'grace',
      head: 'grace/order-summary',
      opened: 9,
      updated: 2,
      size: [221, 40, 8],
      ci: 'pass',
      review: 'REVIEW_REQUIRED',
      issues: [ISSUES.summary],
      bots: { coderabbit: 'limited', graphite: 'running' },
      over: { initiativeIds: [LAUNCH], reviewPending: true },
    }),
    pull({
      repo: 'web',
      number: 815,
      title: 'Print receipts in dark mode',
      author: 'barbara',
      head: 'barbara/receipt-dark-mode',
      opened: 60,
      updated: 1,
      size: [74, 19, 5],
      ci: 'pass',
      review: 'CHANGES_REQUESTED',
      reviewers: [approval(VIEWER, 22, 'CHANGES_REQUESTED')],
      over: { threadCount: 2, unresolvedCount: 1, awaitingYouCount: 1, unreadCount: 1 },
    }),
    pull({
      repo: 'api',
      number: 1288,
      title: 'Paginate the events endpoint',
      author: 'linus',
      head: 'linus/events-pagination',
      opened: 33,
      updated: 18,
      size: [156, 71, 7],
      ci: 'pass',
      review: 'APPROVED',
      reviewers: [approval(VIEWER, 19)],
      issues: [ISSUES.events],
    }),
    pull({
      repo: 'billing',
      number: 230,
      title: 'Work out what a plan change costs mid-cycle',
      author: 'margaret',
      head: 'margaret/proration',
      opened: 26,
      updated: 4,
      size: [340, 22, 10],
      ci: 'pass',
      review: 'REVIEW_REQUIRED',
      issues: [ISSUES.proration],
      // Reviewed before the last push, so the review page's stack marks it as pushed to since.
      over: { viewerReviewedAt: ago(6), reviewPending: true },
    }),
    pull({
      repo: 'billing',
      number: 231,
      title: 'Show the prorated amount before confirming',
      author: 'margaret',
      head: 'margaret/proration-preview',
      base: 'margaret/proration',
      opened: 25,
      updated: 0.5,
      size: [88, 6, 4],
      ci: 'running',
      review: null,
      issues: [ISSUES.proration],
    }),
    pull({
      repo: 'infra',
      number: 79,
      title: 'Rotate the staging database password',
      author: 'alan',
      head: 'alan/rotate-staging-password',
      opened: 5,
      updated: 4.5,
      size: [9, 9, 2],
      ci: 'fail',
      review: 'REVIEW_REQUIRED',
      over: { reviewPending: true },
    }),
    pull({
      repo: 'api',
      number: 1290,
      title: 'Log slow queries over 500 ms',
      author: 'edsger',
      head: 'edsger/slow-query-log',
      opened: 14,
      updated: 6,
      size: [42, 3, 3],
      ci: 'pass',
      review: 'REVIEW_REQUIRED',
    }),
    pull({
      repo: 'web',
      number: 817,
      title: 'Fix a typo in the delivery estimate',
      author: 'ken-oss',
      head: 'main',
      opened: 30,
      updated: 8,
      size: [2, 2, 1],
      ci: 'pass',
      review: 'REVIEW_REQUIRED',
      over: { fromFork: true },
    }),
  ]
}

function departed(): DepartedPull[] {
  const gone = (repo: string, number: number, title: string, hoursAgo: number, list: DepartedPull['list'], author = VIEWER): DepartedPull => ({
    key: `${ORG}/${repo}#${number}`,
    repo: `${ORG}/${repo}`,
    repoName: repo,
    number,
    title,
    url: `https://github.com/${ORG}/${repo}/pull/${number}`,
    author,
    list,
    outcome: 'merged',
    at: ago(hoursAgo),
    viewerReviewedAt: list === 'review' ? ago(hoursAgo + 3) : null,
    readyAt: ago(hoursAgo + 20),
    linearIssues: [],
    initiativeIds: [],
    agentSessions: [],
  })
  return [
    gone('web', 801, 'Move the cart total into one component', 7, 'mine'),
    gone('api', 1281, 'Return 429 with a Retry-After header', 21, 'mine'),
    gone('web', 804, 'Fix the address form on narrow screens', 29, 'review', 'grace'),
    gone('billing', 228, 'Round invoice totals once, at the end', 50, 'mine'),
    gone('infra', 74, 'Cache node_modules between CI jobs', 70, 'review', 'alan'),
  ]
}

/** Both lists with their bot reviews judged, and the bots each repository has seen. */
export function botLists(
  mine: PullRequest[],
  review: PullRequest[],
  settings: BotSettings,
  repos: string[],
): Pick<Snapshot, 'pullRequests' | 'reviewPullRequests' | 'botsSeen'> {
  const [pullRequests = [], reviewPullRequests = []] = withBotReviews([mine, review], settings)
  return { pullRequests, reviewPullRequests, botsSeen: botsSeen([pullRequests, reviewPullRequests], repos) }
}

export function snapshot(): Snapshot {
  const repos = ['api', 'billing', 'infra', 'web'].map((name) => `${ORG}/${name}`)
  const approvalChecks = { [`${ORG}/${APPROVAL_REPO}`]: [REVIEW_CHECK] }
  return {
    viewer: VIEWER,
    syncedAt: ago(0.02),
    mineSyncedAt: ago(0.02),
    reviewSyncedAt: ago(0.02),
    live: ['mine', 'review'],
    repos,
    repoMarks: {
      [`${ORG}/web`]: { icon: 'globe', color: '#7fa6c4' },
      [`${ORG}/api`]: { icon: 'terminal', color: '#8fb07c' },
      [`${ORG}/billing`]: { icon: 'layers', color: '#cdb065' },
      [`${ORG}/infra`]: { icon: 'cloud', color: '#b79bd0' },
    },
    approvalChecks,
    agents: {
      defaultProvider: 't3',
      fallbackProvider: 'inspect',
      repos: { [`${ORG}/infra`]: 'inspect', [`${ORG}/billing`]: 'orca' },
      orcaAgents: { [`${ORG}/billing`]: 'codex' },
      defaultOrcaAgent: null,
      orcaEnvironments: { [`${ORG}/billing`]: 'orca-devbox' },
      defaultOrcaEnvironment: null,
      orcaCleanup: true,
      checkouts: {},
      environments: { [`${ORG}/api`]: 'env-studio' },
      defaultEnvironmentId: null,
    },
    botSettings: {},
    ...botLists(withApprovals(minePulls(), approvalChecks), withApprovals(reviewPulls(), approvalChecks), {}, repos),
    departed: departed(),
    initiatives: [{ id: LAUNCH, name: 'Winter launch', createdAt: ago(600), updatedAt: ago(600) }],
    linearConfigured: true,
    warning: null,
  }
}

export function catalog(snap: Snapshot): RepoCatalog {
  const others = ['design-tokens', 'docs', 'mobile', 'status-page'].map((name) => `${ORG}/${name}`)
  const selected = new Set(snap.repos)
  return {
    viewer: VIEWER,
    repos: [...new Set([...snap.repos, ...others])].sort().map((name) => ({ name, selected: selected.has(name), stored: selected.has(name), busy: false })),
    truncated: false,
    warning: null,
  }
}

export function syncStatus(snap: Snapshot): SyncStatus {
  const resetAt = new Date(started + 0.6 * HOUR).toISOString()
  return {
    running: false,
    message: 'Idle',
    completed: 0,
    total: 0,
    activity: null,
    queue: [],
    history: [
      { id: 'sync-3', kind: 'full', outcome: 'done', message: 'Read 14 pull requests', startedAt: ago(2.01), finishedAt: ago(2) },
      { id: 'sync-2', kind: 'rules', outcome: 'done', message: 'Read the rules of 4 repositories', startedAt: ago(26.01), finishedAt: ago(26) },
      { id: 'sync-1', kind: 'full', outcome: 'done', message: 'Read 13 pull requests', startedAt: ago(26.03), finishedAt: ago(26.02) },
    ],
    graphql: { paused: false, limit: 5000, remaining: 4312, resetAt, message: null, windows: [{ limit: 5000, remaining: 4312, resetAt }] },
    spending: [
      { resetAt: ago(5.4), limit: 5000, used: 4839, queries: { Review: 412, Checks: 176, Pulls: 604, States: 148, Behind: 203, Threads: 61 } },
      { resetAt: ago(3.4), limit: 5000, used: 1630, queries: { Review: 206, Checks: 88, Pulls: 402, States: 150, Behind: 96, Threads: 40 } },
      { resetAt: ago(0.4), limit: 5000, used: 1214, queries: { Review: 206, Checks: 71, Pulls: 318, States: 150, Behind: 84, Threads: 22 } },
      { resetAt, limit: 5000, used: 688, queries: { Review: 103, Checks: 44, Pulls: 158, States: 61, Behind: 37, Threads: 18 } },
    ],
    rules: snap.repos.map((repo) => ({ repo, fetchedAt: ago(26), checks: requiredNames(repo.slice(ORG.length + 1)) })),
  }
}

export function agentChecks(snap: Snapshot): AgentChecks {
  return {
    t3Origin: 'http://127.0.0.1:3773',
    providers: [
      { id: 't3', health: { state: 'ready', detail: null } },
      { id: 'cursor', health: { state: 'ready', detail: null } },
      { id: 'inspect', health: { state: 'ready', detail: null } },
      { id: 'orca', health: { state: 'ready', detail: 'Orca 1.4.282' } },
    ],
    orca: {
      agents: [
        { id: 'claude', name: 'Claude', default: true },
        { id: 'codex', name: 'Codex', default: false },
        { id: 'opencode', name: 'OpenCode', default: false },
      ],
      environments: [{ id: 'orca-devbox', name: 'Devbox', reachable: true, detail: null }],
    },
    t3: {
      connectedUntil: new Date(started + 24 * 20 * HOUR).toISOString(),
      environments: [{ id: 'env-studio', label: 'studio', host: 'studio.example.net', reachable: true, detail: null, ssh: 'ada@studio' }],
      environmentsProblem: null,
    },
    repos: Object.fromEntries(
      snap.repos.map((repo) => {
        const environmentId = snap.agents?.environments?.[repo] ?? null
        const folder = `${environmentId ? '/home/ada' : '/Users/ada'}/code/${repo.split('/')[1]}`
        return [repo, { environmentId, project: { title: repo.split('/')[1]!, folder }, checkout: null, checkoutProblem: null }]
      }),
    ),
  }
}

/** A small generator with a fixed seed, so the chart is the same shape on every run. */
function dice(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

export function activity(): Activity {
  const roll = dice(7)
  const repos = ['web', 'api', 'billing', 'infra']
  const merged: ActivityEvent[] = []
  const reviewed: ActivityEvent[] = []
  let number = 300
  for (let day = 110; day >= 0; day -= 1) {
    const weekday = new Date(started - day * 24 * HOUR).getDay()
    if (weekday === 0 || weekday === 6) continue
    for (const [events, most] of [
      [merged, 3],
      [reviewed, 4],
    ] as const) {
      const count = Math.floor(roll() * roll() * (most + 1))
      for (let index = 0; index < count; index += 1) {
        const repo = repos[Math.floor(roll() * repos.length)]!
        const hoursAgo = day * 24 + roll() * 8
        number += 1
        events.push({
          key: `${ORG}/${repo}#${number}`,
          repo: `${ORG}/${repo}`,
          repoName: repo,
          number,
          title: `Change ${number}`,
          url: `https://github.com/${ORG}/${repo}/pull/${number}`,
          at: ago(hoursAgo),
          readyAt: ago(hoursAgo + 2 + roll() * 40),
        })
      }
    }
  }
  const byTime = (left: { at: string }, right: { at: string }) => Date.parse(left.at) - Date.parse(right.at)
  merged.sort(byTime)
  return { merged, reviewed: reviewed.sort(byTime), agents: agentRuns(roll, merged).sort(byTime) }
}

/** Agents over the last three weeks, most of them finished, some on pull requests that have since merged. */
function agentRuns(roll: () => number, merged: ActivityEvent[]): AgentRun[] {
  const kinds = ['threads', 'threads', 'thread', 'ci', 'ci', 'conflict', 'prompt', 'stack-threads'] as const
  const repos = ['web', 'web', 'api', 'api', 'billing', 'infra']
  const late = merged.slice(-12)
  const runs: AgentRun[] = []
  for (let day = 20; day >= 0; day -= 1) {
    const weekday = new Date(started - day * 24 * HOUR).getDay()
    const count = weekday === 0 || weekday === 6 ? Math.floor(roll() * 1.3) : 2 + Math.floor(roll() * 6)
    for (let index = 0; index < count; index += 1) {
      const kind = kinds[Math.floor(roll() * kinds.length)]!
      const pull = roll() < 0.4 ? late[Math.floor(roll() * late.length)] : undefined
      const repoName = pull?.repoName ?? repos[Math.floor(roll() * repos.length)]!
      const number = pull?.number ?? 200 + Math.floor(roll() * 90)
      // Today's are spread over the hours so far, so none starts in the future.
      const hoursAgo = day === 0 ? roll() * Math.min(8, new Date(started).getHours()) : day * 24 + roll() * 8 - 4
      const chance = roll()
      const failing = kind === 'ci' ? 0.25 : 0.08
      const status = day === 0 && index === 0 ? 'running' : chance < failing ? 'failed' : chance < failing + 0.05 ? 'cancelled' : 'finished'
      const provider = roll() < 0.16 ? 'cursor' : 't3'
      runs.push({
        id: `run-${day}-${index}`,
        key: `${ORG}/${repoName}#${number}`,
        repo: `${ORG}/${repoName}`,
        repoName,
        number,
        url: `https://github.com/${ORG}/${repoName}/pull/${number}`,
        kind,
        provider,
        environmentId: provider === 't3' && repoName === 'api' ? 'env-studio' : null,
        status,
        at: ago(hoursAgo),
        changedAt: ago(Math.max(0, hoursAgo - (3 + roll() * 25) / 60)),
      })
    }
  }
  return runs
}

function step(pr: PullRequest, position: number, role: MergeStep['role'], status: MergeStep['status'], detail: string | null): MergeStep {
  return {
    id: `step-${pr.number}`,
    position,
    prKey: pr.key,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    headRef: pr.headRef,
    headOid: `${pr.number}`.padEnd(40, 'a'),
    baseRef: pr.baseRef,
    baseOid: null,
    role,
    status,
    detail,
  }
}

function entry(id: string, position: number, kind: MergeEntry['kind'], status: MergeEntry['status'], hoursAgo: number, steps: MergeStep[]): MergeEntry {
  const first = steps[0]!
  const done = status === 'done'
  return {
    id,
    position,
    kind,
    method: 'one-at-a-time',
    repo: first.prKey.split('#')[0]!,
    trunk: 'main',
    title: first.title,
    status,
    error: null,
    createdAt: ago(hoursAgo),
    updatedAt: ago(hoursAgo / 2),
    startedAt: status === 'queued' ? null : ago(hoursAgo * 0.9),
    finishedAt: done ? ago(hoursAgo / 2) : null,
    steps,
    logs: status === 'queued' ? [] : [{ id: position + 1, at: ago(hoursAgo * 0.9), level: 'info', message: `Started on #${first.number}` }],
  }
}

/** One merge under way and one waiting behind it, with two that finished. */
/** Pull requests that merged through the queue and are on neither list, so they open on the review page from GitHub. */
export function mergedPulls(snap: Snapshot): PullRequest[] {
  const limits = snap.pullRequests.find((pr) => pr.key === `${ORG}/api#1284`)!
  const past = (number: number, title: string, repo: string): PullRequest => ({
    ...limits,
    id: `PR_demo_${number}`,
    key: `${ORG}/${repo}#${number}`,
    repo: `${ORG}/${repo}`,
    repoName: repo,
    number,
    title,
    url: `https://github.com/${ORG}/${repo}/pull/${number}`,
    headRef: `ada/${number}`,
  })
  return [past(801, 'Move the cart total into one component', 'web'), past(1281, 'Return 429 with a Retry-After header', 'api')]
}

export function queue(snap: Snapshot): QueueSnapshot {
  const find = (key: string) => snap.pullRequests.find((pr) => pr.key === key)!
  const limits = find(`${ORG}/api#1284`)
  const images = find(`${ORG}/infra#77`)
  const [cart, retry] = mergedPulls(snap)
  return {
    entries: [
      entry('merge-2', 0, 'pr', 'active', 0.2, [step(limits, 0, 'merge', 'rebasing', 'Bringing the branch up to date with main')]),
      entry('merge-3', 1, 'pr', 'queued', 0.1, [step(images, 0, 'merge', 'queued', null)]),
    ],
    history: [
      entry('merge-1', 0, 'pr', 'done', 7, [step(cart!, 0, 'merge', 'merged', null)]),
      entry('merge-0', 0, 'pr', 'done', 21, [step(retry!, 0, 'merge', 'merged', null)]),
    ],
  }
}

const CODERABBIT_ICONS = 'https://storage.googleapis.com/coderabbit_public_assets/review-comment-icons-v1'

/** A finding laid out the way Codex writes them, with a markdown badge for its priority. */
const CODEX_FINDING = `**<sub><sub>![P1 Badge](https://img.shields.io/badge/P1-orange?style=flat)</sub></sub>  Keep the default card when removing another**

Removing a card clears \`defaultCardId\` even when the removed card was not the default, so the next checkout has no card picked.

Useful? React with 👍 / 👎.`

/** A finding laid out the way CodeRabbit writes them, HTML and all. */
const CODERABBIT_FINDING = `<!-- coderabbit-ai-generated:v1 -->

**<picture><img src="${CODERABBIT_ICONS}/major-16.svg" width="16" height="16" align="absmiddle" alt=""></picture> Major** · **Functional Correctness** · **Quick win**

**A card removed during checkout can still be charged.**

\`removeCard\` deletes the card from the vault but leaves it selected on the payment step. If the shopper pays straight after, the payment uses a card that no longer exists &amp; fails with a vault error.

Clear the selection when the selected card is removed, and _keep the confirmation_ before the delete.

<details>
<summary><picture><source media="(prefers-color-scheme: dark)" srcset="${CODERABBIT_ICONS}/bot-dark.svg"><img src="${CODERABBIT_ICONS}/bot.svg" width="16" height="16" align="absmiddle" alt=""></picture> Prompt to fix issue</summary>
<dl>
<dd>

\`\`\`
In @src/checkout/removeCard.ts at line 17, clear the selected card when it is the one removed.
\`\`\`

</dd>
</dl>
</details>

<!-- This is an auto-generated comment by CodeRabbit -->`

/** The review of the saved cards pull request: two threads that want an answer, one settled, and a closing note. */
export function feedback(pr: PullRequest): FeedbackPayload {
  const person = (login: string) => ({ __typename: 'User', login, avatarUrl: null })
  const link = (id: string) => `${pr.url}#discussion_${id}`
  const awaiting = pr.key === THREADS_KEY
  return {
    detail: {
      pullId: pr.id,
      title: pr.title,
      url: pr.url,
      number: pr.number,
      threadsTruncated: false,
      threads: !awaiting
        ? []
        : [
            {
              id: 'thread-1',
              isResolved: false,
              isOutdated: false,
              resolvedBy: null,
              path: 'src/checkout/saved-cards.ts',
              line: 42,
              startLine: 40,
              diffSide: 'RIGHT',
              url: link('r1'),
              diffHunk: [
                '@@ -38,6 +38,9 @@ export async function saveCard(customer: Customer, card: CardInput) {',
                '   const token = await vault.tokenize(card)',
                '+  if (customer.cards.length >= 5) {',
                "+    throw new Error('Too many cards')",
                '+  }',
              ].join('\n'),
              commentsTruncated: false,
              comments: [
                {
                  id: 'comment-1',
                  author: person('grace'),
                  createdAt: ago(20),
                  body: 'This charges the vault for a token before we know the card can be saved. Can the limit check come first?',
                  url: link('r1'),
                  diffHunk: null,
                },
              ],
            },
            {
              id: 'thread-2',
              isResolved: false,
              isOutdated: false,
              resolvedBy: null,
              path: 'src/checkout/SavedCards.tsx',
              line: 88,
              startLine: null,
              diffSide: 'RIGHT',
              url: link('r2'),
              diffHunk: [
                '@@ -85,3 +85,4 @@ function CardRow({ card }: { card: SavedCard }) {',
                '   return (',
                '+    <li onClick={() => select(card.id)}>',
              ].join('\n'),
              commentsTruncated: false,
              comments: [
                {
                  id: 'comment-2',
                  author: person('grace'),
                  createdAt: ago(20),
                  body: 'A list item with a click handler cannot be reached from the keyboard. A `button` inside the row would do it.',
                  url: link('r2'),
                  diffHunk: null,
                },
                {
                  id: 'comment-3',
                  author: person(VIEWER),
                  createdAt: ago(12),
                  body: 'Agreed. Should the whole row stay clickable too?',
                  url: link('r2'),
                  diffHunk: null,
                },
                {
                  id: 'comment-4',
                  author: person('grace'),
                  createdAt: ago(7),
                  body: 'Yes, as long as the button is the thing with focus.',
                  url: link('r2'),
                  diffHunk: null,
                },
              ],
            },
            {
              id: 'thread-bot',
              isResolved: false,
              isOutdated: false,
              resolvedBy: null,
              path: 'src/checkout/removeCard.ts',
              line: 17,
              startLine: null,
              diffSide: 'RIGHT',
              url: link('r4'),
              diffHunk: null,
              commentsTruncated: false,
              comments: [
                {
                  id: 'comment-bot',
                  author: { __typename: 'Bot', login: 'coderabbitai', avatarUrl: null },
                  createdAt: ago(25),
                  body: CODERABBIT_FINDING,
                  url: link('r4'),
                  diffHunk: null,
                },
              ],
            },
            {
              id: 'thread-codex',
              isResolved: false,
              isOutdated: false,
              resolvedBy: null,
              path: 'src/checkout/removeCard.ts',
              line: 24,
              startLine: null,
              diffSide: 'RIGHT',
              url: link('r5'),
              diffHunk: null,
              commentsTruncated: false,
              comments: [
                {
                  id: 'comment-codex',
                  author: { __typename: 'Bot', login: 'chatgpt-codex-connector', avatarUrl: null },
                  createdAt: ago(24),
                  body: CODEX_FINDING,
                  url: link('r5'),
                  diffHunk: null,
                },
              ],
            },
            {
              id: 'thread-3',
              isResolved: true,
              isOutdated: false,
              resolvedBy: VIEWER,
              path: 'src/checkout/saved-cards.test.ts',
              line: 5,
              startLine: null,
              url: link('r3'),
              diffHunk: null,
              commentsTruncated: false,
              comments: [
                { id: 'comment-5', author: person('grace'), createdAt: ago(21), body: 'Worth a test for an expired card.', url: link('r3'), diffHunk: null },
                { id: 'comment-6', author: person(VIEWER), createdAt: ago(13), body: 'Added.', url: link('r3'), diffHunk: null },
              ],
            },
          ],
      notes: !awaiting
        ? []
        : [
            {
              id: 'note-bot',
              author: { __typename: 'Bot', login: 'coderabbitai', avatarUrl: null },
              createdAt: ago(30),
              body: [
                '## Walkthrough',
                '',
                'Saved cards are listed on the payment step, and a shopper can pick one or remove it. Removing a card asks first.',
                '',
                '## Changes',
                '',
                '| File | Summary |',
                '| --- | --- |',
                '| `src/checkout/SavedCards.tsx` | Lists saved cards and selects one. |',
                '| `src/checkout/removeCard.ts` | Removes a card after a confirmation. |',
                '| `src/checkout/saved-cards.test.ts` | Covers picking, removing and expired cards. |',
                '',
                '## Estimated review effort',
                '',
                '2 (Simple) · about 10 minutes',
                '',
                '## Poem',
                '',
                'A card once saved is never lost,',
                'one tap to pay, whatever the cost.',
              ].join('\n'),
              url: `${pr.url}#issuecomment-1`,
              kind: 'comment',
            },
            {
              id: 'note-1',
              author: person('grace'),
              createdAt: ago(20),
              body: 'Nearly there. Two things inline, and the end to end test for removing a card is failing on this branch.',
              url: `${pr.url}#pullrequestreview-1`,
              kind: 'review',
            },
          ],
    },
    counts: {
      threadCount: pr.threadCount,
      unresolvedCount: pr.unresolvedCount,
      awaitingYouCount: pr.awaitingYouCount,
      unreadCount: pr.unreadCount,
      resolvedUnreadCount: pr.resolvedUnreadCount,
      awaitingThreadUrl: pr.awaitingThreadUrl ?? null,
      unresolvedThreadUrl: pr.unresolvedThreadUrl ?? null,
      unreadThreadUrl: pr.unreadThreadUrl ?? null,
      resolvedUnreadThreadUrl: pr.resolvedUnreadThreadUrl ?? null,
      commentAwaitingCount: pr.commentAwaitingCount,
      reviewCommentAwaitingCount: pr.reviewCommentAwaitingCount,
      threadsTruncated: false,
    },
    local: {},
  }
}

/** A made-up head commit, the same each time for a pull request. */
function headShaOf(id: string): string {
  return id
    .replace(/[^0-9a-f]/g, '')
    .padEnd(40, '0')
    .slice(0, 40)
}

/** The tour an agent wrote of the saved-cards pull request, whose diff is below. Only that one has a tour. */
export function tour(pr: PullRequest): CodeTour | null {
  if (pr.key !== THREADS_KEY) return null
  return {
    headSha: headShaOf(pr.id),
    summary:
      'Lets a customer save up to five cards and keeps only the last four digits of each. The limit lives in `saveCard`; the list shows expired cards rather than hiding them. Worth a look: a saved card row can be clicked but not reached by keyboard.',
    files: [
      { path: 'src/checkout/saved-cards.ts', what: 'Where a card is saved: the five-card limit and what is stored.', skim: false },
      { path: 'src/checkout/saved-cards.test.ts', what: 'Pins the limit.', skim: false },
      { path: 'src/checkout/SavedCards.tsx', what: 'The list a customer picks a saved card from.', skim: false },
      { path: 'public/cards/amex.svg', what: 'A new card brand icon.', skim: true },
    ],
    steps: [
      {
        path: 'src/checkout/saved-cards.ts',
        side: 'RIGHT',
        startLine: 40,
        line: 42,
        title: 'A customer keeps at most five cards',
        body: 'The limit is checked after the duplicate check, so saving a card the customer already has still works at five.',
      },
      {
        path: 'src/checkout/saved-cards.ts',
        side: 'RIGHT',
        startLine: null,
        line: 44,
        title: 'Only the last four digits are kept',
        body: '`card.last4` comes from the vault, so the full number never reaches this module.',
      },
      {
        path: 'src/checkout/saved-cards.test.ts',
        side: 'RIGHT',
        startLine: 3,
        line: 6,
        title: 'The test pins the limit',
        body: 'Only the sixth card is covered. Saving a card again at the limit is not.',
      },
      {
        path: 'src/checkout/SavedCards.tsx',
        side: 'RIGHT',
        startLine: null,
        line: 88,
        title: 'A row picks the card',
        body: 'The click is on an `li` with no key handler, so a keyboard cannot pick a card.',
      },
    ],
  }
}

/** The files a pull request changed. The one with threads gets a diff its threads sit on; the rest get a small one of their own. */
export function diff(pr: PullRequest): PullDiff {
  const headSha = headShaOf(pr.id)
  if (pr.key !== THREADS_KEY) {
    const slug = pr.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
    return {
      headSha,
      description: `${pr.title}.\n\nWaits for the config check before starting, so a bad config stops here instead of halfway through.`,
      filesTruncated: false,
      files: [
        {
          path: `src/${pr.repoName}/${slug}.ts`,
          previousPath: null,
          status: 'modified',
          additions: 2,
          deletions: 1,
          patch: [
            '@@ -10,4 +10,5 @@ export function setup() {',
            '   const config = load()',
            '-  return start(config)',
            '+  const ready = await check(config)',
            '+  return ready ? start(config) : null',
            ' }',
          ].join('\n'),
        },
      ],
    }
  }
  return {
    headSha,
    description: [
      '<!-- What does this change, and why? Link the issue. -->',
      '## What',
      '',
      'Customers can save a card at checkout and pick it next time instead of typing it again. The [card vault guide](https://example.com/docs/vault) covers what is stored.',
      '',
      '- `saveCard` stores the vault token and the last four digits, never the number',
      '- A customer can keep up to **5** cards',
      '- Expired cards stay listed with an *Expired* pill so they can be removed',
      '',
      '## Testing',
      '',
      '1. Check out with a new card and tick **Save this card**',
      '2. Start a second checkout: the card is offered at the top',
      '',
      'https://github.com/user-attachments/assets/3f6c2a1e-8b4d-4c7a-9e2f-5d1b0a7c6e94',
      '',
      'Closes ENG-418.',
    ].join('\n'),
    filesTruncated: false,
    files: [
      {
        path: 'src/checkout/saved-cards.ts',
        previousPath: null,
        status: 'modified',
        additions: 4,
        deletions: 1,
        patch: [
          '@@ -37,6 +37,9 @@ export async function saveCard(customer: Customer, card: CardInput) {',
          '   const existing = customer.cards.find((saved) => saved.fingerprint === card.fingerprint)',
          '   if (existing) return existing',
          '   const token = await vault.tokenize(card)',
          '+  if (customer.cards.length >= 5) {',
          "+    throw new Error('Too many cards')",
          '+  }',
          '   const saved = await db.cards.insert({ customerId: customer.id, token })',
          '-  return { ...saved, last4: card.number.slice(-4) }',
          '+  return { ...saved, last4: card.last4 }',
          ' }',
        ].join('\n'),
      },
      {
        path: 'src/checkout/SavedCards.tsx',
        previousPath: null,
        status: 'modified',
        additions: 2,
        deletions: 1,
        patch: [
          '@@ -85,7 +85,8 @@ function CardRow({ card }: { card: SavedCard }) {',
          '   const select = useSelectCard()',
          '   const expired = isExpired(card)',
          '   return (',
          '-    <li className="card-row">',
          '+    <li className="card-row" onClick={() => select(card.id)}>',
          '       <CardBrand brand={card.brand} />',
          '       <span>•••• {card.last4}</span>',
          '+      {expired ? <span className="pill">Expired</span> : null}',
          '     </li>',
        ].join('\n'),
      },
      {
        path: 'src/checkout/saved-cards.test.ts',
        previousPath: null,
        status: 'added',
        additions: 6,
        deletions: 0,
        patch: [
          '@@ -0,0 +1,6 @@',
          "+import { saveCard } from './saved-cards'",
          '+',
          "+it('refuses a sixth card', async () => {",
          '+  const customer = await customerWith(5)',
          "+  await expect(saveCard(customer, card())).rejects.toThrow('Too many cards')",
          '+})',
        ].join('\n'),
      },
      { path: 'public/cards/amex.svg', previousPath: null, status: 'added', additions: 0, deletions: 0, patch: null },
    ],
  }
}

const FILLER = [
  '',
  '/** How a saved card reads in a list: its brand and the last four digits. */',
  'export function cardLabel(card: SavedCard): string {',
  "  return [card.brand, card.last4].join(' •••• ')",
  '}',
  '',
  'export function isExpired(card: SavedCard, now = new Date()): boolean {',
  '  const end = new Date(card.expiryYear, card.expiryMonth, 1)',
  '  return end <= now',
  '}',
]

/** A file at the head commit: the lines its diff shows where they belong, and made-up code between them. */
export function fileText(pr: PullRequest, path: string): string | null {
  const file = diff(pr).files.find((item) => item.path === path)
  if (!file?.patch || file.status === 'removed') return null
  const known = new Map<number, string>()
  for (const line of parsePatch(file.patch)) if (line.kind !== 'hunk' && line.kind !== 'del' && line.newLine !== null) known.set(line.newLine, line.text)
  const last = Math.max(...known.keys()) + 14
  return Array.from({ length: last }, (_, at) => known.get(at + 1) ?? FILLER[at % FILLER.length]!).join('\n')
}

/** Three repositories on release trains: one deploying, one waiting for approval, and one held. */
export function trains(): TrainsSnapshot {
  const run = (repo: string, id: number, tag: string, stage: TrainStage, hoursAgo: number, took = 0.1): TrainRun => ({
    id,
    tag,
    sha: `${id.toString(16)}0000000000000000000000000000000000`.slice(0, 40),
    url: `https://github.com/${ORG}/${repo}/actions/runs/${id}`,
    stage,
    startedAt: ago(hoursAgo),
    updatedAt: ago(hoursAgo - took),
  })
  const pull = (number: number, title: string, author: string): TrainPull => ({ number, title, sha: `${number}`.padEnd(40, '0'), author })
  const staged = (pulled: TrainPull, repo: string, state: 'running' | 'failed', job: string, hoursAgo: number): StagedPull => ({
    ...pulled,
    check: {
      state,
      reason: state === 'running' ? `${job} is running` : `${job} failure`,
      job,
      url: `https://github.com/${ORG}/${repo}/actions/runs/${pulled.number}`,
      since: ago(hoursAgo),
    },
  })
  const ship = (
    repo: string,
    number: number,
    title: string,
    hoursAgo: number,
    status: ShipRow['status'],
    train: string | null = null,
    detail: string | null = null,
    job: string | null = null,
  ): ShipRow => ({
    key: `${ORG}/${repo}#${number}`,
    repo: `${ORG}/${repo}`,
    number,
    title,
    url: `https://github.com/${ORG}/${repo}/pull/${number}`,
    mergedAt: ago(hoursAgo),
    status,
    train,
    detail,
    detailUrl: status === 'failed' || status === 'verifying' ? `https://github.com/${ORG}/${repo}/actions/runs/${number}` : null,
    job,
    since: status === 'verifying' ? ago(0.1) : null,
  })
  // The day's trains follow the clock, so a picture taken at any hour shows trains in their slots and one to come.
  const HOUR = 60 * 60 * 1000
  const QUARTER = HOUR / 4
  const cut = Math.floor((Date.now() - 8 * 60 * 1000) / QUARTER) * QUARTER
  const hoursAgo = (time: number) => (Date.now() - time) / HOUR
  const iso = (time: number) => new Date(time).toISOString()
  const slots = (offset: number) => [-4, -2, 0, 2].map((hours) => cut + offset + hours * HOUR)
  const apiSlots = slots(0)
  const webSlots = slots(-45 * 60 * 1000)
  const workflowUrl = (repo: string, workflow: string) => `https://github.com/${ORG}/${repo}/actions/workflows/${workflow}`
  const day = (times: number[], runs: TrainRun[]): TrainsSnapshot['lines'][number]['day'] => ({
    slots: times.map(iso),
    runs: runs.map((item) => ({ tag: item.tag, stage: item.stage, at: item.startedAt })),
  })
  const apiShipped = run('api', 9104, 'release-2026.12.15.2', 'shipped', hoursAgo(apiSlots[1]! + 65 * 60 * 1000))
  const apiFirst = run('api', 9103, 'release-2026.12.15.1', 'shipped', hoursAgo(apiSlots[0]! + 5 * 60 * 1000))
  const apiAge = hoursAgo(apiSlots[2]! + 2 * 60 * 1000)
  const apiDeploying = run('api', 9105, 'release-2026.12.15.3', 'deploying', apiAge)
  const webCancelled = run('web', 7210, 'v2.39.0', 'cancelled', hoursAgo(webSlots[0]! + 70 * 60 * 1000))
  const webShipped = run('web', 7211, 'v2.40.0', 'shipped', hoursAgo(webSlots[1]! + 5 * 60 * 1000))
  const webWaiting = run('web', 7212, 'v2.41.0', 'waiting', hoursAgo(webSlots[2]! + 3 * 60 * 1000))
  return {
    source: `${ORG}/deploys/trains.json`,
    readAt: ago(0.005),
    error: null,
    shipping: [
      ship('web', 809, 'Show the delivery date at checkout', 0.5, 'verifying', null, 'test / e2e is running', 'test / e2e'),
      ship('api', 1293, 'Reject an empty basket at checkout', 1, 'failed', null, 'test / integration failure', 'test / integration'),
      ship('api', 1292, 'Keep the basket when someone signs in on another device', 1.5, 'failed', null, 'test / integration failure', 'test / integration'),
      ship('api', 1290, 'Log the request id on every error', 2, 'deploying', apiDeploying.tag),
      ship('web', 801, 'Move the cart total into one component', 7, 'waiting', webWaiting.tag),
      ship('infra', 417, 'Send worker logs to the shared bucket', 4, 'ready'),
      ship('infra', 414, 'Alert when a queue is older than ten minutes', 6, 'ready'),
      ship('api', 1281, 'Return 429 with a Retry-After header', 21, 'live'),
    ],
    lines: [
      {
        repo: `${ORG}/api`,
        name: 'api',
        live: { sha: apiShipped.sha, tag: apiShipped.tag, at: apiShipped.updatedAt },
        current: {
          ...apiDeploying,
          pulls: [pull(1290, 'Log the request id on every error', VIEWER), pull(1288, 'Page the orders list by cursor', 'grace')],
          steps: [
            { title: 'Migrate the database', state: 'done', url: null, startedAt: ago(apiAge - 0.01), finishedAt: ago(apiAge / 2) },
            { title: 'Deploy the API', state: 'running', url: null, startedAt: ago(apiAge / 2), finishedAt: null },
            { title: 'Deploy the worker', state: 'waiting', url: null, startedAt: null, finishedAt: null },
          ],
          canApprove: false,
        },
        next: {
          ready: [pull(1291, 'Cache the exchange rates for an hour', 'margaret')],
          staging: [
            staged(pull(1293, 'Reject an empty basket at checkout', VIEWER), 'api', 'failed', 'test / integration', 1),
            staged(pull(1292, 'Keep the basket when someone signs in on another device', VIEWER), 'api', 'failed', 'test / integration', 1.5),
          ],
        },
        recent: [apiShipped, apiFirst, run('api', 9102, 'release-2026.12.14.4', 'stopped', 23)],
        hold: null,
        nextCut: iso(apiSlots[3]!),
        unshipped: 5,
        holdUrl: workflowUrl('api', 'release-hold.yml'),
        holdChange: null,
        cutUrl: workflowUrl('api', 'release-train-cut.yml'),
        cut: null,
        rerunId: 1293,
        day: day(apiSlots, [apiFirst, apiShipped, apiDeploying]),
        error: null,
      },
      {
        repo: `${ORG}/web`,
        name: 'web',
        live: { sha: webShipped.sha, tag: webShipped.tag, at: webShipped.updatedAt },
        current: {
          ...webWaiting,
          pulls: [
            pull(801, 'Move the cart total into one component', VIEWER),
            pull(806, 'Lazy-load product images', 'alan'),
            pull(805, 'Trim the footer links', 'grace'),
          ],
          steps: [],
          canApprove: true,
        },
        next: {
          ready: [pull(808, 'Load fonts before the first paint', 'alan'), pull(807, 'Keep the search box open on small screens', 'grace')],
          staging: [staged(pull(809, 'Show the delivery date at checkout', VIEWER), 'web', 'running', 'test / e2e', 0.1)],
        },
        recent: [webShipped, webCancelled],
        hold: null,
        nextCut: iso(webSlots[3]!),
        unshipped: 6,
        holdUrl: workflowUrl('web', 'release-hold.yml'),
        holdChange: null,
        cutUrl: workflowUrl('web', 'release-train-cut.yml'),
        cut: null,
        rerunId: null,
        day: day(webSlots, [webCancelled, webShipped, webWaiting]),
        error: null,
      },
      {
        repo: `${ORG}/infra`,
        name: 'infra',
        live: { sha: run('infra', 3301, '', 'shipped', 26).sha, tag: 'release-2026.12.14.2', at: ago(26) },
        current: null,
        next: {
          ready: [
            pull(418, 'Raise the connection limit on the read replica', 'alan'),
            pull(417, 'Send worker logs to the shared bucket', VIEWER),
            pull(415, 'Rotate the CDN signing key every month', 'grace'),
            pull(414, 'Alert when a queue is older than ten minutes', VIEWER),
            pull(411, 'Remove the unused staging subnet', 'margaret'),
          ],
          staging: [
            staged(pull(421, 'Scale the API on request count', 'grace'), 'infra', 'running', 'plan', 0.1),
            staged(pull(420, 'Move health checks to the new path', 'linus'), 'infra', 'running', 'plan', 0.25),
          ],
        },
        recent: [run('infra', 3301, 'release-2026.12.14.2', 'shipped', 26)],
        hold: { by: 'grace', reason: 'The staging load balancer is dropping requests', at: ago(1.5) },
        nextCut: iso(apiSlots[3]!),
        unshipped: 7,
        holdUrl: workflowUrl('infra', 'release-hold.yml'),
        holdChange: null,
        cutUrl: workflowUrl('infra', 'release-train-cut.yml'),
        cut: null,
        rerunId: null,
        day: day(apiSlots, []),
        error: null,
      },
    ],
  }
}

/** The machines Settings lists: Ada's devbox, running, a spare one that is stopped, a teammate's box that only reports its resources, and the laptop. */
export function machines(): MachineListing[] {
  const now = started
  const devbox = (name: string, patch: Partial<MachineManifest>): MachineManifest => ({
    format: MANIFEST_FORMAT,
    name,
    kind: 'devbox',
    station: `https://${name}.tail${ORG}.ts.net:7311`,
    power: null,
    cost: null,
    autoStop: null,
    limits: null,
    harnesses: [],
    ...patch,
  })
  const listed = (manifest: MachineManifest, patch: Partial<MachineListing>): MachineListing => ({
    id: manifest.name,
    name: manifest.name,
    kind: manifest.kind,
    host: false,
    manifest,
    stationUrl: manifest.station,
    shown: true,
    alert: true,
    power: null,
    powerCheckedAt: null,
    startedAt: null,
    manifestReadAt: now - 2 * 60_000,
    ...patch,
  })
  const wake = { wakeUrl: 'https://wake.example.com/?token=demo' }
  return [
    listed(
      devbox('devbox-ada', {
        power: wake,
        cost: { perHour: 0.47, currency: 'USD', instance: 'm7i.2xlarge' },
        autoStop: { idleMinutes: 60 },
        limits: { agentsSlowedAt: 0.8, agentsKilledAt: 0.85 },
        harnesses: ['t3', 'orca', 'claude', 'codex'],
      }),
      { power: 'running', powerCheckedAt: now, startedAt: now - 3 * HOUR },
    ),
    listed(devbox('devbox-spare', { power: wake, cost: { perHour: 0.24, currency: 'USD', instance: 'm7i.xlarge' }, autoStop: { idleMinutes: 30 } }), {
      power: 'stopped',
      powerCheckedAt: now,
      manifestReadAt: now - 26 * HOUR,
    }),
    listed(devbox('devbox-milton', { harnesses: ['t3', 'claude'] }), { alert: false, manifestReadAt: now - 4 * HOUR }),
    {
      id: HOST_MACHINE_ID,
      name: 'This Mac',
      kind: 'laptop',
      host: true,
      manifest: null,
      stationUrl: null,
      shown: true,
      alert: true,
      power: null,
      powerCheckedAt: null,
      startedAt: null,
      manifestReadAt: null,
    },
  ]
}
