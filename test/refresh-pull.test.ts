import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REREAD_AFTER_MS } from '../src/server/change-tracker.ts'
import { openDatabase, type DashboardDb } from '../src/server/db.ts'
import { fetchPulls, fetchReviewPullRequests, forgetViewerContext } from '../src/server/github.ts'
import { refreshPull, startBackgroundSync, startChangeTracker } from '../src/server/sync.ts'
import { pullRequest } from './support/pull.ts'

type Answer = Record<string, unknown> | Error

function node(number: number, over: Record<string, unknown> = {}) {
  return {
    id: `pr-${number}`,
    number,
    state: 'OPEN',
    title: `Change ${number}`,
    url: `https://github.com/initech/frontend/pull/${number}`,
    isDraft: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-03T00:00:00Z',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    baseRefName: 'main',
    headRefName: `branch-${number}`,
    headRefOid: 'abc',
    reviewDecision: 'APPROVED',
    mergeStateStatus: 'CLEAN',
    mergeable: 'MERGEABLE',
    author: { __typename: 'User', login: 'ada' },
    repository: { nameWithOwner: 'initech/frontend', name: 'frontend', squashMergeAllowed: true, defaultBranchRef: { name: 'main' } },
    reviews: { nodes: [] },
    reviewThreads: { nodes: [] },
    comments: { nodes: [] },
    reviewRequests: { nodes: [] },
    commits: { nodes: [{ commit: { oid: 'abc', committedDate: '2026-10-02T00:00:00Z', statusCheckRollup: null } }] },
    ...over,
  }
}

/** Answers GitHub's API. `pull` says what each pull request reads as, and every request for them is kept. */
function stubGithub(pull: (id: string, read: number) => Answer) {
  const asked: string[][] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    if (!String(url).endsWith('/graphql')) return json([])
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, string> }
    if (query.includes('query Pulls(')) {
      const ids = Object.values(variables)
      asked.push(ids)
      const answers = ids.map((id) => pull(id, asked.length))
      const failed = answers.find((answer) => answer instanceof Error)
      if (failed) return json({ data: null, errors: [{ message: (failed as Error).message }] })
      return json({ data: Object.fromEntries(answers.map((answer, index) => [`p${index}`, answer])) })
    }
    if (query.includes('query PullIds')) {
      const numbers = [...query.matchAll(/pullRequest\(number: (\d+)\)/g)].map((match) => match[1])
      return json({ data: Object.fromEntries(numbers.map((number, index) => [`p${index}`, { pullRequest: { id: `pr-${number}` } }])) })
    }
    if (query.includes('query Viewer')) return json({ data: { viewer: { login: 'ada' } } })
    if (query.includes('query Teams'))
      return json({ data: { viewer: { organizations: { nodes: [{ teams: { nodes: [{ combinedSlug: 'initech/devs' }] } }] } } } })
    if (query.includes('query PullOutcomes')) {
      return json({ data: { p0: { pullRequest: { state: 'MERGED', mergedAt: new Date().toISOString(), closedAt: null } } } })
    }
    return json({ data: {} })
  })
  return asked
}

describe('refreshing pull requests', () => {
  let dir = ''
  let db: DashboardDb
  let stop: () => void = () => undefined

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-refresh-'))
    db = openDatabase(path.join(dir, 'db.sqlite'))
    db.watchRepo('initech/frontend')
    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-10-02T00:00:00Z', pullRequests: [pullRequest(1), pullRequest(2)], linearConfigured: false, warning: null })
    forgetViewerContext()
    vi.stubEnv('GITHUB_TOKEN', 'token')
    vi.stubEnv('LINEAR_API_KEY', '')
  })

  afterEach(() => {
    stop()
    stop = () => undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  const listed = (number: number) => db.snapshot().pullRequests.find((pr) => pr.number === number)

  it('saves the one that was read and leaves the rest', async () => {
    stubGithub(() => node(1, { title: 'Renamed' }))
    const snap = await refreshPull(db, 'initech/frontend#1')
    expect(snap.pullRequests.map((pr) => pr.title)).toEqual(['Renamed', 'Change 2'])
  })

  it('reads it again by itself until GitHub has worked out the merge state', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    stop = startChangeTracker(db).stop
    const asked = stubGithub((_, read) => node(1, read < 3 ? { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' } : {}))
    await refreshPull(db, 'initech/frontend#1')
    expect(listed(1)?.mergeable).toBe('UNKNOWN')
    await vi.advanceTimersByTimeAsync(REREAD_AFTER_MS[0]!)
    await vi.advanceTimersByTimeAsync(REREAD_AFTER_MS[1]! + 1_000)
    await vi.waitFor(() => expect(listed(1)?.mergeable).toBe('MERGEABLE'))
    expect(asked).toHaveLength(3)
  })

  it('keeps what is listed when GitHub answers with an older copy', async () => {
    stubGithub(() => node(1, { title: 'Before', updatedAt: '2026-10-01T12:00:00Z' }))
    await refreshPull(db, 'initech/frontend#1')
    expect(listed(1)).toMatchObject({ title: 'Change 1', updatedAt: '2026-10-02T00:00:00Z' })
  })

  it('drops one that has merged, and says what became of it', async () => {
    stubGithub(() => node(1, { state: 'MERGED' }))
    const snap = await refreshPull(db, 'initech/frontend#1')
    expect(snap.pullRequests.map((pr) => pr.number)).toEqual([2])
    expect(snap.departed).toMatchObject([{ key: 'initech/frontend#1', outcome: 'merged' }])
  })

  it('adds one that was noticed but not listed, to the list its author puts it on', async () => {
    const tracker = startChangeTracker(db)
    stop = tracker.stop
    stubGithub((id) => node(Number(id.slice(3)), id === 'pr-4' ? { author: { __typename: 'User', login: 'grace' } } : {}))
    tracker.note({ key: 'initech/frontend#3' })
    tracker.note({ key: 'initech/frontend#4' })
    await vi.waitFor(() => expect(db.snapshot().reviewPullRequests.map((pr) => pr.number)).toEqual([4]))
    expect(db.snapshot().pullRequests.map((pr) => pr.number)).toEqual([1, 2, 3])
  })

  it('says a review is asked of you through your team, except on your own', async () => {
    const tracker = startChangeTracker(db)
    stop = tracker.stop
    const reviewRequests = { nodes: [{ requestedReviewer: { __typename: 'Team', combinedSlug: 'initech/devs' } }] }
    stubGithub((id) => node(Number(id.slice(3)), { reviewRequests, author: { __typename: 'User', login: id === 'pr-4' ? 'grace' : 'ada' } }))
    tracker.note({ key: 'initech/frontend#1' })
    tracker.note({ key: 'initech/frontend#4' })
    await vi.waitFor(() => expect(db.snapshot().reviewPullRequests[0]?.reviewPending).toBe(true))
    expect(listed(1)).toMatchObject({ updatedAt: '2026-10-03T00:00:00Z', reviewPending: false })
  })

  it('does not add one from a repository that is not selected', async () => {
    const tracker = startChangeTracker(db)
    stop = tracker.stop
    const asked = stubGithub(() => node(1))
    tracker.note({ key: 'initech/other#3' })
    tracker.note({ key: 'initech/frontend#1' })
    await vi.waitFor(() => expect(listed(1)?.updatedAt).toBe('2026-10-03T00:00:00Z'))
    expect(asked).toEqual([['pr-1']])
  })

  it('refuses one that is on neither list', async () => {
    stubGithub(() => node(9))
    await expect(refreshPull(db, 'initech/frontend#9')).rejects.toThrow(/no longer in this list/)
  })
})

describe('refreshing in the background', () => {
  let dir = ''
  let stop: () => void = () => undefined

  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  /** How long after the list was last read in full the next read of it starts, in minutes. */
  async function minutesUntilRead(live: boolean): Promise<number> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.stubEnv('GITHUB_TOKEN', 'token')
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-background-'))
    const db = openDatabase(path.join(dir, 'db.sqlite'))
    db.watchRepo('initech/frontend')
    const began = Date.now()
    const now = new Date(began).toISOString()
    db.saveSnapshot({ viewer: 'ada', syncedAt: now, mineSyncedAt: now, pullRequests: [], linearConfigured: false, warning: null })
    let readAt = 0
    vi.stubGlobal('fetch', async () => {
      readAt ||= Date.now()
      throw new Error('offline')
    })
    stop = startBackgroundSync(db, () => (live ? ['mine'] : []))
    while (readAt === 0 && Date.now() - began < 60 * 60_000) await vi.advanceTimersByTimeAsync(10_000)
    return Math.round((readAt - began) / 60_000)
  }

  it('reads the open list every minute', async () => {
    expect(await minutesUntilRead(false)).toBe(1)
  })

  it('reads it every half hour while it is being followed', async () => {
    expect(await minutesUntilRead(true)).toBe(30)
  })
})

describe('fetchPulls', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads several in one request', async () => {
    const asked = stubGithub((id) => node(Number(id.slice(3))))
    const found = await fetchPulls('token', ['pr-1', 'pr-2'])
    expect([...found.keys()]).toEqual(['pr-1', 'pr-2'])
    expect(asked).toEqual([['pr-1', 'pr-2']])
  })

  it('still reads the others when one cannot be read', async () => {
    stubGithub((id) => (id === 'pr-2' ? new Error('Could not resolve to a node') : node(1)))
    expect([...(await fetchPulls('token', ['pr-1', 'pr-2'])).keys()]).toEqual(['pr-1'])
  })

  it('fails when none can be read', async () => {
    stubGithub(() => new Error('Could not resolve to a node'))
    await expect(fetchPulls('token', ['pr-1', 'pr-2'])).rejects.toThrow('Could not resolve to a node')
  })
})

describe('reading the review list', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** Answers searches from `open` pull requests, twenty at a time. Your review is asked for on the last one only. */
  function stubSearch(open: number) {
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: { query: string; cursor: string | null } }
      if (query.includes('query Viewer')) return Response.json({ data: { viewer: { login: 'ada' } } })
      if (query.includes('query Teams')) return Response.json({ data: { viewer: { organizations: { nodes: [] } } } })
      if (!query.includes('query Review')) return Response.json({ data: {} })
      const all = Array.from({ length: open }, (_, index) => node(index + 1, { author: { __typename: 'User', login: 'grace' } }))
      const found = variables.query.includes('review-requested:') ? all.slice(-1) : variables.query.includes('reviewed-by:') ? [] : all
      const from = Number(variables.cursor ?? 0)
      const pageInfo = { hasNextPage: from + 20 < found.length, endCursor: String(from + 20) }
      return Response.json({ data: { search: { pageInfo, nodes: found.slice(from, from + 20) } } })
    })
  }

  async function numbers(open: number) {
    forgetViewerContext()
    stubSearch(open)
    const { pullRequests } = await fetchReviewPullRequests(
      'token',
      () => undefined,
      ['initech/frontend'],
      async () => new Map(),
    )
    return pullRequests.map((pr) => pr.number)
  }

  it('reads every open pull request when there are fewer than the limit', async () => {
    expect((await numbers(165)).sort((left, right) => left - right)).toEqual(Array.from({ length: 165 }, (_, index) => index + 1))
  })

  it('stops at 200, and keeps the ones your review was asked for', async () => {
    const found = await numbers(260)
    expect(found).toHaveLength(200)
    expect(found).toContain(260)
    expect(found).not.toContain(200)
  })
})
