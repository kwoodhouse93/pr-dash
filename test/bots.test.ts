import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BOT_GRACE_MS,
  botContext,
  botKind,
  botLogins,
  botOn,
  botReviews,
  botShown,
  botsSeen,
  botStateLabel,
  keepCheckSignals,
  REVIEW_BOTS,
  readBotSignals,
  type RawBotCheck,
  withBotReviews,
} from '../src/shared/bots.ts'
import type { BotReview, BotSignal, PullRequest } from '../src/shared/types.ts'
import { openDatabase } from '../src/server/db.ts'
import { supportIssueUrl } from '../src/web/bot-settings.tsx'
import { pullRequest } from './support/pull.ts'

const HEAD = 'head000'
const OLD = 'old0000'
const NOW = Date.parse('2026-12-07T12:00:00Z')
const PUSHED = '2026-12-07T10:00:00Z'

const bot = (login: string) => ({ __typename: 'Bot', login })

function coderabbit(title: string, conclusion: string | null = 'NEUTRAL', status = 'COMPLETED'): RawBotCheck {
  return { name: 'CodeRabbit', title, conclusion, status, startedAt: PUSHED, completedAt: PUSHED }
}

function codexComment(sha: string, status: string) {
  const state = JSON.stringify({ code_review: { commit_sha: sha, status }, security_review: { commit_sha: null, status: null } })
  return {
    author: bot('chatgpt-codex-connector'),
    createdAt: PUSHED,
    body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${state} -->\n<details><summary><strong>Codex Review Summary</strong>: ✅ Completed</summary></details>`,
  }
}

function signal(over: Partial<BotSignal> & Pick<BotSignal, 'bot' | 'state'>): BotSignal {
  return { oid: HEAD, at: PUSHED, detail: null, from: 'check', ...over }
}

function pr(number: number, signals: BotSignal[], over: Partial<PullRequest> = {}): PullRequest {
  return pullRequest(number, { headOid: HEAD, committedAt: PUSHED, readyAt: PUSHED, botSignals: signals, ...over })
}

function judged(target: PullRequest, others: PullRequest[] = [], now = NOW) {
  return botReviews(target, botContext([[target, ...others]], {}, now))
}

describe('reading review bots', () => {
  it('reads what CodeRabbit did from its check title', () => {
    const read = (check: RawBotCheck) => readBotSignals({ headOid: HEAD, checks: [check], reviews: [], comments: [] })[0]
    expect(read(coderabbit('Finished', 'SUCCESS'))).toMatchObject({ bot: 'coderabbit', state: 'ran', oid: HEAD })
    expect(read(coderabbit('Review rate limited'))).toMatchObject({ state: 'limited', detail: 'Rate limited' })
    expect(read(coderabbit('Review cancelled', 'CANCELLED'))).toMatchObject({ state: 'failed', detail: 'Review cancelled' })
    expect(read(coderabbit('Review skipped: bot user not eligible for review', 'SKIPPED'))).toMatchObject({
      state: 'skipped',
      detail: 'bot user not eligible for review',
    })
    expect(read(coderabbit('Review in progress', null, 'IN_PROGRESS'))).toMatchObject({ state: 'running' })
  })

  it("reads Graphite's AI review check", () => {
    const read = (conclusion: string) =>
      readBotSignals({ headOid: HEAD, checks: [{ name: 'Graphite / AI Reviews', status: 'COMPLETED', conclusion }], reviews: [], comments: [] })[0]
    expect(read('SUCCESS')).toMatchObject({ bot: 'graphite', state: 'ran' })
    expect(read('SKIPPED')).toMatchObject({ bot: 'graphite', state: 'skipped' })
  })

  it("reads the commit and status from Codex's summary comment", () => {
    const signals = readBotSignals({ headOid: HEAD, checks: [], reviews: [], comments: [codexComment(OLD, 'completed')] })
    expect(signals).toEqual([expect.objectContaining({ bot: 'codex', state: 'ran', oid: OLD, from: 'comment' })])
  })

  it("ties a bot's review to the commit it reviewed, and leaves Cursor's automations out of Bugbot", () => {
    const signals = readBotSignals({
      headOid: HEAD,
      checks: [],
      comments: [],
      reviews: [
        { state: 'COMMENTED', submittedAt: PUSHED, body: '', author: bot('coderabbitai'), commit: { oid: OLD } },
        { state: 'APPROVED', submittedAt: PUSHED, body: '<!-- CURSOR_AUTOMATION_ID: x -->\nRisk: low.', author: bot('cursor'), commit: { oid: HEAD } },
        { state: 'COMMENTED', submittedAt: PUSHED, body: 'Cursor Bugbot has reviewed your changes', author: bot('cursor'), commit: { oid: HEAD } },
        { state: 'COMMENTED', submittedAt: PUSHED, body: 'Looks good', author: { __typename: 'User', login: 'ada' }, commit: { oid: HEAD } },
      ],
    })
    expect(signals.map((item) => [item.bot, item.oid])).toEqual(
      expect.arrayContaining([
        ['coderabbit', OLD],
        ['bugbot', HEAD],
      ]),
    )
    expect(signals).toHaveLength(2)
  })

  it('lists every bot account that posted', () => {
    expect(
      botLogins(
        [{ author: bot('linear-code') }, { author: { __typename: 'User', login: 'ada' } }],
        [{ state: 'COMMENTED', submittedAt: null, author: bot('vercel') }],
      ),
    ).toEqual(['linear-code', 'vercel'])
  })

  it('keeps check signals while the head has not moved', () => {
    const prior = { headOid: HEAD, botSignals: [signal({ bot: 'coderabbit', state: 'limited' }), signal({ bot: 'codex', state: 'ran', from: 'comment' })] }
    expect(keepCheckSignals([], prior, HEAD).map((item) => item.bot)).toEqual(['coderabbit'])
    expect(keepCheckSignals([], prior, 'moved00')).toEqual([])
  })
})

describe('judging review bots', () => {
  it('flags a rate limit when the bot has not reviewed any commit', () => {
    expect(judged(pr(1, [signal({ bot: 'coderabbit', state: 'limited', detail: 'Rate limited' })]))).toEqual([
      { bot: 'coderabbit', name: 'CodeRabbit', state: 'limited', detail: 'Rate limited', flagged: true },
    ])
  })

  it('does not flag a rate limit when an earlier commit was reviewed', () => {
    const [review] = judged(
      pr(1, [signal({ bot: 'coderabbit', state: 'limited', detail: 'Rate limited' }), signal({ bot: 'coderabbit', state: 'ran', oid: OLD, from: 'review' })]),
    )
    expect(review).toMatchObject({ state: 'limited', flagged: false, detail: 'Rate limited. Reviewed an older commit' })
  })

  it('shows a review of an older commit without flagging it', () => {
    expect(judged(pr(1, [signal({ bot: 'codex', state: 'ran', oid: OLD, from: 'comment' })]))).toEqual([
      { bot: 'codex', name: 'Codex', state: 'older', detail: null, flagged: false },
    ])
  })

  it('does not flag a review the bot skipped by its own settings', () => {
    expect(judged(pr(1, [signal({ bot: 'coderabbit', state: 'skipped', detail: 'excluded by label configuration' })]))[0]).toMatchObject({
      state: 'skipped',
      flagged: false,
    })
  })

  it('flags an app that runs on the rest of the repository but left nothing here', () => {
    const others = [2, 3, 4].map((number) => pr(number, [signal({ bot: 'graphite', state: 'ran' })]))
    expect(judged(pr(1, []), others)).toEqual([{ bot: 'graphite', name: 'Graphite AI', state: 'missing', detail: null, flagged: true }])
  })

  it('waits a while after a push before calling a bot missing', () => {
    const others = [2, 3].map((number) => pr(number, [signal({ bot: 'graphite', state: 'ran' })]))
    const justPushed = new Date(NOW - BOT_GRACE_MS / 2).toISOString()
    expect(judged(pr(1, [], { committedAt: justPushed }), others)[0]).toMatchObject({ state: 'waiting', flagged: false })
  })

  it("expects a bot each author sets up only on that author's pull requests", () => {
    const mine = [2, 3].map((number) => pr(number, [signal({ bot: 'codex', state: 'ran', from: 'comment' })], { author: 'kieron' }))
    const theirs = [4, 5].map((number) => pr(number, [], { author: 'grace' }))
    const all = [...mine, ...theirs]
    expect(judged(pr(1, [], { author: 'kieron' }), all)).toEqual([expect.objectContaining({ bot: 'codex', state: 'missing', flagged: true })])
    expect(judged(pr(6, [], { author: 'grace' }), all)).toEqual([])
  })

  it('judges nothing from pull requests whose bot activity has not been read yet', () => {
    const ran = [2, 3].map((number) => pr(number, [signal({ bot: 'graphite', state: 'ran' })]))
    const unread = [4, 5, 6, 7, 8].map((number) => pr(number, [], { botSignals: undefined }))
    expect(judged(pr(1, []), [...ran, ...unread])).toEqual([expect.objectContaining({ bot: 'graphite', state: 'missing', flagged: true })])
    expect(judged(pr(9, [], { botSignals: undefined }), ran)).toEqual([])
  })

  it('never flags a draft or a pull request a bot opened', () => {
    const limited = [signal({ bot: 'coderabbit', state: 'limited', detail: 'Rate limited' })]
    expect(judged(pr(1, limited, { isDraft: true }))[0]?.flagged).toBe(false)
    expect(judged(pr(1, limited, { authorBot: true }))[0]?.flagged).toBe(false)
  })
})

describe('stored bot reviews', () => {
  it('judges bot reviews when the snapshot is read, and keeps the signals through a save', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-bots-')), 'db.sqlite'))
    const limited = pr(1, [signal({ bot: 'coderabbit', state: 'limited', detail: 'Rate limited' })])
    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-12-07T12:00:00Z', pullRequests: [limited], linearConfigured: false, warning: null })
    const read = db.snapshot()
    expect(read.pullRequests[0]!.botReviews).toEqual([expect.objectContaining({ bot: 'coderabbit', flagged: true })])

    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-12-07T12:01:00Z', pullRequests: read.pullRequests, linearConfigured: false, warning: null })
    expect(db.snapshot().pullRequests[0]!.botSignals).toEqual(limited.botSignals)
  })
})

describe('bot review labels', () => {
  it('says what each state means in the Reviews card', () => {
    const label = (state: BotReview['state'], detail: string | null = null) =>
      botStateLabel({ bot: 'coderabbit', name: 'CodeRabbit', state, detail, flagged: false })
    expect(label('ran')).toBe('Reviewed')
    expect(label('older')).toBe('Reviewed an older commit')
    expect(label('missing')).toBe('Has not run')
    expect(label('limited', 'Rate limited. Reviewed an older commit')).toBe('Rate limited. Reviewed an older commit')
    expect(label('skipped', 'excluded by label configuration')).toBe('Skipped: excluded by label configuration')
  })
})

describe('bot reviewer settings', () => {
  const graphiteRan = [2, 3, 4].map((number) => pr(number, [signal({ bot: 'graphite', state: 'ran' })]))

  it('never flags a bot turned off in the repository', () => {
    const limited = pr(1, [signal({ bot: 'coderabbit', state: 'limited', detail: 'Rate limited' })])
    const context = botContext([[limited, ...graphiteRan]], { 'initech/frontend': { coderabbit: false, graphite: false } }, NOW)
    expect(botReviews(limited, context)).toEqual([expect.objectContaining({ bot: 'coderabbit', state: 'limited', flagged: false })])
  })

  it('expects a bot turned on even before it has run in the repository', () => {
    const target = pr(1, [])
    const context = botContext([[target]], { 'initech/frontend': { graphite: true, codex: true } }, NOW)
    expect(botReviews(target, context).map((review) => [review.bot, review.state])).toEqual([
      ['graphite', 'missing'],
      ['codex', 'missing'],
    ])
  })

  it("still expects a turned-on author's bot only for the authors it runs for", () => {
    const mine = [2, 3].map((number) => pr(number, [signal({ bot: 'codex', state: 'ran', from: 'comment' })], { author: 'kieron' }))
    const theirs = pr(4, [], { author: 'grace' })
    const context = botContext([[theirs, ...mine]], { 'initech/frontend': { codex: true } }, NOW)
    expect(botReviews(theirs, context)).toEqual([])
  })

  it('counts the bots each repository has seen, and which reviewers are on by default', () => {
    const lists = withBotReviews(
      [[pr(1, [signal({ bot: 'coderabbit', state: 'limited', detail: 'Rate limited' })], { botLogins: ['coderabbitai', 'linear'] }), ...graphiteRan]],
      {},
      NOW,
    )
    const [repo] = botsSeen(lists, ['initech/frontend'])
    expect(repo).toMatchObject({ repo: 'initech/frontend', total: 4 })
    expect(repo!.reviewers).toEqual([
      { bot: 'coderabbit', seen: 1, flagged: 1, limited: 1 },
      { bot: 'graphite', seen: 3, flagged: 1, limited: 0 },
    ])
    expect(repo!.logins).toEqual([
      { login: 'coderabbitai', count: 1 },
      { login: 'linear', count: 1 },
    ])
    const coderabbit = REVIEW_BOTS.find((bot) => bot.id === 'coderabbit')!
    const graphite = REVIEW_BOTS.find((bot) => bot.id === 'graphite')!
    expect(botOn(coderabbit, repo, {})).toBe(false)
    expect(botOn(graphite, repo, {})).toBe(true)
    expect(botOn(graphite, repo, { 'initech/frontend': { graphite: false } })).toBe(false)
  })

  it('knows which bots are reviewers, which are not, and which it cannot read', () => {
    expect(botKind('coderabbitai')).toMatchObject({ kind: 'reviewer' })
    expect(botKind('vercel')).toMatchObject({ kind: 'other', name: 'Vercel' })
    expect(botKind('copilot-pull-request-reviewer')).toEqual({ kind: 'unknown' })
  })

  it('saves a setting, and null takes it back to the default', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-bot-settings-')), 'db.sqlite'))
    db.watchRepo('initech/frontend')
    db.setBotSetting('initech/frontend', 'graphite', false)
    expect(db.snapshot().botSettings).toEqual({ 'initech/frontend': { graphite: false } })
    db.setBotSetting('initech/frontend', 'graphite', null)
    expect(db.snapshot().botSettings).toEqual({})
  })
})

describe('support requests', () => {
  it('opens a prefilled issue on the public repository', () => {
    const url = new URL(supportIssueUrl('Support the copilot review bot', 'body text'))
    expect(url.origin + url.pathname).toBe('https://github.com/kwoodhouse93/pr-dash/issues/new')
    expect(url.searchParams.get('title')).toBe('Support the copilot review bot')
    expect(url.searchParams.get('body')).toBe('body text')
  })
})

describe('botShown', () => {
  const person = { __typename: 'User', login: 'ada' }
  it.each([
    { author: person, filter: 'none' as const, shown: true },
    { author: bot('vercel'), filter: 'all' as const, shown: true },
    { author: bot('vercel'), filter: 'reviewers' as const, shown: false },
    { author: bot('coderabbitai'), filter: 'reviewers' as const, shown: true },
    { author: bot('cursor'), filter: 'reviewers' as const, shown: true },
    { author: bot('coderabbitai'), filter: 'none' as const, shown: false },
  ])('$author.login with $filter is shown: $shown', ({ author, filter, shown }) => {
    expect(botShown(author, filter)).toBe(shown)
  })
})
