import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startingSession } from '../src/shared/agents.ts'
import { agentProviders } from '../src/server/agents.ts'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { pullRequest } from './support/pull.ts'

const SHA = 'a'.repeat(40)

describe('diff and review routes', () => {
  let dir = ''
  let app: ReturnType<typeof createApp>
  let db: ReturnType<typeof openDatabase>
  let sent: { url: string; method: string; body: unknown }[] = []
  let answer: (url: string) => Response

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-diff-'))
    db = openDatabase(path.join(dir, 'db.sqlite'))
    const pr = pullRequest(7)
    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-12-01T00:00:00Z', pullRequests: [], reviewPullRequests: [pr], linearConfigured: false, warning: null })
    app = createApp(db, { loopbackOnly: true, address: 'http://127.0.0.1:4317' })
    vi.stubEnv('GITHUB_TOKEN', 'test-token')
    sent = []
    answer = () => Response.json({})
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return answer(url)
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(dir, { recursive: true, force: true })
  })

  async function call(method: 'GET' | 'POST', route: string, body?: unknown) {
    const response = await app.request(route, {
      method,
      headers: { host: '127.0.0.1:4317', 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    })
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }

  const key = pullRequest(7).key
  const repo = pullRequest(7).repo

  it('reads the files at the head commit', async () => {
    answer = (url) =>
      url.includes('/files')
        ? Response.json([{ filename: 'b.ts', previous_filename: 'a.ts', status: 'renamed', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+x' }])
        : Response.json({ head: { sha: SHA }, body: 'Why this changes.' })
    const { status, body } = await call('GET', `/api/diff?key=${encodeURIComponent(key)}`)
    expect(status).toBe(200)
    expect(body).toEqual({
      headSha: SHA,
      description: 'Why this changes.',
      filesTruncated: false,
      files: [{ path: 'b.ts', previousPath: 'a.ts', status: 'renamed', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+x' }],
    })
  })

  it('reads a review thread again for an agent sent only its ID, and refuses one that is resolved', async () => {
    const thread = (id: string, isResolved: boolean) => ({
      id,
      isResolved,
      isOutdated: false,
      path: 'src/a.ts',
      line: 12,
      comments: {
        pageInfo: { hasPreviousPage: false },
        nodes: [{ id: 'c', body: 'Why this name?', createdAt: '2026-12-01T00:00:00Z', url: null, author: null }],
      },
    })
    const pull = {
      id: 'PR_7',
      reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [thread('PRRT_open', false), thread('PRRT_done', true)] },
      comments: { nodes: [] },
      reviews: { nodes: [] },
    }
    answer = () => Response.json({ data: { repository: { pullRequest: pull } } })
    const start = vi.spyOn(agentProviders.inspect, 'start').mockImplementation(async ({ request }) => startingSession(request, 'inspect'))
    const again = (id: string) =>
      call('POST', '/api/pulls/agents', { key, provider: 'inspect', kind: 'thread', thread: { id, path: 'src/a.ts:12', outdated: false, comments: [] } })
    expect((await again('PRRT_open')).status).toBe(200)
    expect(start.mock.calls[0]?.[0].task.prompt).toContain('Why this name?')
    expect((await again('PRRT_done')).status).toBe(409)
    expect(start).toHaveBeenCalledTimes(1)
    start.mockRestore()
  })

  it('reads a file at a commit for the lines the diff leaves out, and refuses a missing commit', async () => {
    answer = (url) => (url.includes('/contents/') ? new Response('line one\nline two\n') : Response.json({}))
    const query = new URLSearchParams({ key, path: 'src/a b.ts', ref: SHA })
    const { status, body } = await call('GET', `/api/diff/file?${query}`)
    expect(status).toBe(200)
    expect(body).toEqual({ text: 'line one\nline two\n' })
    expect(sent.at(-1)?.url).toBe(`https://api.github.com/repos/${repo}/contents/src/a%20b.ts?ref=${SHA}`)

    const missing = await call('GET', `/api/diff/file?${new URLSearchParams({ key, path: 'a.ts', ref: 'main' })}`)
    expect(missing.status).toBe(400)
  })

  it('finds the open pull requests a stack sits on, down to the trunk', async () => {
    const top = pullRequest(9, { baseRef: 'eight', headRef: 'nine' })
    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-12-01T00:00:00Z', pullRequests: [], reviewPullRequests: [top], linearConfigured: false, warning: null })
    const pulls: Record<string, unknown[]> = {
      'initech:eight': [
        {
          number: 8,
          title: 'Eight',
          html_url: 'https://github.com/initech/frontend/pull/8',
          draft: true,
          user: { login: 'grace' },
          base: { ref: 'seven' },
          head: { ref: 'eight' },
        },
      ],
      'initech:seven': [
        {
          number: 7,
          title: 'Seven',
          html_url: 'https://github.com/initech/frontend/pull/7',
          draft: false,
          user: { login: 'grace' },
          base: { ref: 'main' },
          head: { ref: 'seven' },
        },
      ],
    }
    answer = (url) => Response.json(pulls[new URL(url).searchParams.get('head') ?? ''] ?? [])
    const { status, body } = await call('GET', `/api/stack/below?key=${encodeURIComponent(top.key)}`)
    expect(status).toBe(200)
    expect((body.below as { number: number; isDraft: boolean }[]).map((pr) => [pr.number, pr.isDraft])).toEqual([
      [7, false],
      [8, true],
    ])
    expect(sent).toHaveLength(2)
  })

  it('sends a review with its line comments against the commit it was written on', async () => {
    const comments = [{ id: 'd1', path: 'b.ts', side: 'RIGHT', line: 3, startLine: 1, body: 'Rename this' }]
    const { status } = await call('POST', '/api/review', { key, commitId: SHA, event: 'REQUEST_CHANGES', body: 'A few things', comments })
    expect(status).toBe(200)
    expect(sent).toEqual([
      {
        url: `https://api.github.com/repos/${repo}/pulls/7/reviews`,
        method: 'POST',
        body: {
          commit_id: SHA,
          event: 'REQUEST_CHANGES',
          body: 'A few things',
          comments: [{ path: 'b.ts', body: 'Rename this', side: 'RIGHT', line: 3, start_line: 1, start_side: 'RIGHT' }],
        },
      },
    ])
  })

  it.each([
    { name: 'an unknown event', review: { event: 'MERGE', commitId: SHA }, error: /Choose Comment/ },
    { name: 'no commit', review: { event: 'APPROVE' }, error: /commit/ },
    { name: 'changes asked for without saying which', review: { event: 'REQUEST_CHANGES', commitId: SHA, body: ' ' }, error: /what needs to change/ },
    {
      name: 'a comment with no line',
      review: { event: 'COMMENT', commitId: SHA, comments: [{ path: 'b.ts', side: 'RIGHT', body: 'x' }] },
      error: /a side, a line/,
    },
  ])('refuses $name before asking GitHub', async ({ review, error }) => {
    const { status, body } = await call('POST', '/api/review', { key, ...review })
    expect(status).toBe(400)
    expect(body.error).toMatch(error)
    expect(sent).toEqual([])
  })

  it("passes on GitHub's reason when it turns a review down", async () => {
    answer = () => Response.json({ message: 'Can not approve your own pull request' }, { status: 422 })
    const { status, body } = await call('POST', '/api/review', { key, commitId: SHA, event: 'APPROVE' })
    expect(status).toBe(400)
    expect(body.error).toBe('Can not approve your own pull request')
  })

  it('reads the changes of a pull request on neither list', async () => {
    answer = (url) => (url.includes('/files') ? Response.json([]) : Response.json({ head: { sha: SHA }, body: '' }))
    const { status } = await call('GET', `/api/diff?key=${encodeURIComponent('globex/api#42')}`)
    expect(status).toBe(200)
    expect(sent.map((item) => item.url)).toContain('https://api.github.com/repos/globex/api/pulls/42')
  })

  it('refuses a key that does not name a pull request, before asking GitHub', async () => {
    for (const bad of ['gone', 'globex/api#0', 'globex#4', '#4']) {
      expect((await call('GET', `/api/diff?key=${encodeURIComponent(bad)}`)).status).toBe(400)
    }
    expect(sent).toEqual([])
  })

  it('returns a listed pull request as the list has it, without asking GitHub', async () => {
    const { status, body } = await call('GET', `/api/pull?key=${encodeURIComponent(key)}`)
    expect(status).toBe(200)
    expect(body).toMatchObject({ state: 'open', pull: { key, title: pullRequest(7).title } })
    expect(sent).toEqual([])
  })

  it('reads a pull request on neither list from GitHub, with whether it merged', async () => {
    answer = (url) => {
      if (url.includes('/rulesets')) return Response.json([])
      if (!url.endsWith('/graphql')) return Response.json({})
      const query = String((sent.at(-1)?.body as { query?: string })?.query ?? '')
      // GitHub refuses a query that uses a variable it does not declare.
      const declared = query.slice(0, query.indexOf('{'))
      for (const name of query.match(/\$\w+/g) ?? []) expect(declared).toContain(name)
      if (query.includes('PullIds')) return Response.json({ data: { p0: { pullRequest: { id: 'PR_42' } } } })
      if (query.includes('query Pulls(')) return Response.json({ data: { p0: { ...githubPull(), state: 'MERGED', commits: { nodes: [] } } } })
      if (query.includes('viewer')) return Response.json({ data: { viewer: { login: 'ada' } } })
      return Response.json({ data: {} })
    }
    const { status, body } = await call('GET', `/api/pull?key=${encodeURIComponent('globex/api#42')}`)
    expect(status).toBe(200)
    expect(body).toMatchObject({ state: 'merged', pull: { key: 'globex/api#42', number: 42, title: 'Elsewhere', repo: 'globex/api' } })
  })
})

function githubPull() {
  return {
    id: 'PR_42',
    number: 42,
    title: 'Elsewhere',
    url: 'https://github.com/globex/api/pull/42',
    isDraft: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-21T00:00:00Z',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    baseRefName: 'main',
    headRefName: 'topic',
    reviewDecision: null,
    mergeStateStatus: null,
    mergeable: null,
    author: { login: 'grace' },
    repository: { nameWithOwner: 'globex/api', name: 'api', squashMergeAllowed: true, defaultBranchRef: { name: 'main' } },
    reviews: { nodes: [] },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
    comments: { nodes: [] },
  }
}
