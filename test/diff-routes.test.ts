import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { pullRequest } from './support/pull.ts'

const SHA = 'a'.repeat(40)

describe('diff and review routes', () => {
  let dir = ''
  let app: ReturnType<typeof createApp>
  let sent: { url: string; method: string; body: unknown }[] = []
  let answer: (url: string) => Response

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-diff-'))
    const db = openDatabase(path.join(dir, 'db.sqlite'))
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
        : Response.json({ head: { sha: SHA } })
    const { status, body } = await call('GET', `/api/diff?key=${encodeURIComponent(key)}`)
    expect(status).toBe(200)
    expect(body).toEqual({
      headSha: SHA,
      filesTruncated: false,
      files: [{ path: 'b.ts', previousPath: 'a.ts', status: 'renamed', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+x' }],
    })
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
})
