import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { SyncCancelled } from '../src/server/sync-queue.ts'
import { failure, PULL_GONE } from '../src/server/errors.ts'
import { SYNC_CANCELLED } from '../src/shared/sync.ts'

describe('api routes', () => {
  let dir = ''
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-routes-'))
    app = createApp(openDatabase(path.join(dir, 'db.sqlite')), { loopbackOnly: true, address: 'http://127.0.0.1:4317' })
    vi.stubEnv('LINEAR_API_KEY', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  async function call(method: 'GET' | 'POST', route: string, body?: unknown) {
    const response = await app.request(route, {
      method,
      headers: { host: '127.0.0.1:4317', 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body ?? {}) } : {}),
    })
    return { status: response.status, body: (await response.json()) as { error?: string; code?: string } }
  }

  it('makes a sign-in code that T3 Code takes for full access, and keeps a browser pairing to threads', async () => {
    mkdirSync(path.join(dir, 'userdata'))
    writeFileSync(path.join(dir, 'userdata', 'server-runtime.json'), JSON.stringify({ origin: 'http://127.0.0.1:3773' }))
    // Stands in for the t3 command, and hands back the arguments it was given in the link.
    const t3 = path.join(dir, 't3')
    writeFileSync(t3, `#!/bin/sh\nprintf '{"pairUrl":"%s"}' "$*"\n`, { mode: 0o755 })
    vi.stubEnv('T3CODE_HOME', dir)
    vi.stubEnv('T3_BIN', t3)
    const scopes = async (body: unknown) => {
      const { pairUrl } = (await call('POST', '/api/agents/t3/pair', body)).body as { pairUrl?: string }
      return [...(pairUrl ?? '').matchAll(/--scope (\S+)/g)].map((match) => match[1])
    }
    expect(await scopes({})).toEqual(['orchestration:read', 'orchestration:operate'])
    expect(await scopes({ signIn: true })).toEqual(['orchestration:read', 'orchestration:operate', 'settings:write', 'source-control:write'])
  })

  it('sends an attached video on to the signed link GitHub gives the token, and refuses any other address', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'token')
    const signed = 'https://private-user-images.githubusercontent.com/1/clip.mp4?jwt=x'
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 302, headers: { location: signed } }))
    try {
      const src = 'https://github.com/user-attachments/assets/d88d0ef2-9a09-48c0-8d22-61ec576c0ad6'
      const response = await app.request(`/api/attachment?url=${encodeURIComponent(src)}`, { headers: { host: '127.0.0.1:4317' } })
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe(signed)
      expect(fetched).toHaveBeenCalledWith(src, expect.objectContaining({ redirect: 'manual', headers: { Authorization: 'Bearer token' } }))

      const elsewhere = await call('GET', `/api/attachment?url=${encodeURIComponent('https://evil.example/assets/x')}`)
      expect(elsewhere.status).toBe(400)
      expect(fetched).toHaveBeenCalledTimes(1)
    } finally {
      fetched.mockRestore()
    }
  })

  it('answers a read with what is stored', async () => {
    const { status, body } = await call('GET', '/api/snapshot')
    expect(status).toBe(200)
    expect(body).toMatchObject({ pullRequests: [], reviewPullRequests: [] })
  })

  it('answers a read of an unchanged snapshot with nothing, and a changed one in full', async () => {
    const headers = { host: '127.0.0.1:4317' }
    const first = await app.request('/api/snapshot', { headers })
    const etag = first.headers.get('etag')!
    expect(etag).toMatch(/^".+"$/)
    const same = await app.request('/api/snapshot', { headers: { ...headers, 'if-none-match': etag } })
    expect(same.status).toBe(304)
    expect(await same.text()).toBe('')

    await call('POST', '/api/initiatives', { name: 'Billing' })
    const changed = await app.request('/api/snapshot', { headers: { ...headers, 'if-none-match': etag } })
    expect(changed.status).toBe(200)
    expect(changed.headers.get('etag')).not.toBe(etag)
    expect(((await changed.json()) as { initiatives: { name: string }[] }).initiatives).toMatchObject([{ name: 'Billing' }])
  })

  it('answers a page that has a recent snapshot with only what changed, and one it does not know in full', async () => {
    const read = (etag: string) => app.request('/api/snapshot?patch=1', { headers: { host: '127.0.0.1:4317', 'if-none-match': etag } })
    const etag = (await read('')).headers.get('etag')!
    await call('POST', '/api/initiatives', { name: 'Billing' })
    const patch = await read(etag)
    expect(await patch.json()).toMatchObject({ base: etag, fields: { initiatives: [{ name: 'Billing' }] }, lists: {} })
    expect((await read(patch.headers.get('etag')!)).status).toBe(304)
    expect(await (await read('"unknown"')).json()).toMatchObject({ pullRequests: [], initiatives: [{ name: 'Billing' }] })
  })

  it('tells an open page when the snapshot changes, and stops watching when the page goes', async () => {
    const gone = new AbortController()
    const response = await app.request('/api/changes', { headers: { host: '127.0.0.1:4317' }, signal: gone.signal })
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body!.getReader()
    const next = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).replace(/^data: /, '')) as { snapshot: string; queue: string }
    const first = await next()
    expect(first.snapshot).toBe((await app.request('/api/snapshot', { headers: { host: '127.0.0.1:4317' } })).headers.get('etag'))
    await call('POST', '/api/initiatives', { name: 'Billing' })
    const second = await next()
    expect(second.snapshot).not.toBe(first.snapshot)
    expect(second.queue).toBe(first.queue)
    const cleared = vi.spyOn(globalThis, 'clearInterval')
    await reader.cancel()
    await vi.waitFor(() => expect(cleared).toHaveBeenCalled())
  })

  it('answers a read of an unchanged merge queue with nothing', async () => {
    const headers = { host: '127.0.0.1:4317' }
    const first = await app.request('/api/merge-queue', { headers })
    expect(await first.json()).toMatchObject({ entries: [] })
    const same = await app.request('/api/merge-queue', { headers: { ...headers, 'if-none-match': first.headers.get('etag')! } })
    expect(same.status).toBe(304)
  })

  it('switches an agent provider off, but not the one agents start with, and stops offering it', async () => {
    const headers = { host: '127.0.0.1:4317', 'content-type': 'application/json' }
    const send = (body: unknown) => app.request('/api/agents', { method: 'POST', headers, body: JSON.stringify(body) })
    const agents = async (response: Response) => ((await response.json()) as { agents: unknown }).agents
    await send({ fallbackProvider: 'orca' })
    // Agents start with Grok Build until another is chosen.
    const refused = await send({ provider: 'cursor', enabled: false })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ error: expect.stringMatching(/Choose another provider/) })
    expect(await agents(await send({ provider: 'orca', enabled: false }))).toMatchObject({ disabledProviders: ['orca'], fallbackProvider: null })
    expect((await send({ defaultProvider: 'orca' })).status).toBe(409)
    expect((await send({ fallbackProvider: 'orca' })).status).toBe(409)
    expect((await send({ provider: 'nope', enabled: false })).status).toBe(400)
    expect(await agents(await send({ provider: 'orca', enabled: true }))).toMatchObject({ disabledProviders: [] })
    expect((await send({ defaultProvider: 'orca' })).status).toBe(200)
  })

  it("takes T3 Code's answer to a sign-in from T3 Code's own page, and turns down one it did not start", async () => {
    // The browser arrives from T3 Code's page, which the API itself refuses as another site.
    const headers = { host: '127.0.0.1:4317', 'sec-fetch-site': 'cross-site' }
    expect((await app.request('/api/agents', { headers })).status).toBe(403)
    const answered = await app.request('/agents/t3/connected?code=abc&state=not-started-here', { headers })
    expect(answered.status).toBe(400)
    expect(await answered.text()).toMatch(/could not connect to T3 Code.*was not started here/s)
    const denied = await app.request('/agents/t3/connected?error=access_denied', { headers })
    expect(await denied.text()).toMatch(/turned down in T3 Code/)
  })

  it('only signs in to T3 Code for a dashboard on this machine', async () => {
    const open = createApp(openDatabase(path.join(dir, 'open.sqlite')), { loopbackOnly: false, address: 'http://0.0.0.0:4317' })
    const response = await open.request('/api/agents/t3/connect', { method: 'POST', headers: { host: 'dash.example:4317' }, body: '{}' })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: string }).error).toMatch(/only offered when the dashboard runs on this machine/)
  })

  it('says what a request is missing, whatever its body', async () => {
    expect(await call('POST', '/api/pulls/refresh')).toEqual({ status: 400, body: { error: 'A pull request is required.' } })
    expect(await call('POST', '/api/pulls/refresh', 'not json')).toEqual({ status: 400, body: { error: 'A pull request is required.' } })
    expect((await call('POST', '/api/repos')).body.error).toMatch(/owner\/name/)
    expect((await call('POST', '/api/initiatives')).body.error).toMatch(/1–80 characters/)
    expect(await call('POST', '/api/sync')).toMatchObject({ status: 400 })
    expect((await call('POST', '/api/linear/links', { key: 'a', identifier: 'ENG-1' })).body.error).toMatch(/LINEAR_API_KEY/)
  })

  it('turns a refusal thrown from below into its status', async () => {
    expect(await call('GET', '/api/feedback?key=gone')).toMatchObject({ status: 400, body: { error: expect.stringMatching(/owner\/repo#123/) } })
    expect(await call('POST', '/api/merge-queue', { key: 'gone' })).toMatchObject({ status: 409, body: { error: PULL_GONE } })
    expect(await call('POST', '/api/merge-queue', { key: 'gone', scope: 'pr', method: 'top-down' })).toMatchObject({ status: 400 })
    expect(await call('POST', '/api/merge-queue/none/cancel')).toMatchObject({ status: 404 })
    await call('POST', '/api/initiatives', { name: 'Billing' })
    expect(await call('POST', '/api/initiatives', { name: 'billing' })).toMatchObject({ status: 409 })
  })

  it('refuses a page on another site before any route runs', async () => {
    const response = await app.request('/api/snapshot', { headers: { host: '127.0.0.1:4317', origin: 'https://evil.example' } })
    expect(response.status).toBe(403)
  })

  it('marks a cancelled refresh with a code, and anything unexpected as an upstream failure', () => {
    expect(failure(new SyncCancelled())).toEqual({ status: 409, body: { error: 'Sync cancelled', code: SYNC_CANCELLED } })
    expect(failure(new Error('GitHub is down'))).toEqual({ status: 502, body: { error: 'GitHub is down' } })
    expect(failure('nonsense')).toEqual({ status: 502, body: { error: 'Request failed' } })
  })
})
