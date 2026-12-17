import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionLinks } from '../src/shared/agents.ts'
import type { AgentSession } from '../src/shared/types.ts'
import { AgentUnavailable, newSession } from '../src/server/agent-provider.ts'
import { inspectProvider, inspectSession, repositoryFor, type InspectMessage, type InspectSession } from '../src/server/inspect.ts'
import { pullRequest } from './support/pull.ts'

const REPOSITORIES = [
  { id: 'web', name: 'acme/web', organization: 'acme', remote: 'github' },
  { id: 'main-app', name: 'Acme/App', organization: 'Acme', remote: 'github' },
]

type Call = { url: string; method: string; body: Record<string, unknown> | null; authorization: string | null }
let calls: Call[] = []

/** Answers Inspect's API from `routes`, by the part of the address after the version. */
function answer(routes: Record<string, { status?: number; body: unknown }>) {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = url.replace('https://app.inspect.com/api/v2', '')
    const method = init?.method ?? 'GET'
    calls.push({
      url: path,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      authorization: new Headers(init?.headers).get('Authorization'),
    })
    const found = routes[`${method} ${path}`]
    if (!found) throw new TypeError('fetch failed')
    return new Response(JSON.stringify(found.body), { status: found.status ?? 200 })
  })
}

function session(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    ...newSession('inspect', { agentId: 's1', runId: 's1', kind: 'ci', prompt: null, status: 'running', url: 'https://app.inspect.com/sessions/s1' }),
    ...patch,
  }
}

const target = { environmentId: null, checkout: null, orcaAgent: null, orcaEnvironment: null }
const pr = { ...pullRequest(7), key: 'acme/app#7', repo: 'acme/app', headRef: 'feature', baseRef: 'below' }
const start = () => inspectProvider.start({ pr, request: { kind: 'ci' }, task: { name: 'Fix CI', prompt: 'Fix it.' }, target })

const found = (patch: Partial<InspectSession> = {}): InspectSession => ({ id: 's1', status: 'running', interrupted: null, deleted_at: null, ...patch })
const user = (id: string): InspectMessage => ({ role: 'user', id, parts: [{ type: 'text', text: 'Fix it.' }] })
const agent = (...parts: InspectMessage['parts']): InspectMessage => ({ role: 'assistant', id: 'a1', parts })
const said = (text: string) => ({ type: 'text' as const, text })
const ran = (name: string, input: Record<string, unknown>) => ({ type: 'tool_call' as const, name, status: 'completed' as const, input })

beforeEach(() => {
  calls = []
  vi.stubEnv('INSPECT_API_KEY', 'riu_test')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('starting an Inspect agent', () => {
  it('starts on the pull request’s branch, without attaching the pull request', async () => {
    answer({ 'GET /repositories': { body: { data: REPOSITORIES } }, 'POST /sessions': { status: 201, body: { data: found({ status: 'pending' }) } } })
    const made = await start()
    expect(calls[1]).toEqual({
      url: '/sessions',
      method: 'POST',
      authorization: 'Bearer riu_test',
      body: {
        environment: 'main-app',
        title: 'Fix CI',
        prompt: 'Fix it.',
        branch: 'feature',
        base_branch: 'below',
        attach_pull_request: false,
        settings: { ci_failures_enabled: false },
      },
    })
    expect(made).toMatchObject({ provider: 'inspect', agentId: 's1', kind: 'ci', status: 'creating' })
    expect(sessionLinks(made, 'http://127.0.0.1:3773')).toEqual({ webUrl: 'https://app.inspect.com/sessions/s1', appUrl: null })
  })

  it('says when Inspect does not have the repository, and starts nothing', async () => {
    answer({ 'GET /repositories': { body: { data: REPOSITORIES.slice(0, 1) } } })
    await expect(start()).rejects.toThrow('Inspect does not have acme/app.')
    expect(calls).toHaveLength(1)
  })

  it('passes on why Inspect refused', async () => {
    answer({
      'GET /repositories': { body: { data: REPOSITORIES } },
      'POST /sessions': { status: 409, body: { message: 'Your concurrent session limit is reached.', code: 'limit' } },
    })
    const error = await start().catch((caught) => caught)
    expect(error).not.toBeInstanceOf(AgentUnavailable)
    expect(error.message).toBe('Inspect 409: Your concurrent session limit is reached.')
  })

  it('finds a repository by its name on GitHub, not on another host', () => {
    expect(repositoryFor(REPOSITORIES, 'acme/app')?.id).toBe('main-app')
    expect(repositoryFor([{ id: 'app', organization: 'acme' }], 'acme/app')?.id).toBe('app')
    expect(repositoryFor([{ id: 'app', name: 'acme/app', remote: 'gitlab' }], 'acme/app')).toBeNull()
  })
})

describe('Inspect’s health', () => {
  it('needs a key', async () => {
    vi.stubEnv('INSPECT_API_KEY', '')
    answer({})
    expect(await inspectProvider.health()).toMatchObject({ state: 'unconfigured', detail: expect.stringContaining('Set INSPECT_API_KEY') })
    expect(calls).toHaveLength(0)
  })

  it('tells a revoked key from Inspect being out of reach', async () => {
    answer({ 'GET /repositories': { status: 401, body: { message: 'Invalid API key', code: 'unauthenticated' } } })
    expect(await inspectProvider.health()).toMatchObject({ state: 'unconfigured', detail: expect.stringContaining('turned down') })
    answer({ 'GET /repositories': { status: 502, body: { message: 'Upstream request failed', code: 'upstream_error' } } })
    expect(await inspectProvider.health()).toMatchObject({ state: 'unreachable' })
    answer({})
    expect(await inspectProvider.health()).toMatchObject({ state: 'unreachable' })
    answer({ 'GET /repositories': { body: { data: [] } } })
    expect(await inspectProvider.health()).toEqual({ state: 'ready', detail: null })
  })
})

describe('reading an Inspect session', () => {
  it('reads the session and its newest turn', async () => {
    answer({
      'GET /sessions/s1': { body: { data: found({ status: 'finished', interrupted: false }) } },
      'GET /sessions/s1/messages?limit=1': { body: { data: [user('u1'), agent(said('Fixed and pushed.'))] } },
    })
    expect(await inspectProvider.read(session())).toMatchObject({ status: 'finished', result: 'Fixed and pushed.', runId: 'u1' })
  })

  it('expires a session Inspect no longer has', async () => {
    answer({ 'GET /sessions/s1': { status: 404, body: { message: 'Session not found', code: 'session_not_found' } } })
    expect(await inspectProvider.read(session())).toMatchObject({ status: 'expired' })
  })

  it('shows the newest note and what has been done since while it runs', () => {
    const turn = [user('u1'), agent(said('Reading the logs.'), ran('read', { filePath: '/repo/src/a.ts' }), ran('bash', { command: 'npm test' }))]
    const next = inspectSession(session({ result: 'An earlier reply.' }), found(), turn)
    expect(next).toMatchObject({ status: 'running', result: 'An earlier reply.', activity: { note: 'Reading the logs.', doing: 'Running `npm test`' } })
  })

  it('keeps all of the closing reply, and none of the notes before it', () => {
    const turn = [user('u1'), agent(said('Reading the logs.'), ran('bash', { command: 'npm test' }), said('Fixed it.'), said('The lockfile was stale.'))]
    const next = inspectSession(session({ activity: { note: 'Reading the logs.', doing: null } }), found({ status: 'finished' }), turn)
    expect(next).toMatchObject({ status: 'finished', result: 'Fixed it.\n\nThe lockfile was stale.', activity: null })
  })

  it('falls back to the last thing said when the turn ended on a tool call', () => {
    const turn = [user('u1'), agent(said('Pushed the fix.'), ran('todowrite', {}))]
    expect(inspectSession(session(), found({ status: 'finished' }), turn).result).toBe('Pushed the fix.')
  })

  it('reads a stopped run as cancelled, and an archived session as put away', () => {
    expect(inspectSession(session(), found({ status: 'finished', interrupted: true }), []).status).toBe('cancelled')
    expect(inspectSession(session(), found({ status: 'failed' }), []).status).toBe('failed')
    expect(inspectSession(session(), found({ status: 'finished', deleted_at: '2026-12-17T10:00:00Z' }), []).organized?.archived).toBe(true)
  })
})
