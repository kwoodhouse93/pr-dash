import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeLimits, createUsageReader, projectAt } from '../src/station/usage.ts'

const HOUR = 60 * 60_000
const TEN = Date.UTC(2026, 10, 30, 10)
let home = ''
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'pr-dash-usage-')))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const read = (since = 0) => createUsageReader({ claudeHome: home, claudeFile: path.join(home, 'none.json'), codexHome: home, now: () => TEN }).read(since)

function write(file: string, lines: object[]) {
  const full = path.join(home, file)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
}

const owner = (organizationUuid: string) => ({ type: 'session-owner', accountUuid: 'person', organizationUuid })
const route = (credential: string, provider = 'anthropic') => ({ type: 'api-request-route', provider, credential })
const reply = (id: string, output: number, over: object = {}) => ({
  type: 'assistant',
  timestamp: new Date(TEN).toISOString(),
  entrypoint: 't3-code',
  cwd: '/gone/.t3/worktrees/ledger/t3-1',
  message: {
    id,
    model: 'opus',
    usage: {
      input_tokens: 2,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 10,
      cache_creation: { ephemeral_1h_input_tokens: 4 },
      output_tokens: output,
    },
  },
  ...over,
})

describe('usage in Claude Code transcripts', () => {
  it('adds replies up by the hour, counting one with several lines once', async () => {
    const later = { timestamp: new Date(TEN + HOUR + 1).toISOString() }
    write('projects/p/s1.jsonl', [owner('org'), route('login'), reply('a', 5), reply('a', 5), reply('b', 7), reply('c', 1, later)])
    const { rows } = await read()
    expect(rows).toEqual([
      {
        hour: TEN,
        payer: expect.stringMatching(/^claude\/login\/[0-9a-f]{8}$/),
        tool: 'claude:t3-code',
        project: 'ledger',
        session: 's1',
        model: 'opus',
        input: 4,
        cacheRead: 200,
        cacheWrite: 20,
        cacheWriteLong: 8,
        output: 12,
      },
      expect.objectContaining({ hour: TEN + HOUR, output: 1 }),
    ])
    expect((await read(TEN + HOUR)).rows).toHaveLength(1)
  })

  it('tells apart ways of paying within one session, and says nothing of one that was not recorded', async () => {
    write('projects/p/s1.jsonl', [
      reply('a', 1),
      route('login'),
      reply('b', 2),
      route('some-key'),
      reply('c', 3),
      route('unrecorded'),
      reply('d', 4),
      route('none', 'bedrock'),
      reply('e', 5),
    ])
    expect(Object.fromEntries((await read()).rows.map((row) => [row.payer, row.output]))).toEqual({
      'claude//': 5,
      'claude/login/': 2,
      'claude/some-key/': 3,
      'claude/bedrock/': 5,
    })
  })

  it('pays for subagents as their session does, and leaves out what a fork copied', async () => {
    write('projects/p/s1/subagents/agent-1.jsonl', [reply('x', 30)])
    write('projects/p/s1.jsonl', [route('login'), reply('old', 500, { forkedFrom: { sessionId: 's0' } }), reply('a', 1)])
    expect((await read()).rows).toEqual([expect.objectContaining({ session: 's1', payer: 'claude/login/', output: 31 })])
  })
})

describe('what Claude has ready for the next reply', () => {
  const ago = (minutes: number) => ({ timestamp: new Date(TEN - minutes * 60_000).toISOString() })
  const usage = (over: object) => ({ message: { id: JSON.stringify(over), model: 'opus', usage: { input_tokens: 1, output_tokens: 1, ...over } } })
  const hour = usage({ cache_creation_input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 10 } })
  const brief = usage({ cache_creation_input_tokens: 10, cache_creation: { ephemeral_5m_input_tokens: 10 } })
  const reread = usage({ cache_read_input_tokens: 500 })

  it('lasts as long as it was last written for, from the last reply, and is not given once it has gone', async () => {
    mkdirSync(path.join(home, 'ledger/.git'), { recursive: true })
    const cwd = path.join(home, 'ledger/src')
    write('projects/p/kept.jsonl', [reply('', 0, { ...hour, ...ago(50), cwd }), reply('', 0, { ...reread, ...ago(20) })])
    write('projects/p/kept/subagents/agent-1.jsonl', [reply('', 0, { ...hour, ...ago(1) })])
    write('projects/p/brief.jsonl', [reply('', 0, { ...hour, ...ago(9) }), reply('', 0, { ...brief, ...ago(6) })])
    write('projects/p/unsaid.jsonl', [reply('', 0, { ...reread, ...ago(1) })])
    const at = TEN - 20 * 60_000
    expect((await read()).caches).toEqual([{ session: 'kept', tool: 'claude:t3-code', worktree: path.join(home, 'ledger'), at, until: at + HOUR, tokens: 502 }])
  })
})

describe('usage in Codex transcripts', () => {
  const at = (minutes: number) => new Date(TEN + minutes * 60_000).toISOString()
  const usage = { input_tokens: 1000, cached_input_tokens: 900, cache_write_input_tokens: 40, output_tokens: 8 }
  const counted = (minutes: number) => ({ timestamp: at(minutes), type: 'token_usage_record', payload: { usage } })
  const plan = (minutes: number, used: number) => ({
    timestamp: at(minutes),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        plan_type: 'team',
        primary: { used_percent: used, window_minutes: 300, resets_at: TEN / 1000 },
        secondary: null,
        credits: { has_credits: true, balance: '12.5' },
      },
    },
  })

  it('takes the plan from what follows a reply, and the latest of its limits', async () => {
    write('sessions/2026/11/30/rollout-t9.jsonl', [
      { type: 'session_meta', payload: { id: 't9', creator_account_id: 'acct', originator: 'codex-tui', cwd: '/gone' } },
      { type: 'turn_context', payload: { model: 'gpt-a' } },
      counted(1),
      plan(1, 10),
      counted(2),
      counted(3),
      plan(3, 20),
    ])
    const { rows, limits } = await read()
    const about = { hour: TEN, tool: 'codex:codex-tui', project: null, session: 't9', model: 'gpt-a' }
    expect(rows).toEqual([
      expect.objectContaining({ ...about, payer: expect.stringMatching(/^codex\/login\/.{8}$/), input: 120, cacheRead: 1800, cacheWrite: 80, output: 16 }),
      expect.objectContaining({ ...about, payer: expect.stringMatching(/^codex\/\/.{8}$/), output: 8 }),
    ])
    expect(limits).toEqual([
      {
        payer: rows[0]!.payer,
        plan: 'ChatGPT Team',
        readAt: TEN + 3 * 60_000,
        windows: [{ minutes: 300, model: null, used: 0.2, resetsAt: TEN }],
        extra: null,
        credits: 12.5,
      },
    ])
  })
})

describe('the plan Claude Code is signed in to', () => {
  const file = () => path.join(home, 'claude.json')
  const resets_at = new Date(TEN).toISOString()

  it('gives each window, a model of its own, and what is billed on top', () => {
    write('claude.json', [
      {
        oauthAccount: { organizationUuid: 'org', organizationType: 'claude_team' },
        cachedUsageUtilization: {
          fetchedAtMs: TEN,
          utilization: {
            five_hour: { utilization: 5, resets_at },
            seven_day: { utilization: 69, resets_at },
            limits: [
              { group: 'weekly', percent: 69, resets_at },
              { group: 'weekly', percent: 13, resets_at, scope: { model: { display_name: 'Fable' } } },
            ],
            extra_usage: { is_enabled: true, monthly_limit: 15000, used_credits: 117, currency: 'GBP', decimal_places: 2 },
          },
        },
      },
    ])
    expect(claudeLimits(file())).toEqual({
      payer: expect.stringMatching(/^claude\/login\/.{8}$/),
      plan: 'Claude Team',
      readAt: TEN,
      windows: [
        { minutes: 300, model: null, used: 0.05, resetsAt: TEN },
        { minutes: 10080, model: null, used: 0.69, resetsAt: TEN },
        { minutes: 10080, model: 'Fable', used: 0.13, resetsAt: TEN },
      ],
      extra: { used: 1.17, limit: 150, currency: 'GBP' },
      credits: null,
    })
  })

  it('is not known without the file, or with nothing in it', () => {
    expect(claudeLimits(file())).toBeNull()
    write('claude.json', [{}])
    expect(claudeLimits(file())).toBeNull()
  })
})

describe('the repository a session worked in', () => {
  it('is the main checkout, from inside it or from a worktree of it', () => {
    mkdirSync(path.join(home, 'ledger/.git/worktrees/fix'), { recursive: true })
    mkdirSync(path.join(home, 'ledger/src'))
    mkdirSync(path.join(home, 'elsewhere'))
    writeFileSync(path.join(home, 'elsewhere/.git'), `gitdir: ${home}/ledger/.git/worktrees/fix\n`)
    expect(projectAt(path.join(home, 'ledger/src'))).toBe('ledger')
    expect(projectAt(path.join(home, 'elsewhere'))).toBe('ledger')
  })

  it('is told by where T3 Code kept a worktree that is gone, and otherwise not known', () => {
    expect(projectAt('/gone/.t3/worktrees/ledger/t3-1/src')).toBe('ledger')
    expect(projectAt('/gone/anywhere')).toBeNull()
  })
})
