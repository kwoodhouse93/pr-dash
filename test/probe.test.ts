import { describe, expect, it } from 'vitest'
import {
  checksLive,
  countedWorkflow,
  followTrail,
  type ListedChange,
  listedMoved,
  listFollowed,
  listFor,
  type PullState,
  rawChecks,
  type RestCheckRun,
  restartTrail,
  stateMoved,
  withChecks,
} from '../src/shared/probe.ts'
import type { Check } from '../src/shared/types.ts'
import { pullRequest } from './support/pull.ts'

const change = (number: number, minute: number, over: Partial<ListedChange> = {}): ListedChange => ({
  number,
  updatedAt: `2026-12-15T12:${String(minute).padStart(2, '0')}:00Z`,
  open: true,
  author: 'grace',
  ...over,
})
const at = (minute: number) => change(0, minute).updatedAt

describe('following a repository', () => {
  it('starts knowing nothing from before the page it first sees', () => {
    const page = [change(3, 30), change(2, 20)]
    expect(followTrail(null, page, 2)).toBeNull()
    expect(restartTrail(page)).toEqual({ seen: at(30), since: at(20) })
  })

  it('is unbroken while each page reaches past the last one seen', () => {
    expect(followTrail({ seen: at(25), since: at(5) }, [change(3, 30), change(2, 20)], 2)).toEqual({ seen: at(30), since: at(5) })
  })

  it('is broken when the page ends on the last one seen, since others may share its second', () => {
    expect(followTrail({ seen: at(20), since: at(5) }, [change(3, 30), change(2, 20)], 2)).toBeNull()
  })

  it('cannot break when the page holds every pull request', () => {
    expect(followTrail(null, [change(1, 10)], 2)).toEqual({ seen: at(10), since: '' })
    expect(followTrail(null, [], 2)).toEqual({ seen: '', since: '' })
  })

  it('covers a list read after every trail began and every repository was added', () => {
    expect(listFollowed(at(20), ['', at(10), '2026-12-15T12:20:00.000Z'])).toBe(true)
    expect(listFollowed(at(20), ['', at(21)])).toBe(false)
    expect(listFollowed(null, [''])).toBe(false)
  })
})

describe('what counts as a change', () => {
  const saved = pullRequest(1, { updatedAt: at(10), headOid: 'abc', checkCursor: { oid: 'abc', rollup: 'SUCCESS', count: 1, readAt: at(10) } })
  const state = (over: Partial<PullState> = {}): PullState => ({
    id: saved.id,
    open: true,
    updatedAt: at(10),
    headOid: 'abc',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    rollup: 'SUCCESS',
    checks: 1,
    ...over,
  })

  it('is a newer time, a close, or an open one that is not listed', () => {
    expect(listedMoved(change(1, 10), saved)).toBe(false)
    expect(listedMoved(change(1, 9), saved)).toBe(false)
    expect(listedMoved(change(1, 11), saved)).toBe(true)
    expect(listedMoved(change(1, 10, { open: false }), saved)).toBe(true)
    expect(listedMoved(change(2, 10), undefined)).toBe(true)
    expect(listedMoved(change(2, 10, { open: false }), undefined)).toBe(false)
  })

  it('puts your own on your list and the rest on Review', () => {
    expect(listFor('ada', 'ada')).toBe('mine')
    expect(listFor('grace', 'ada')).toBe('review')
    expect(listFor(null, null)).toBe('review')
  })

  it('is a difference in state that the time does not show', () => {
    expect(stateMoved(saved, state(), false)).toBeNull()
    expect(stateMoved(saved, state({ mergeStateStatus: 'BEHIND' }), false)).toBe('merge MERGEABLE BEHIND')
    expect(stateMoved(saved, state({ reviewDecision: null }), false)).toBe('review null')
    expect(stateMoved(saved, state({ open: false }), false)).toBe('closed')
    expect(stateMoved(saved, state({ rollup: 'FAILURE' }), false)).toBe('checks abc FAILURE 1')
  })

  it('is not a merge state GitHub is still working out, an older answer, or checks that are watched already', () => {
    expect(stateMoved(saved, state({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }), false)).toBeNull()
    expect(stateMoved(saved, state({ updatedAt: at(9), mergeStateStatus: 'BEHIND' }), false)).toBeNull()
    expect(stateMoved(saved, state({ rollup: 'FAILURE' }), true)).toBeNull()
  })
})

describe('checks read over REST', () => {
  const now = Date.parse(at(20))
  const run = (over: Partial<RestCheckRun> = {}): RestCheckRun => ({
    name: 'Check',
    status: 'in_progress',
    conclusion: null,
    details_url: 'https://github.com/initech/frontend/actions/runs/7/job/1',
    started_at: at(15),
    completed_at: null,
    ...over,
  })
  const names = new Map([[7, 'CI']])
  const running: Check = {
    name: 'Check',
    status: 'IN_PROGRESS',
    conclusion: null,
    required: true,
    url: null,
    workflowName: 'CI',
    workflowRunId: 7,
    startedAt: at(15),
    completedAt: null,
  }
  const pull = pullRequest(1, { checks: [running], ci: 'pending', headOid: 'abc' })

  it('come out as the full read gives them', () => {
    expect(withChecks(pull, rawChecks([run()], [], names)!, now)).toBeNull()
  })

  it('say when the last one finished', () => {
    const done = run({ status: 'completed', conclusion: 'success', completed_at: at(19) })
    const next = withChecks(pull, rawChecks([done], [], names)!, now)
    expect(next?.turned).toBe(true)
    expect(next?.pull.ci).toBe('green')
    expect(next?.pull.checks).toMatchObject([{ name: 'Check', conclusion: 'SUCCESS', required: true, workflowRunId: 7 }])
  })

  it('include statuses, which some services report instead', () => {
    const status = { context: 'terraform', state: 'pending', target_url: null, created_at: at(16) }
    const next = withChecks(pull, rawChecks([run()], [status], names)!, now)
    expect(next?.pull.checks.map((check) => check.name).sort()).toEqual(['Check', 'terraform'])
    expect(next?.turned).toBe(false)
  })

  it('wait for a full read when a workflow has no name yet', () => {
    expect(rawChecks([run()], [], new Map())).toBeNull()
  })

  it('leave out runs GitHub does not count, such as one a review comment started', () => {
    expect(countedWorkflow({ name: 'CI', event: 'pull_request' })).toBe('CI')
    expect(countedWorkflow({ name: 'Claude', event: 'pull_request_review_comment' })).toBeNull()
    const extra = run({ name: 'claude', details_url: 'https://github.com/initech/frontend/actions/runs/8/job/1' })
    const both = new Map<number, string | null>([
      [7, 'CI'],
      [8, null],
    ])
    expect(withChecks(pull, rawChecks([run(), extra], [], both)!, now)).toBeNull()
  })

  it('keep a workflow that failed to start, which REST does not mention', () => {
    const failed: Check = { ...running, name: 'Deploy — workflow startup', conclusion: 'STARTUP_FAILURE', status: 'COMPLETED', required: false }
    const before = { ...pull, checks: [running, failed] }
    expect(withChecks(before, rawChecks([run()], [], names)!, now)).toBeNull()
  })

  it('stop being watched when one has run too long to be about to finish', () => {
    expect(checksLive(pull, now)).toBe(true)
    expect(checksLive(pull, now + 60 * 60_000)).toBe(false)
  })
})
