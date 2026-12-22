import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentSession } from '../src/shared/types.ts'
import { activityNote, t3Activity, t3Doing, withActivity, type T3ActivityItem } from '../src/server/agent-activity.ts'
import { agentTask, PROGRESS_NOTES } from '../src/server/agent-tasks.ts'
import { openDatabase } from '../src/server/db.ts'
import { orcaSession } from '../src/server/orca.ts'
import { t3Session } from '../src/server/t3.ts'

function session(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    provider: 't3',
    agentId: 'thread-1',
    runId: 'run-2',
    kind: 'tour',
    prompt: null,
    status: 'running',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: '2026-12-09T10:00:00Z',
    updatedAt: '2026-12-09T10:00:00Z',
    ...patch,
  }
}

const tool = (toolName: string, input: Record<string, unknown>): T3ActivityItem => ({
  type: 'dynamic_tool',
  text: JSON.stringify({ toolName, input, output: { text: 'a long output' } }, null, 2),
})

describe('agent activity from T3 Code', () => {
  it('says what a tool call or command did', () => {
    expect(t3Doing({ type: 'command_execution', text: '$ gh pr diff 806 --repo acme/web\ndiff --git a/x b/x' })).toBe(
      'Running `gh pr diff 806 --repo acme/web`',
    )
    expect(t3Doing({ type: 'command_execution', text: '$ npm test', commandDescription: 'Run the tests' })).toBe('Run the tests')
    expect(t3Doing(tool('Read', { file_path: '/repo/src/server/t3.ts', limit: 40 }))).toBe('Reading t3.ts')
    expect(t3Doing(tool('Edit', { file_path: '/repo/src/web/tour.tsx' }))).toBe('Editing tour.tsx')
    expect(t3Doing(tool('Grep', { pattern: 'sessionActive' }))).toBe('Searching for `sessionActive`')
    expect(t3Doing(tool('mcp__t3-code__pull_request_read', { number: 31 }))).toBe('Using pull request read')
    expect(t3Doing({ type: 'reasoning', text: 'Weighing it up' })).toBe('Thinking')
  })

  it('skips housekeeping and items that are not the agent at work', () => {
    expect(t3Doing(tool('ToolSearch', { query: 'select:Read' }))).toBeNull()
    expect(t3Doing({ type: 'checkpoint', text: '[]' })).toBeNull()
    expect(t3Doing({ type: 'user_message', text: 'Fix it' })).toBeNull()
  })

  it('reads a tool call whose text was cut short', () => {
    const cut = '{\n  "toolName": "Read",\n  "input": {\n    "file_path": "/repo/src/server/agent-watch.ts",\n    "lim'
    expect(t3Doing({ type: 'dynamic_tool', text: cut })).toBe('Reading agent-watch.ts')
  })

  it('takes the newest note in the run, and what the agent has done since', () => {
    const items: T3ActivityItem[] = [
      { position: 1, runId: 'run-1', type: 'assistant_message', text: 'An earlier run said this.' },
      { position: 5, runId: 'run-2', type: 'assistant_message', text: '**Reading the diff** first.\n\nMore detail.' },
      { position: 6, runId: 'run-2', ...tool('Read', { file_path: '/repo/src/old.ts' }) },
      { position: 7, runId: 'run-2', type: 'command_execution', text: '$ npm test' },
      { position: 8, runId: 'run-2', type: 'checkpoint', text: '[]' },
    ]
    expect(t3Activity(items, 'run-2')).toEqual({ note: 'Reading the diff first.', doing: 'Running `npm test`' })
  })

  it('says nothing is being done when the newest item is the note', () => {
    const items: T3ActivityItem[] = [
      { position: 1, runId: 'run-2', type: 'command_execution', text: '$ npm test' },
      { position: 2, runId: 'run-2', type: 'assistant_message', text: 'Tests pass. Writing the tour.' },
    ]
    expect(t3Activity(items, 'run-2')).toEqual({ note: 'Tests pass. Writing the tour.', doing: null })
  })

  it('shows the newest message of a running thread as its note, and clears it when the thread stops', () => {
    const running = t3Session(session(), {
      thread: { status: 'running', latestRunId: 'run-2', activeRunId: 'run-2' },
      messages: [{ role: 'assistant', runId: 'run-2', text: 'Checking how sessions are saved.' }],
    })
    expect(running.activity).toEqual({ note: 'Checking how sessions are saved.', doing: null })
    expect(running.result).toBeNull()

    const done = t3Session(running, {
      thread: { status: 'completed', latestRunId: 'run-2' },
      messages: [{ role: 'assistant', runId: 'run-2', text: 'Here is the tour.' }],
    })
    expect(done).toMatchObject({ status: 'finished', result: 'Here is the tour.', activity: null })
  })
})

describe('agent activity elsewhere', () => {
  it('shows a running Orca agent its newest message as a note', () => {
    const read = { state: 'working', entries: [{ kind: 'message', role: 'assistant', text: 'Looking at the checks.' }, { kind: 'tool' }] }
    expect(orcaSession(session({ provider: 'orca' }), read, '2026-12-09T10:01:00Z').activity).toEqual({ note: 'Looking at the checks.', doing: null })
    expect(orcaSession(session({ provider: 'orca' }), { ...read, state: 'blocked' }, '2026-12-09T10:01:00Z').activity).toBeUndefined()
  })

  it('keeps a note to one short line', () => {
    expect(activityNote('')).toBeNull()
    expect(activityNote('x'.repeat(300))).toHaveLength(200)
  })

  it('drops activity that says nothing, and any left on a session that stopped', () => {
    expect(withActivity(session(), { note: null, doing: null }).activity).toBeNull()
    expect(withActivity(session({ status: 'finished', activity: { note: 'Old', doing: null } }), { note: 'New', doing: null }).activity).toBeNull()
  })

  it('asks every agent for notes as it goes', () => {
    const pr = { number: 7, repo: 'acme/web', headRef: 'feat', linearIssues: [] } as never
    expect(agentTask(pr, { kind: 'tour' }).prompt.endsWith(PROGRESS_NOTES)).toBe(true)
    expect(agentTask(pr, { kind: 'prompt', prompt: 'Rename it' }).prompt).toContain(PROGRESS_NOTES)
  })

  it('keeps activity with the session it was saved on', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-activity-')), 'dash.sqlite'))
    db.saveAgentSession('acme/web#7', session({ activity: { note: 'Reading the diff.', doing: 'Running `gh pr diff 7`' } }))
    expect(db.agentSessions()[0]!.session.activity).toEqual({ note: 'Reading the diff.', doing: 'Running `gh pr diff 7`' })
  })
})
