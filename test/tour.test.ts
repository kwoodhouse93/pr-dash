import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentTask } from '../src/server/agent-tasks.ts'
import { openDatabase } from '../src/server/db.ts'
import { agentBlocker, parseAgentRequest } from '../src/shared/agents.ts'
import type { PullDiff } from '../src/shared/diff.ts'
import { fitTour, readTour, tourState, withoutTour } from '../src/shared/tour.ts'
import type { AgentSession } from '../src/shared/types.ts'
import { pullRequest } from './support/pull.ts'

const SHA = 'a'.repeat(40)

function answer(tour: unknown, before = 'Read the diff.'): string {
  return `${before}\n\n\`\`\`pr-dash-tour\n${JSON.stringify(tour)}\n\`\`\``
}

const TOUR = {
  headSha: SHA,
  summary: 'Moves the check to the server.',
  files: [
    { path: 'src/check.ts', what: 'Where a guest is turned away.', skim: false },
    { path: 'package-lock.json', what: 'Lockfile.', skim: true },
  ],
  steps: [
    { path: 'src/check.ts', side: 'RIGHT', startLine: 2, line: 3, title: 'The email is checked', body: 'It is **lower-cased** first.' },
    { path: 'src/check.ts', side: 'LEFT', startLine: null, line: 2, title: 'The old rule goes', body: '' },
  ],
}

const DIFF: PullDiff = {
  headSha: SHA,
  description: '',
  filesTruncated: false,
  files: [
    { path: 'package-lock.json', previousPath: null, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' },
    { path: 'src/check.ts', previousPath: null, status: 'modified', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n keep\n-old\n+one\n+two' },
    { path: 'src/routes.ts', previousPath: null, status: 'modified', additions: 1, deletions: 0, patch: '@@ -4,0 +5 @@\n+call()' },
  ],
}

function tourSession(over: Partial<AgentSession>): AgentSession {
  return {
    provider: 't3',
    agentId: 'tour-1',
    runId: 'run-1',
    kind: 'tour',
    prompt: null,
    status: 'finished',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: '2026-12-09T10:00:00Z',
    updatedAt: '2026-12-09T10:05:00Z',
    ...over,
  }
}

describe('reading a tour from an agent', () => {
  it('reads the last tour block in the answer', () => {
    const tour = readTour(`${answer({ ...TOUR, summary: 'A draft.' })}\n\nOn second thought:\n${answer(TOUR, '')}`)
    expect(tour?.summary).toBe('Moves the check to the server.')
    expect(tour?.headSha).toBe(SHA)
    expect(tour?.steps.map((step) => [step.side, step.startLine, step.line])).toEqual([
      ['RIGHT', 2, 3],
      ['LEFT', null, 2],
    ])
    expect(tour?.files[1]).toEqual({ path: 'package-lock.json', what: 'Lockfile.', skim: true })
  })

  it('has no tour without a block, JSON or a summary, and no commit when it names a branch', () => {
    expect(readTour(null)).toBeNull()
    expect(readTour('All done.')).toBeNull()
    expect(readTour('```pr-dash-tour\n{ not json\n```')).toBeNull()
    expect(readTour(answer({ ...TOUR, summary: '  ' }))).toBeNull()
    expect(readTour(answer({ ...TOUR, headSha: 'main' }))?.headSha).toBeNull()
  })

  it('drops steps it cannot place, and a start that is not before the end', () => {
    const tour = readTour(
      answer({
        ...TOUR,
        steps: [
          { path: 'a.ts', side: 'MIDDLE', line: 1, title: 'Bad side' },
          { path: 'a.ts', side: 'RIGHT', line: 0, title: 'No line' },
          { path: 'a.ts', side: 'RIGHT', line: 4, title: '' },
          { path: 'a.ts', side: 'RIGHT', startLine: 9, line: 4, title: 'Backwards' },
        ],
      }),
    )
    expect(tour?.steps).toEqual([{ path: 'a.ts', side: 'RIGHT', startLine: null, line: 4, title: 'Backwards', body: '' }])
  })

  it('leaves what the agent wrote around the tour as its reply', () => {
    expect(withoutTour(answer(TOUR))).toBe('Read the diff.')
    expect(withoutTour(answer(TOUR, ''))).toBeNull()
    expect(withoutTour('I could not read the diff.')).toBe('I could not read the diff.')
  })
})

describe('laying a tour over the diff', () => {
  it('orders files as the tour reads them, then any it left out, then the ones to skim, and keeps steps whose lines are in the diff', () => {
    const tour = readTour(answer({ ...TOUR, steps: [...TOUR.steps, { path: 'src/check.ts', side: 'RIGHT', line: 40, title: 'Gone' }] }))!
    const view = fitTour(tour, DIFF)
    expect(view.order.map((stop) => [stop.file.path, stop.skim, stop.what])).toEqual([
      ['src/check.ts', false, 'Where a guest is turned away.'],
      ['src/routes.ts', false, null],
      ['package-lock.json', true, 'Lockfile.'],
    ])
    expect(view.steps.map((step) => [step.id, step.number, step.title])).toEqual([
      ['step-1', 1, 'The email is checked'],
      ['step-2', 2, 'The old rule goes'],
    ])
    expect(view.stale).toBe(false)
  })

  it('drops a step whose lines cross into another hunk, and says when the branch has moved', () => {
    const files = [{ ...DIFF.files[1]!, patch: '@@ -1 +1 @@\n-old\n+one\n@@ -9 +9 @@\n-x\n+two' }]
    const tour = readTour(answer({ ...TOUR, steps: [{ path: 'src/check.ts', side: 'RIGHT', startLine: 1, line: 9, title: 'Across' }] }))!
    const view = fitTour(tour, { ...DIFF, headSha: 'b'.repeat(40), files })
    expect(view.steps).toEqual([])
    expect(view.stale).toBe(true)
  })
})

describe('where a tour stands', () => {
  const meta = { agentId: 'tour-1', writtenAt: '2026-12-09T10:05:00Z' }

  it('is ready once a tour is stored, and notes a newer one being written', () => {
    expect(tourState([], null)).toEqual({ kind: 'none' })
    const running = tourSession({ agentId: 'tour-2', status: 'running' })
    expect(tourState([running], null)).toEqual({ kind: 'running', session: running })
    expect(tourState([running], meta)).toEqual({ kind: 'ready', meta, running })
    expect(tourState([tourSession({ kind: 'ci', status: 'running' })], meta)).toEqual({ kind: 'ready', meta, running: null })
  })

  it('says why there is no tour when the agent ended without one', () => {
    expect(tourState([tourSession({ result: 'Done.' })], null)).toMatchObject({ kind: 'failed', reason: 'The agent finished without writing a tour.' })
    expect(tourState([tourSession({ status: 'cancelled' })], null)).toMatchObject({ kind: 'failed', reason: 'The agent stopped before the tour was done.' })
  })
})

describe('keeping a tour', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('stores the tour apart from the snapshot, and keeps it through a follow-up that writes none', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-tour-'))
    const db = openDatabase(path.join(dir, 'dash.sqlite'))
    db.watchRepo('acme/app')
    const pr = { ...pullRequest(5), key: 'acme/app#5', repo: 'acme/app', repoName: 'app', number: 5 }
    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-12-09T10:00:00Z', pullRequests: [pr], reviewPullRequests: [], linearConfigured: false, warning: null })

    db.saveAgentSession(pr.key, tourSession({ status: 'running' }))
    expect(db.tour(pr.key)).toBeNull()
    db.saveAgentSession(pr.key, tourSession({ result: answer(TOUR) }))
    expect(db.tour(pr.key)?.summary).toBe('Moves the check to the server.')
    const read = () => db.snapshot().pullRequests.find((item) => item.key === pr.key)
    expect(read()?.tour).toEqual({ agentId: 'tour-1', writtenAt: '2026-12-09T10:05:00Z' })
    expect(read()?.agentSessions?.[0]?.result).toBe('Read the diff.')

    // A follow-up message to the same agent ends without a tour block.
    db.saveAgentSession(pr.key, tourSession({ result: 'Yes, that is safe.', updatedAt: '2026-12-09T11:00:00Z' }))
    expect(db.tour(pr.key)?.summary).toBe('Moves the check to the server.')
    expect(read()?.tour?.writtenAt).toBe('2026-12-09T10:05:00Z')
  })
})

describe('asking an agent for a tour', () => {
  const pr = pullRequest(7)

  it('is a kind of agent that runs once at a time and stays on the review page', () => {
    expect(parseAgentRequest({ kind: 'tour' })).toEqual({ kind: 'tour' })
    expect(agentBlocker(pr, { kind: 'tour' })).toBeNull()
    expect(agentBlocker({ ...pr, agentSessions: [tourSession({ status: 'running' })] }, { kind: 'tour' })).toBe(
      'An agent is already writing a tour of this pull request.',
    )
  })

  it('asks for a read-only tour in the block the dashboard reads', () => {
    const task = agentTask(pr, { kind: 'tour' })
    expect(task.name).toBe('Code tour of #7')
    expect(task.prompt).toContain('Only read. Do not change files, commit, push')
    expect(task.prompt).toContain('gh pr diff 7 --repo initech/frontend')
    expect(task.prompt).toContain('```pr-dash-tour\n{')
    expect(task.prompt).not.toContain('push any commits')
  })
})
