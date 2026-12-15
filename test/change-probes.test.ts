import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROBE_MS, startChangeProbes, SWEEP_MS } from '../src/server/change-probes.ts'
import type { PullChange } from '../src/server/change-tracker.ts'
import { type DashboardDb, openDatabase } from '../src/server/db.ts'
import type { Check, PullRequest } from '../src/shared/types.ts'
import { pullRequest } from './support/pull.ts'

const REPO = 'initech/frontend'
const START = Date.parse('2026-12-15T12:00:00Z')
const ago = (minutes: number) => new Date(START - minutes * 60_000).toISOString().replace('.000Z', 'Z')

type Listed = { number: number; updated_at: string; state: string; user: { login: string } }
type Reply = { status?: number; headers?: Record<string, string>; body?: unknown }

const listed = (number: number, minutes: number, over: Partial<Listed> = {}): Listed => ({
  number,
  updated_at: ago(minutes),
  state: 'open',
  user: { login: 'ada' },
  ...over,
})

/** A GitHub that answers 304 when it has nothing new to say. Change its fields to change what it says. */
function fakeGithub() {
  const github = {
    pulls: [listed(1, 60), listed(2, 70)] as Listed[],
    runs: [] as { id: number; head_sha: string; name: string; event: string }[],
    checks: [] as unknown[],
    statuses: [] as unknown[],
    states: [] as unknown[],
    /** The newest commit on main, and how far behind it each pull request is, by its id. */
    trunk: 'trunk-1',
    behind: {} as Record<string, number>,
    compared: [] as string[],
    reply: null as ((path: string) => Reply | null) | null,
    requests: [] as { path: string; status: number }[],
    swept: 0,
  }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(url))
    if (pathname === '/graphql' && String(init?.body).includes('query Behind')) {
      const { variables } = JSON.parse(String(init?.body)) as { variables: Record<string, string> }
      const ids = Object.entries(variables).flatMap(([name, id]) => (name.startsWith('id') ? [id] : []))
      github.compared.push(...ids)
      const head = (id: string) => ({ 'pr-1': 'aaa', 'pr-2': 'bbb' })[id]
      const answers = ids.map((id, index) => [
        `p${index}`,
        { id, headRefOid: head(id), baseRef: { target: { oid: github.trunk }, compare: { behindBy: github.behind[id] ?? 0 } } },
      ])
      return Response.json({ data: Object.fromEntries(answers) })
    }
    if (pathname === '/graphql') {
      github.swept += 1
      return Response.json({ data: { nodes: github.states } })
    }
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      github.requests.push({ path: pathname, status })
      return new Response(status === 304 ? null : JSON.stringify(body), { status, headers })
    }
    const special = github.reply?.(pathname)
    if (special) return answer(special.status ?? 200, special.body ?? {}, special.headers)
    const size = Number(searchParams.get('per_page'))
    const body = pathname.endsWith('/pulls')
      ? github.pulls.slice(0, size)
      : pathname.endsWith('/runs')
        ? { workflow_runs: github.runs }
        : pathname.endsWith('/check-runs')
          ? { total_count: github.checks.length, check_runs: github.checks }
          : pathname.includes('/git/ref/')
            ? { object: { sha: github.trunk } }
            : { statuses: github.statuses }
    const etag = JSON.stringify(body)
    const same = new Headers(init?.headers).get('if-none-match') === encodeURIComponent(etag)
    return answer(same ? 304 : 200, body, { etag: encodeURIComponent(etag) })
  })
  return github
}

const running: Check = {
  name: 'Check',
  status: 'IN_PROGRESS',
  conclusion: null,
  required: true,
  url: null,
  workflowName: 'CI',
  workflowRunId: 7,
  startedAt: ago(5),
  completedAt: null,
}
const restRun = (over: Record<string, unknown> = {}) => ({
  name: 'Check',
  status: 'in_progress',
  conclusion: null,
  details_url: `https://github.com/${REPO}/actions/runs/7/job/1`,
  started_at: ago(5),
  completed_at: null,
  ...over,
})

describe('change probes', () => {
  let dir = ''
  let db: DashboardDb
  let github: ReturnType<typeof fakeGithub>
  let notes: PullChange[] = []
  let probes: ReturnType<typeof startChangeProbes> | null = null

  function save(pulls: PullRequest[], syncedAt = ago(1)) {
    db.saveSnapshot({
      viewer: 'ada',
      syncedAt,
      mineSyncedAt: syncedAt,
      reviewSyncedAt: syncedAt,
      pullRequests: pulls,
      reviewPullRequests: [],
      linearConfigured: false,
      warning: null,
    })
  }

  async function start() {
    probes = startChangeProbes(db, (change) => notes.push(change))
    await vi.advanceTimersByTimeAsync(100)
  }
  const look = () => vi.advanceTimersByTimeAsync(PROBE_MS)
  const keys = () => notes.map((change) => change.key)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: START - 10 * 60_000 })
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-probes-'))
    db = openDatabase(path.join(dir, 'db.sqlite'))
    db.watchRepo(REPO)
    vi.setSystemTime(START)
    save([pullRequest(1, { updatedAt: ago(60), headOid: 'aaa' }), pullRequest(2, { updatedAt: ago(70), headOid: 'bbb' })])
    vi.stubEnv('GITHUB_TOKEN', 'token')
    github = fakeGithub()
    notes = []
  })

  afterEach(() => {
    probes?.stop()
    probes = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('says nothing while nothing changes, and GitHub charges for nothing after the first look', async () => {
    await start()
    const first = github.requests.length
    await look()
    await look()
    expect(notes).toEqual([])
    expect(github.requests.slice(first).every((request) => request.status === 304)).toBe(true)
    expect(db.snapshot().live).toEqual(['mine', 'review'])
  })

  it('notes one that changed, once', async () => {
    await start()
    github.pulls = [listed(1, 0), listed(2, 70)]
    await look()
    await look()
    expect(notes).toEqual([{ key: `${REPO}#1`, atLeast: ago(0) }])
  })

  it('notes one again when an older read was saved over the new one', async () => {
    await start()
    github.pulls = [listed(1, 0), listed(2, 70)]
    await look()
    save([pullRequest(1, { updatedAt: ago(60), headOid: 'aaa' }), pullRequest(2, { updatedAt: ago(70) })])
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(keys()).toEqual([`${REPO}#1`, `${REPO}#1`])
  })

  it('notes a new one and one that closed', async () => {
    await start()
    github.pulls = [listed(3, 0, { user: { login: 'grace' } }), listed(2, 0, { state: 'closed' }), listed(1, 60)]
    await look()
    expect(keys()).toEqual([`${REPO}#3`, `${REPO}#2`])
  })

  it('does not follow a list that was read before the changes it can see', async () => {
    github.pulls = Array.from({ length: 150 }, (_, index) => listed(index + 1, index / 10))
    save([], ago(30))
    await start()
    expect(probes?.live()).toEqual([])
    expect(notes).toEqual([])
    save([], ago(0))
    await look()
    expect(probes?.live()).toEqual(['mine', 'review'])
  })

  it('reads further back when more changed at once than the first page holds', async () => {
    await start()
    github.pulls = [...Array.from({ length: 12 }, (_, index) => listed(index + 10, 0)), listed(1, 60), listed(2, 70)]
    await look()
    expect(keys()).toHaveLength(12)
    expect(probes?.live()).toEqual(['mine', 'review'])
  })

  it('stops following when a repository is added, until the lists are read again', async () => {
    await start()
    db.watchRepo('initech/backend')
    await look()
    expect(db.snapshot().live).toEqual([])
    save([], new Date().toISOString())
    await look()
    expect(db.snapshot().live).toEqual(['mine', 'review'])
  })

  it('saves checks as they run, and asks for a full read when the last one finishes', async () => {
    save([pullRequest(1, { updatedAt: ago(60), headOid: 'aaa', checks: [running], ci: 'pending' })])
    github.pulls = [listed(1, 60)]
    github.checks = [restRun()]
    await start()
    expect(notes).toEqual([])
    github.checks = [restRun({ status: 'completed', conclusion: 'failure', completed_at: ago(0) })]
    await look()
    expect(db.snapshot().pullRequests[0]).toMatchObject({ ci: 'red', checks: [{ conclusion: 'FAILURE' }] })
    expect(db.snapshot().mineSyncedAt).toBe(ago(1))
    expect(keys()).toEqual([`${REPO}#1`])
  })

  it('watches the checks of a commit when a workflow starts on it', async () => {
    await start()
    expect(github.requests.some((request) => request.path.includes('/commits/'))).toBe(false)
    github.runs = [{ id: 7, head_sha: 'bbb', name: 'CI', event: 'pull_request' }]
    github.checks = [restRun()]
    await look()
    expect(db.snapshot().pullRequests[1]).toMatchObject({ ci: 'pending' })
    expect(github.requests.some((request) => request.path.includes('/commits/aaa'))).toBe(false)
  })

  it('looks up a workflow run it has not seen, rather than reading the pull request in full', async () => {
    save([pullRequest(1, { updatedAt: ago(60), headOid: 'aaa', checks: [running], ci: 'pending' })])
    github.pulls = [listed(1, 60)]
    github.checks = [restRun(), restRun({ name: 'Lint', details_url: `https://github.com/${REPO}/actions/runs/9/job/1` })]
    github.reply = (path) => (path.endsWith('/actions/runs/9') ? { body: { id: 9, head_sha: 'aaa', name: 'Lint', event: 'pull_request' } } : null)
    await start()
    await look()
    expect(db.snapshot().pullRequests[0]?.checks.map((check) => check.workflowName)).toEqual(['CI', 'Lint'])
    expect(github.requests.filter((request) => request.path.endsWith('/actions/runs/9'))).toHaveLength(1)
    expect(notes).toEqual([])
  })

  it('finds what the list does not show by comparing every state now and then', async () => {
    github.states = [
      {
        id: 'pr-1',
        state: 'OPEN',
        updatedAt: ago(60),
        headRefOid: 'aaa',
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        reviewDecision: 'APPROVED',
        commits: { nodes: [] },
      },
    ]
    await start()
    expect(keys()).toEqual([`${REPO}#1`])
    await look()
    expect(github.swept).toBe(1)
    await vi.advanceTimersByTimeAsync(SWEEP_MS)
    expect(github.swept).toBe(2)
  })

  it('marks one behind soon after its base branch moves, and compares nothing until it moves again', async () => {
    const behind = () => db.snapshot().pullRequests.map((pr) => pr.behind)
    await start()
    github.compared = []
    await look()
    expect(github.compared).toEqual([])
    github.trunk = 'trunk-2'
    github.behind = { 'pr-1': 1 }
    await look()
    expect(behind()).toEqual([true, false])
    expect(github.compared).toEqual(['pr-1', 'pr-2'])
    github.trunk = 'trunk-3'
    await look()
    // It is still behind whatever else lands, so only the other is compared.
    expect(github.compared).toEqual(['pr-1', 'pr-2', 'pr-2'])
    expect(notes).toEqual([])
  })

  it('marks one behind again when an older read took the mark off', async () => {
    github.behind = { 'pr-1': 1 }
    await start()
    expect(db.snapshot().pullRequests[0]?.behind).toBe(true)
    db.changePulls((list) => list.map((pr) => ({ ...pr, behind: false })))
    await look()
    expect(db.snapshot().pullRequests[0]?.behind).toBe(true)
    expect(github.compared).toEqual(['pr-1', 'pr-2'])
  })

  it('takes the base of a stacked pull request to be the head of the one below', async () => {
    const below = pullRequest(1, { updatedAt: ago(60), headOid: 'aaa' })
    save([below, pullRequest(2, { updatedAt: ago(70), headOid: 'bbb', baseRef: below.headRef })])
    await start()
    expect(github.requests.filter((request) => request.path.includes('/git/ref/')).map((request) => request.path)).toEqual([
      `/repos/${REPO}/git/ref/heads/main`,
    ])
    expect(new Set(github.compared)).toEqual(new Set(['pr-1', 'pr-2']))
  })

  it('compares again when GitHub answers from before the base moved, but not for ever', async () => {
    await start()
    github.compared = []
    github.reply = (path) => (path.includes('/git/ref/') ? { body: { object: { sha: 'trunk-2' } } } : null)
    for (let turn = 0; turn < 6; turn += 1) await look()
    expect(github.compared.filter((id) => id === 'pr-1')).toHaveLength(3)
  })

  it('waits as long as GitHub asks, and is not live meanwhile', async () => {
    await start()
    github.reply = () => ({ status: 429, headers: { 'retry-after': '120' } })
    await look()
    const asked = github.requests.length
    github.reply = null
    await vi.advanceTimersByTimeAsync(100_000)
    expect(github.requests).toHaveLength(asked)
    expect(db.snapshot().live).toEqual([])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(db.snapshot().live).toEqual(['mine', 'review'])
  })

  it('follows the others when one repository cannot be read', async () => {
    db.watchRepo('initech/gone')
    save([pullRequest(1, { updatedAt: ago(60) })], ago(0))
    github.pulls = [listed(1, 0)]
    github.reply = (path) => (path.includes('initech/gone') ? { status: 404 } : null)
    await start()
    expect(keys()).toEqual([`${REPO}#1`])
    expect(probes?.live()).toEqual(['mine', 'review'])
  })
})
