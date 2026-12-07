import type { BotReview, BotSettings, BotSignal, PullRequest, RepoBots } from './types.ts'

/**
 * The review bots the dashboard knows how to read. `scope` says what decides whether one should have run:
 * the repository, as for an app installed on it, or the author, as for Codex, which each person turns on.
 */
export const REVIEW_BOTS = [
  { id: 'coderabbit', name: 'CodeRabbit', logins: ['coderabbitai'], scope: 'repo' },
  { id: 'graphite', name: 'Graphite AI', logins: ['graphite-app'], scope: 'repo' },
  { id: 'codex', name: 'Codex', logins: ['chatgpt-codex-connector'], scope: 'author' },
  { id: 'bugbot', name: 'Cursor Bugbot', logins: ['cursor'], scope: 'author' },
] as const satisfies readonly { id: string; name: string; logins: readonly string[]; scope: 'repo' | 'author' }[]

export type ReviewBotId = (typeof REVIEW_BOTS)[number]['id']

export type ReviewBot = (typeof REVIEW_BOTS)[number]

export function reviewBot(id: string): ReviewBot | undefined {
  return REVIEW_BOTS.find((bot) => bot.id === id)
}

/** How the dashboard reads each review bot, for the settings and for a report that it reads one wrong. */
export const BOT_READS: Record<ReviewBotId, string> = {
  coderabbit: 'Read from its CodeRabbit check: finished, rate limited, cancelled or skipped.',
  graphite: 'Read from its Graphite / AI Reviews check. A pull request without that check counts as missing.',
  codex: "Read from its reviews and summary comment. Expected only where the author's other pull requests had it.",
  bugbot: 'Read from its Cursor Bugbot check and its reviews.',
}

/** Bots that post on pull requests without reviewing them, so they cannot be picked as reviewers. */
export const OTHER_BOTS: readonly { name: string; logins: readonly string[]; does: string }[] = [
  { name: 'Cursor automations', logins: ['cursor'], does: "Runs Cursor's automations, such as approving low-risk pull requests" },
  { name: 'Linear', logins: ['linear', 'linear-code', 'linear-app'], does: 'Links Linear issues' },
  { name: 'Vercel', logins: ['vercel'], does: 'Posts preview deployments' },
  { name: 'Netlify', logins: ['netlify'], does: 'Posts preview deployments' },
  { name: 'GitHub Actions', logins: ['github-actions'], does: 'Posts from workflows' },
  { name: 'Blacksmith', logins: ['blacksmith-sh'], does: 'Runs CI' },
  { name: 'Renovate', logins: ['renovate'], does: 'Updates dependencies' },
  { name: 'Dependabot', logins: ['dependabot'], does: 'Updates dependencies' },
  { name: 'Aikido', logins: ['aikido-pr-checks'], does: 'Scans for security issues' },
  { name: 'Codecov', logins: ['codecov', 'codecov-commenter'], does: 'Reports test coverage' },
  { name: 'Sentry', logins: ['sentry', 'sentry-io'], does: 'Links errors' },
  { name: 'Changesets', logins: ['changeset-bot'], does: 'Checks for a changeset' },
]

/** What the dashboard knows about a bot account. */
export function botKind(login: string): { kind: 'reviewer'; bot: ReviewBot } | { kind: 'other'; name: string; does: string } | { kind: 'unknown' } {
  const other = OTHER_BOTS.find((item) => item.logins.includes(login))
  if (other) return { kind: 'other', name: other.name, does: other.does }
  const reviewer = REVIEW_BOTS.find((bot) => (bot.logins as readonly string[]).includes(login))
  return reviewer ? { kind: 'reviewer', bot: reviewer } : { kind: 'unknown' }
}

/** How long after a push or leaving draft a bot that has not reported yet counts as waiting, not missing. */
export const BOT_GRACE_MS = 30 * 60 * 1000

export type RawBotCheck = {
  name?: string | null
  status?: string | null
  conclusion?: string | null
  title?: string | null
  startedAt?: string | null
  completedAt?: string | null
}

export type RawBotReview = {
  state: string
  submittedAt: string | null
  body?: string | null
  author: { __typename: string; login: string } | null
  commit?: { oid: string } | null
}

export type RawBotComment = {
  author: { __typename: string; login: string } | null
  body?: string
  createdAt?: string
}

const CHECK_BOTS: Record<string, ReviewBotId> = {
  CodeRabbit: 'coderabbit',
  'Graphite / AI Reviews': 'graphite',
  'Cursor Bugbot': 'bugbot',
}

const RUNNING = new Set(['QUEUED', 'IN_PROGRESS', 'PENDING', 'WAITING', 'REQUESTED'])
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR'])

function stamp(check: RawBotCheck): number {
  const at = Date.parse(check.completedAt ?? check.startedAt ?? '')
  return Number.isFinite(at) ? at : 0
}

/** CodeRabbit puts what happened in its check's title. A skipped or neutral check can still be a rate limit. */
function codeRabbitCheck(check: RawBotCheck): Pick<BotSignal, 'state' | 'detail'> {
  const title = (check.title ?? '').trim()
  if (RUNNING.has((check.status ?? '').toUpperCase()) || /in progress/i.test(title)) return { state: 'running', detail: null }
  if (/rate limit|review limit|usage limit|credits/i.test(title)) return { state: 'limited', detail: 'Rate limited' }
  if (/cancel/i.test(title)) return { state: 'failed', detail: 'Review cancelled' }
  if (title === 'Finished' || check.conclusion === 'SUCCESS') return { state: 'ran', detail: null }
  if (FAILED.has((check.conclusion ?? '').toUpperCase())) return { state: 'failed', detail: title || 'Failed' }
  return { state: 'skipped', detail: title.replace(/^Review skipped:\s*/i, '') || 'Skipped' }
}

function plainCheck(check: RawBotCheck): Pick<BotSignal, 'state' | 'detail'> {
  const conclusion = (check.conclusion ?? '').toUpperCase()
  if (RUNNING.has((check.status ?? '').toUpperCase()) || (!conclusion && check.status !== 'COMPLETED')) return { state: 'running', detail: null }
  if (conclusion === 'SUCCESS' || conclusion === 'NEUTRAL') return { state: 'ran', detail: null }
  if (FAILED.has(conclusion)) return { state: 'failed', detail: conclusion === 'CANCELLED' ? 'Cancelled' : 'Failed' }
  return { state: 'skipped', detail: 'Skipped' }
}

/** The latest run of each review bot's check on the head commit. */
function checkSignals(checks: RawBotCheck[], headOid: string | null): BotSignal[] {
  const latest = new Map<ReviewBotId, RawBotCheck>()
  for (const check of checks) {
    const bot = check.name ? CHECK_BOTS[check.name] : undefined
    if (!bot) continue
    const prior = latest.get(bot)
    if (!prior || stamp(check) >= stamp(prior)) latest.set(bot, check)
  }
  return [...latest].map(([bot, check]) => ({
    bot,
    ...(bot === 'coderabbit' ? codeRabbitCheck(check) : plainCheck(check)),
    oid: headOid,
    at: check.completedAt ?? check.startedAt ?? null,
    from: 'check' as const,
  }))
}

/** Which review bot left a review. The `cursor` account also posts for Cursor's automations, which are not Bugbot. */
function botOfReview(review: RawBotReview): ReviewBotId | null {
  const login = review.author?.login
  if (!login || review.author?.__typename !== 'Bot') return null
  if (login === 'cursor') return /bugbot/i.test(review.body ?? '') ? 'bugbot' : null
  return REVIEW_BOTS.find((bot) => (bot.logins as readonly string[]).includes(login))?.id ?? null
}

function reviewSignals(reviews: RawBotReview[]): BotSignal[] {
  return reviews.flatMap((review) => {
    const bot = botOfReview(review)
    if (!bot || review.state === 'PENDING') return []
    return [{ bot, state: 'ran' as const, oid: review.commit?.oid ?? null, at: review.submittedAt, detail: null, from: 'review' as const }]
  })
}

const CODEX_STATE = /codex-review-state:v1\s*(\{.*?\})\s*-->/s

/** Codex keeps one summary comment up to date, with its state for the commit it last reviewed. */
function codexSignal(comments: RawBotComment[]): BotSignal | null {
  for (const comment of comments) {
    if (comment.author?.login !== 'chatgpt-codex-connector') continue
    const match = CODEX_STATE.exec(comment.body ?? '')
    if (!match) continue
    let review: { commit_sha?: string | null; status?: string | null } | undefined
    try {
      review = (JSON.parse(match[1]!) as { code_review?: typeof review }).code_review
    } catch {
      continue
    }
    const status = (review?.status ?? '').toLowerCase()
    if (!status) continue
    const base = { bot: 'codex' as const, oid: review?.commit_sha ?? null, at: comment.createdAt ?? null, from: 'comment' as const }
    if (status === 'completed') return { ...base, state: 'ran', detail: null }
    if (/progress|queued|pending|running|started/.test(status)) return { ...base, state: 'running', detail: null }
    if (/limit|quota|credit/.test(status)) return { ...base, state: 'limited', detail: 'Usage limit reached' }
    if (/fail|error/.test(status)) return { ...base, state: 'failed', detail: 'Failed' }
    return { ...base, state: 'skipped', detail: status }
  }
  return null
}

/** One signal per bot, commit and state, newest first. */
function compact(signals: BotSignal[]): BotSignal[] {
  const seen = new Set<string>()
  return signals
    .slice()
    .sort((a, b) => Date.parse(b.at ?? '') - Date.parse(a.at ?? '') || 0)
    .filter((signal) => {
      const key = `${signal.bot} ${signal.oid ?? ''} ${signal.state} ${signal.from}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

/** What each known review bot reported on the pull request, from its checks, reviews and comments. */
export function readBotSignals(input: { headOid: string | null; checks: RawBotCheck[]; reviews: RawBotReview[]; comments: RawBotComment[] }): BotSignal[] {
  const codex = codexSignal(input.comments)
  return compact([...checkSignals(input.checks, input.headOid), ...reviewSignals(input.reviews), ...(codex ? [codex] : [])])
}

/** Keeps the check signals of a pull request whose checks were not read again, because its head has not moved. */
export function keepCheckSignals(next: BotSignal[] | undefined, prior: Pick<PullRequest, 'botSignals' | 'headOid'>, headOid: string | null): BotSignal[] {
  const kept = prior.headOid != null && prior.headOid === headOid ? (prior.botSignals ?? []).filter((signal) => signal.from === 'check') : []
  return compact([...kept, ...(next ?? []).filter((signal) => signal.from !== 'check')])
}

/** Every bot account that posted on the pull request, by login. */
export function botLogins(comments: RawBotComment[], reviews: RawBotReview[]): string[] {
  const logins = new Set<string>()
  for (const item of [...comments, ...reviews]) {
    if (item.author?.__typename === 'Bot' && item.author.login) logins.add(item.author.login)
  }
  return [...logins].sort()
}

/** Pull requests a review bot is meant to look at: ready, and opened by a person. */
function reviewable(pr: PullRequest): boolean {
  return !pr.isDraft && pr.authorBot !== true
}

/** Bot activity has been read for it. A pull request saved before this was read says nothing either way. */
function botsRead(pr: PullRequest): boolean {
  return pr.botSignals !== undefined
}

function seenOn(pr: PullRequest, bot: ReviewBotId): boolean {
  return (pr.botSignals ?? []).some((signal) => signal.bot === bot)
}

export type BotContext = {
  /** The listed pull requests a review bot is meant to look at, by repository. */
  byRepo: Map<string, PullRequest[]>
  settings: BotSettings
  now: number
}

/**
 * Built once from every listed pull request, so each can be compared with the others in its repository. One
 * whose bot activity has not been read yet is left out, so it does not make a bot look absent.
 */
export function botContext(lists: PullRequest[][], settings: BotSettings = {}, now = Date.now()): BotContext {
  const byRepo = new Map<string, PullRequest[]>()
  const seen = new Set<string>()
  for (const pr of lists.flat()) {
    if (seen.has(pr.key) || !reviewable(pr) || !botsRead(pr)) continue
    seen.add(pr.key)
    const list = byRepo.get(pr.repo) ?? []
    list.push(pr)
    byRepo.set(pr.repo, list)
  }
  return { byRepo, settings, now }
}

/**
 * Whether a bot should have looked at this pull request, judged from the others listed in its repository.
 * An app installed on the repository should have run if it ran on at least a third of them. A bot each
 * author sets up should have run if it ran on at least half of the author's other pull requests there.
 * Turned on for the repository, an app is always expected, and so is an author's bot that has not run there yet.
 */
export function botExpected(bot: ReviewBot, pr: PullRequest, context: BotContext): boolean {
  const setting = context.settings[pr.repo]?.[bot.id]
  if (setting === false) return false
  const listed = context.byRepo.get(pr.repo) ?? []
  const count = listed.filter((other) => seenOn(other, bot.id)).length
  if (bot.scope === 'repo') return setting === true || (count >= 2 && count * 3 >= listed.length)
  if (setting === true && count === 0) return true
  const others = listed.filter((other) => other.author === pr.author && other.key !== pr.key)
  const mine = others.filter((other) => seenOn(other, bot.id)).length
  return mine >= 1 && mine * 2 >= others.length
}

/** Whether a reviewer counts as on in a repository that has no setting for it: it has run on enough of its pull requests. */
export function botOnByDefault(bot: ReviewBot, seen: { seen: number; total: number }): boolean {
  if (bot.scope === 'author') return seen.seen >= 1
  return seen.seen >= 2 && seen.seen * 3 >= seen.total
}

/** Whether a reviewer is on in a repository, by the setting or else by default. */
export function botOn(bot: ReviewBot, repo: RepoBots | undefined, settings: BotSettings): boolean {
  const setting = settings[repo?.repo ?? '']?.[bot.id]
  if (setting !== undefined) return setting
  const seen = repo?.reviewers.find((item) => item.bot === bot.id)
  return seen ? botOnByDefault(bot, { seen: seen.seen, total: repo?.total ?? 0 }) : false
}

/** The bots that posted in each repository, from the listed pull requests, for the settings. */
export function botsSeen(lists: PullRequest[][], repos: string[]): RepoBots[] {
  const byRepo = new Map<string, Map<string, PullRequest>>()
  for (const pr of lists.flat()) {
    const listed = byRepo.get(pr.repo) ?? new Map<string, PullRequest>()
    listed.set(pr.key, pr)
    byRepo.set(pr.repo, listed)
  }
  return repos.map((repo) => {
    const listed = [...(byRepo.get(repo)?.values() ?? [])]
    const eligible = listed.filter((pr) => reviewable(pr) && botsRead(pr))
    const logins = new Map<string, number>()
    for (const pr of listed) {
      for (const login of pr.botLogins ?? []) logins.set(login, (logins.get(login) ?? 0) + 1)
    }
    const reviewers = REVIEW_BOTS.map((bot) => ({
      bot: bot.id,
      seen: eligible.filter((pr) => seenOn(pr, bot.id)).length,
      flagged: eligible.filter((pr) => pr.botReviews?.some((review) => review.bot === bot.id && review.flagged)).length,
      limited: eligible.filter((pr) => pr.botReviews?.some((review) => review.bot === bot.id && review.state === 'limited')).length,
    })).filter((item) => item.seen > 0)
    return {
      repo,
      total: eligible.length,
      reviewers,
      logins: [...logins].map(([login, count]) => ({ login, count })).sort((a, b) => a.login.localeCompare(b.login)),
    }
  })
}

function since(pr: PullRequest): number {
  const times = [pr.committedAt, pr.readyAt].map((at) => Date.parse(at ?? '')).filter(Number.isFinite)
  return times.length > 0 ? Math.max(...times) : Number.NEGATIVE_INFINITY
}

/** Each known review bot's state on the head commit. A bot with nothing to say, and no reason to, is left out. */
export function botReviews(pr: PullRequest, context: BotContext): BotReview[] {
  if (!botsRead(pr)) return []
  const head = pr.headOid ?? null
  const reviews: BotReview[] = []
  for (const bot of REVIEW_BOTS) {
    const signals = (pr.botSignals ?? []).filter((signal) => signal.bot === bot.id)
    const onHead = head ? signals.filter((signal) => signal.oid === head) : []
    const olderRan = signals.some((signal) => signal.state === 'ran' && signal.oid != null && signal.oid !== head)
    const base = { bot: bot.id, name: bot.name }
    const eligible = reviewable(pr) && context.settings[pr.repo]?.[bot.id] !== false
    const latest = onHead[0]
    if (onHead.some((signal) => signal.state === 'ran')) {
      reviews.push({ ...base, state: 'ran', detail: null, flagged: false })
    } else if (onHead.some((signal) => signal.state === 'running')) {
      reviews.push({ ...base, state: 'running', detail: null, flagged: false })
    } else if (latest && (latest.state === 'limited' || latest.state === 'failed')) {
      const detail = olderRan ? `${latest.detail ?? 'Failed'}. Reviewed an older commit` : latest.detail
      reviews.push({ ...base, state: latest.state, detail, flagged: eligible && !olderRan })
    } else if (latest) {
      reviews.push({ ...base, state: 'skipped', detail: latest.detail, flagged: false })
    } else if (olderRan) {
      reviews.push({ ...base, state: 'older', detail: null, flagged: false })
    } else if (eligible && botExpected(bot, pr, context)) {
      const waiting = context.now - since(pr) < BOT_GRACE_MS
      reviews.push({ ...base, state: waiting ? 'waiting' : 'missing', detail: null, flagged: !waiting })
    }
  }
  return reviews
}

/** Adds each pull request's bot reviews, judged against every listed pull request. */
export function withBotReviews(lists: PullRequest[][], settings: BotSettings = {}, now = Date.now()): PullRequest[][] {
  const context = botContext(lists, settings, now)
  return lists.map((list) => list.map((pr) => ({ ...pr, botReviews: botReviews(pr, context) })))
}

/** What the Review hover card says about a bot. */
export function botStateLabel(review: BotReview): string {
  switch (review.state) {
    case 'ran':
      return 'Reviewed'
    case 'older':
      return 'Reviewed an older commit'
    case 'running':
      return 'Reviewing'
    case 'waiting':
      return 'Not reported yet'
    case 'missing':
      return 'Has not run'
    case 'limited':
      return review.detail ?? 'Rate limited'
    case 'failed':
      return review.detail ?? 'Failed'
    case 'skipped':
      return review.detail ? `Skipped: ${review.detail}` : 'Skipped'
  }
}

/** Which bots' comments the feedback lists show: all of them, review bots only, or none. */
export type BotFilter = 'all' | 'reviewers' | 'none'

export function isBot(author: { __typename: string } | null | undefined): boolean {
  return author?.__typename === 'Bot'
}

export function botShown(author: { __typename: string; login: string } | null | undefined, filter: BotFilter): boolean {
  if (!author || !isBot(author) || filter === 'all') return true
  // Checked against the review bots directly: `cursor` is both Bugbot and Cursor's automations, and counts as a reviewer.
  return filter === 'reviewers' && REVIEW_BOTS.some((bot) => (bot.logins as readonly string[]).includes(author.login))
}

/** What a bot is, in a few words, for the tag beside its name. */
export function botLabel(login: string): string {
  const kind = botKind(login)
  if (kind.kind === 'reviewer') return `${kind.bot.name}, a review bot`
  if (kind.kind === 'other') return `${kind.name}: ${kind.does}`
  return 'A bot'
}
