import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OpenSession } from '../src/shared/machines.ts'
import { createTokenCounter } from '../src/station/tokens.ts'

let home = ''
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'pr-dash-tokens-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const counter = () => createTokenCounter({ claudeHome: home, codexHome: home })
const session = (over: Partial<OpenSession> = {}): OpenSession => ({
  harness: 'claude',
  id: 's1',
  title: 'Fix the build',
  status: 'working',
  worktree: null,
  branch: null,
  startedAt: new Date(2026, 10, 30, 23, 59).getTime(),
  viaT3: false,
  ...over,
})
const reply = (id: string, output: number, model = 'opus') =>
  `${JSON.stringify({
    type: 'assistant',
    message: {
      id,
      model,
      usage: { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: output },
      content: 'é'.repeat(50),
    },
  })}\n`

function claudeFile(...parts: string[]) {
  const file = path.join(home, 'projects', '-code-app', ...parts)
  mkdirSync(path.dirname(file), { recursive: true })
  return file
}

describe('tokens in a Claude Code transcript', () => {
  const tokens = async (made: ReturnType<typeof counter>) => (await made.count([session()]))[0]!.tokens

  it('counts a reply once however many lines it takes, by model, and reads on from where it stopped', async () => {
    const file = claudeFile('s1.jsonl')
    const made = counter()
    writeFileSync(file, `{"type":"user","message":{"content":"say \\"usage\\""}}\nnot json "usage"\n${reply('a', 5)}${reply('a', 5)}${reply('b', 7, 'haiku')}`)
    const first = [
      { model: 'opus', input: 2, cacheRead: 100, cacheWrite: 10, output: 5 },
      { model: 'haiku', input: 2, cacheRead: 100, cacheWrite: 10, output: 7 },
    ]
    expect(await tokens(made)).toEqual(first)
    // The last reply's other lines may come later, and a line may be half written.
    const next = reply('c', 20)
    appendFileSync(file, reply('b', 7, 'haiku') + next.slice(0, 160))
    expect(await tokens(made)).toEqual(first)
    appendFileSync(file, next.slice(160))
    expect(await tokens(made)).toMatchObject([{ model: 'opus', output: 25 }, { output: 7 }])
    // Two at once take in nothing twice.
    appendFileSync(file, reply('d', 1))
    await Promise.all([tokens(made), tokens(made)])
    expect(await tokens(made)).toMatchObject([{ output: 26 }, { output: 7 }])
  })

  it('adds its subagents, and starts again on a file written afresh', async () => {
    const file = claudeFile('s1.jsonl')
    const made = counter()
    writeFileSync(file, reply('a', 5) + reply('b', 5))
    writeFileSync(claudeFile('s1', 'subagents', 'agent-1.jsonl'), reply('x', 30))
    writeFileSync(claudeFile('s1', 'subagents', 'workflows', 'agent-2.jsonl'), reply('y', 60))
    expect(await tokens(made)).toMatchObject([{ output: 100 }])
    writeFileSync(file, reply('c', 1))
    expect(await tokens(made)).toMatchObject([{ output: 91 }])
  })

  it('reads a file longer than one chunk whole', async () => {
    writeFileSync(claudeFile('s1.jsonl'), Array.from({ length: 6000 }, (_, index) => reply(`m${index}`, 1)).join(''))
    expect(await tokens(counter())).toMatchObject([{ output: 6000 }])
  })

  it('leaves a session with no transcript as it is', async () => {
    expect(await counter().count([session()])).toEqual([session()])
  })
})

describe('tokens in a Codex transcript', () => {
  it('takes the cache out of the input, and the model from the turn where the record has none', async () => {
    // Filed under the next day, as when it started close to midnight.
    const dir = path.join(home, 'sessions/2026/12/01')
    mkdirSync(dir, { recursive: true })
    const usage = { input_tokens: 1000, cached_input_tokens: 900, cache_write_input_tokens: 40, output_tokens: 8, total_tokens: 1008 }
    const lines = [
      { type: 'turn_context', payload: { model: 'gpt-a' } },
      { type: 'token_usage_record', payload: { usage } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: usage } } },
      { type: 'token_usage_record', payload: { model: 'gpt-b', usage } },
    ]
    writeFileSync(path.join(dir, 'rollout-2026-12-01T00-00-01-t9.jsonl'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
    const [counted] = await counter().count([session({ harness: 'codex', id: 't9' })])
    expect(counted!.tokens).toEqual([
      { model: 'gpt-a', input: 60, cacheRead: 900, cacheWrite: 40, output: 8 },
      { model: 'gpt-b', input: 60, cacheRead: 900, cacheWrite: 40, output: 8 },
    ])
  })
})
