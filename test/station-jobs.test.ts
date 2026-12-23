import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { jobKind } from '../src/station/jobs.ts'
import { createUsageReader } from '../src/station/usage.ts'

const SECOND = 1000
const TEN = Date.UTC(2026, 10, 30, 10)

describe('what kind of work a command is', () => {
  it.each([
    ['cd app && go test ./... 2>&1 | tail', 'Go tests'],
    ['timeout 900 golangci-lint run ./app/...', 'Go lint'],
    ['TZ=UTC GOFLAGS=-count=1 go build ./...', 'Go build'],
    ['go build ./... && go test ./app', 'Go tests'],
    ['npx vitest run test/a.test.ts', 'JS tests'],
    ['pnpm --filter web test -- --run Menu', 'JS tests'],
    ['npm test', 'JS tests'],
    ['pnpm exec tsc --noEmit', 'Typecheck'],
    ['(cd apps/web && pnpm types)', 'Typecheck'],
    ['npm run lint', 'JS lint'],
    ['./node_modules/.bin/eslint src', 'JS lint'],
    ['pnpm -C apps/web install --frozen-lockfile', 'Install'],
    ['task lint', 'Lint task'],
    ['make generate', 'Other task'],
    ["cat > a.go <<'EOF'\ngo test\nEOF\ntask build", 'Build task'],
  ])('%s', (command, kind) => expect(jobKind(command)).toBe(kind))

  it.each([
    'grep -rn "go test ./..." docs',
    'cat apps/web/vitest.config.ts',
    "ssh box 'npm test'",
    "python3 - <<'EOF'\nnpm test\nEOF",
    'pnpm install && pnpm dev',
    'go test ./...; sleep 600',
    'npx vitest --watch',
    'git add -A && git commit -qm "go test" && git push',
    'gh pr checks 12 --json name',
  ])('is nothing heavy: %s', (command) => expect(jobKind(command)).toBeNull())
})

describe('jobs in transcripts', () => {
  let home = ''
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'pr-dash-jobs-'))
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  const at = (seconds: number) => new Date(TEN + seconds * SECOND).toISOString()
  const ask = (id: string, seconds: number, command: string) => ({
    type: 'assistant',
    timestamp: at(seconds),
    cwd: '/gone/.t3/worktrees/ledger/t3-1',
    message: { id: `m${id}`, model: 'opus', usage: { output_tokens: 1 }, content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] },
  })
  const answer = (id: string, seconds: number, toolUseResult: unknown = { stdout: '', interrupted: false }) => ({
    type: 'user',
    timestamp: at(seconds),
    toolUseResult,
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: '' }] },
  })
  const ended = (id: string, seconds: number) => ({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: at(seconds),
    content: `<task-notification>\n<tool-use-id>${id}</tool-use-id>\n</task-notification>`,
  })
  async function jobs(lines: object[], { file = 'projects/p/s1.jsonl', since = 0 } = {}) {
    const full = path.join(home, file)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
    const usage = await createUsageReader({ claudeHome: home, claudeFile: path.join(home, 'none'), codexHome: home, now: () => TEN }).read(since)
    return usage.jobs!.map(({ at: from, ms, kind }) => [kind, (from - TEN) / SECOND, ms / SECOND])
  }

  it('starts each command of a reply when the one before it ended', async () => {
    const lines = [ask('a', 0, 'go build ./...'), ask('b', 0, 'ls'), ask('c', 1, 'go test ./...'), answer('a', 60), answer('b', 61), answer('c', 100)]
    expect(await jobs(lines)).toEqual([
      ['Go build', 0, 60],
      ['Go tests', 61, 39],
    ])
  })

  it('times one in the background until it is said to have ended, without holding up the next', async () => {
    const background = { stdout: '', interrupted: false, backgroundTaskId: 'x' }
    const lines = [ask('a', 0, 'task build'), answer('a', 1, background), ask('b', 2, 'npm test'), answer('b', 12), ended('a', 90), ended('a', 95)]
    expect(await jobs(lines)).toEqual([
      ['JS tests', 2, 10],
      ['Build task', 0, 90],
    ])
  })

  it('counts one that failed, and leaves out the short, the refused and the unfinished', async () => {
    const lines = [
      ask('a', 0, 'npm test'),
      answer('a', 9, 'Error: Exit code 1'),
      ask('b', 10, 'npm test'),
      answer('b', 12),
      ask('c', 20, 'npm test'),
      answer('c', 80, 'User rejected tool use'),
      ask('d', 90, 'npm test'),
    ]
    expect(await jobs(lines)).toEqual([['JS tests', 0, 9]])
    expect(await jobs(lines, { since: TEN + 10 * SECOND })).toEqual([])
  })

  it('takes how long one took from Codex', async () => {
    const item = { type: 'CommandExecution', command: ['/bin/bash', '-lc', 'cargo build'], duration: { secs: 19, nanos: 500_000_000 } }
    const lines = [
      { type: 'session_meta', payload: { id: 't9', cwd: '/gone' } },
      { type: 'event_msg', timestamp: at(30), payload: { type: 'item_completed', item } },
    ]
    expect(await jobs(lines, { file: 'sessions/2026/11/30/rollout-t9.jsonl' })).toEqual([['Rust', 10.5, 19.5]])
  })
})
