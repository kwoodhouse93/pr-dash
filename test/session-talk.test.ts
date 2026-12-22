import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspectItems } from '../src/server/inspect-transcript.ts'
import { readTalk, sendTalk, stopTalk } from '../src/server/session-talk.ts'

type Answer = { status?: number; body: unknown }
let calls: { what: string; body: unknown }[] = []

/** Answers each request from `routes`, by its method and address. What is not there never answers. */
function answer(routes: Record<string, Answer | (() => Answer)>) {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const what = `${init?.method ?? 'GET'} ${url.replace(/^https:\/\/(app\.inspect\.com\/api\/v2|api\.cursor\.com)/, '')}`
    calls.push({ what, body: init?.body ? JSON.parse(String(init.body)) : null })
    const found = routes[what]
    if (!found) throw new TypeError('fetch failed')
    const { status = 200, body } = typeof found === 'function' ? found() : found
    return new Response(JSON.stringify(body), { status })
  })
}

const asked = () => calls.map(({ what }) => what)

beforeEach(() => {
  calls = []
  vi.stubEnv('INSPECT_API_KEY', 'inspect-test')
  vi.stubEnv('CURSOR_API_KEY', 'cursor-test')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('an Inspect session', () => {
  const session = { provider: 'inspect' as const, threadId: 's1', environmentId: null }
  const made = '2026-12-22T10:00:00.000Z'
  const text = (words: string) => ({ type: 'text' as const, text: words })

  it('gives messages and steps in order, without the thinking or what Inspect wrote itself', () => {
    const items = inspectItems([
      { role: 'user', id: 'u', created_at: made, parts: [text('Fix it')] },
      { role: 'user', id: 'x', created_at: made, synthetic: true, parts: [text('CI failed')] },
      {
        role: 'assistant',
        id: 'a',
        created_at: made,
        parts: [
          { type: 'reasoning', text: 'Hm' },
          { type: 'tool_call', name: 'bash', status: 'completed', input: { command: 'npm test' } },
          { type: 'tool_call', name: 'todowrite', status: 'completed' },
          text('Done.'),
        ],
      },
    ])
    expect(items.map((item) => [item.id, item.type, item.text])).toEqual([
      ['u-0', 'user', 'Fix it'],
      ['a-1', 'step', 'Running `npm test`'],
      ['a-3', 'agent', 'Done.'],
    ])
    expect(items[1]).toMatchObject({ kind: 'run' })
    expect(items.map((item) => item.at)).toEqual([...items.map((item) => item.at)].sort((a, b) => a - b))
    expect(new Set(items.map((item) => item.at)).size).toBe(3)
  })

  it('reads the newest turns, and further back from the mark Inspect gave', async () => {
    answer({
      'GET /sessions/s1': { body: { data: { id: 's1', status: 'finished', interrupted: true } } },
      'GET /sessions/s1/messages?limit=3': {
        body: { data: [{ role: 'user', id: 'u', created_at: made, parts: [text('Fix it')] }], meta: { next_cursor: 'm/1', has_next_page: true } },
      },
      'GET /sessions/s1/messages?limit=10&after=m%2F1': { body: { data: [], meta: { next_cursor: null, has_next_page: false } } },
    })
    expect(await readTalk(session, null)).toMatchObject({ items: [{ text: 'Fix it' }], earlier: 'm/1', ended: 'cancelled', asks: null })
    expect(await readTalk(session, 'm/1')).toMatchObject({ items: [], earlier: null })
  })

  it('sends a message, stops with nothing in the request, and passes on why it was refused', async () => {
    answer({
      'POST /sessions/s1/prompt': { body: { data: {} } },
      'POST /sessions/s1/stop': { body: { data: {} } },
    })
    await sendTalk(session, 'Go on', 'id')
    await stopTalk(session)
    expect(calls).toEqual([
      { what: 'POST /sessions/s1/prompt', body: { prompt: 'Go on' } },
      { what: 'POST /sessions/s1/stop', body: null },
    ])
    answer({ 'POST /sessions/s1/prompt': { status: 409, body: { message: 'It reached its spend limit.', code: 'session_cost_limit_reached' } } })
    await expect(sendTalk(session, 'Go on', 'id')).rejects.toThrow('It reached its spend limit.')
  })

  it('says a message may have arrived when nothing confirmed it', async () => {
    answer({})
    await expect(sendTalk(session, 'Go on', 'id')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('may have arrived') })
    expect(calls).toHaveLength(1)
  })
})

describe('a Grok Build agent', () => {
  // What was read of an agent is kept, so each test has its own.
  let made = 0
  let id = ''
  const session = () => ({ provider: 'cursor' as const, threadId: id, environmentId: null })
  const agent = (status: string, messages: { id?: string; type: string; text: string }[], run = 'r1') => ({
    [`GET /v1/agents/${id}`]: { body: { latestRunId: run } },
    [`GET /v1/agents/${id}/runs/${run}`]: { body: { id: run, status } },
    [`GET /v0/agents/${id}/conversation`]: { body: { messages } },
  })
  const reads = () => asked().filter((what) => what.endsWith('/conversation')).length
  beforeEach(() => {
    id = `bc-${++made}`
  })

  it('gives the newest hundred messages, and the ones before when asked', async () => {
    const messages = Array.from({ length: 130 }, (_, index) => ({ id: `m${index}`, type: index % 2 ? 'assistant_message' : 'user_message', text: `${index}` }))
    answer(agent('FINISHED', messages))
    const newest = await readTalk(session(), null)
    expect(newest).toMatchObject({ earlier: 30, ended: 'finished' })
    expect([newest.items[0], newest.items.length]).toEqual([{ id: 'm30', at: 30, type: 'user', text: '30', cut: false }, 100])
    const before = await readTalk(session(), '30')
    expect([before.items.length, before.earlier]).toEqual([30, null])
    expect(reads()).toBe(1)
    await expect(readTalk(session(), 'm/1')).rejects.toMatchObject({ status: 400 })
  })

  it('reads the whole conversation again only once it is due, its run has changed or something was sent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const messages = [{ type: 'user_message', text: 'Fix it' }]
    const running = { ...agent('RUNNING', messages), [`POST /v1/agents/${id}/runs`]: { status: 202, body: { delivery: 'steered' } } }
    answer(running)
    expect((await readTalk(session(), null)).ended).toBeNull()
    await readTalk(session(), null)
    expect(reads()).toBe(1)
    vi.advanceTimersByTime(11_000)
    await readTalk(session(), null)
    expect(reads()).toBe(2)
    await sendTalk(session(), 'Also this', 'id')
    await readTalk(session(), null)
    expect(reads()).toBe(3)
    answer(agent('EXPIRED', messages))
    expect((await readTalk(session(), null)).ended).toBe('expired')
    expect(reads()).toBe(4)
  })

  it('writes to an agent at work, or sends an ordinary message where the account cannot', async () => {
    const replies: Answer[] = [{ status: 403, body: { error: { code: 'feature_unavailable', message: 'No' } } }, { body: { run: { id: 'r2' } } }]
    answer({ [`POST /v1/agents/${id}/runs`]: () => replies.shift()! })
    await sendTalk(session(), 'Go on', 'id')
    expect(calls.map(({ body }) => body)).toEqual([{ prompt: { text: 'Go on' }, delivery: 'steer' }, { prompt: { text: 'Go on' } }])
  })

  it('does not send a second time when nothing confirmed the first', async () => {
    answer({ [`POST /v1/agents/${id}/runs`]: { status: 502, body: {} } })
    await expect(sendTalk(session(), 'Go on', 'id')).rejects.toMatchObject({ status: 503 })
    expect(calls).toHaveLength(1)
  })

  it('stops the latest run, and takes one that has already ended as stopped', async () => {
    const cancel = `POST /v1/agents/${id}/runs/r1/cancel`
    answer({ ...agent('RUNNING', []), [cancel]: { body: { id: 'r1' } } })
    await stopTalk(session())
    expect(calls.at(-1)).toEqual({ what: cancel, body: null })
    answer({ ...agent('FINISHED', []), [cancel]: { status: 409, body: { error: { code: 'run_not_cancellable' } } } })
    await stopTalk(session())
    answer({ ...agent('RUNNING', []), [cancel]: { status: 403, body: { error: { code: 'forbidden', message: 'Not yours' } } } })
    await expect(stopTalk(session())).rejects.toThrow('Not yours')
  })
})
