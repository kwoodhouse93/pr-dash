import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { approvalNeedLabel, approvalsNeeded, gateCheckNames, withApprovalChecks, withoutApprovalChecks } from '../src/shared/approval.ts'
import { reuseChecks } from '../src/shared/freshness.ts'
import { canSquashMerge, unapprovedMergeBlock } from '../src/shared/merge.ts'
import { interpretWait, type LivePull } from '../src/shared/queue.ts'
import { reviewBypassBlock } from '../src/shared/rules.ts'
import { DEFAULT_FILTERS, type Check, type PullRequest } from '../src/shared/types.ts'
import { prMatches } from '../src/shared/view.ts'
import { openDatabase } from '../src/server/db.ts'
import { pullRequest } from './support/pull.ts'

const REVIEW = 'Engineering review'

function check(name: string, conclusion: string | null, required = true): Check {
  return {
    name,
    conclusion,
    status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
    required,
    url: null,
    workflowName: null,
    workflowRunId: null,
    startedAt: '2026-12-01T12:00:00Z',
    completedAt: conclusion ? '2026-12-01T12:05:00Z' : null,
  }
}

/** A pull request whose CI passed and whose Engineering review check is still waiting, as GitHub stores it. */
function stored(over: Partial<PullRequest> = {}): PullRequest {
  const checks = [check('lint', 'SUCCESS'), check('test', 'SUCCESS'), check(REVIEW, null)]
  return {
    ...pullRequest(1),
    baseRef: 'main',
    defaultBranch: 'main',
    squashMergeAllowed: true,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BLOCKED',
    reviewDecision: null,
    mergeMark: 'none',
    mergeDetail: 'No review requirement applies to this pull request.',
    reviewers: [],
    requiredApprovals: 0,
    requiredCheckNames: ['lint', 'test', REVIEW],
    checks,
    ci: 'pending',
    ...over,
  }
}

describe('approval checks', () => {
  it('says a person still has to review once an approval check fails, not while it runs or on a draft', () => {
    const failed = withApprovalChecks(stored({ checks: [check('lint', 'SUCCESS'), check(REVIEW, 'FAILURE')] }), [REVIEW])
    const running = withApprovalChecks(stored(), [REVIEW])
    const passed = withApprovalChecks(stored({ checks: [check(REVIEW, 'SUCCESS')] }), [REVIEW])
    const draft = withApprovalChecks(stored({ isDraft: true, checks: [check(REVIEW, 'FAILURE')] }), [REVIEW])
    expect(approvalsNeeded(failed).map((item) => item.name)).toEqual([REVIEW])
    expect([running, passed, draft].map((pr) => approvalsNeeded(pr).length)).toEqual([0, 0, 0])
    expect(approvalNeedLabel(approvalsNeeded(failed))).toBe('Needs Engineering review')

    const filters = { ...DEFAULT_FILTERS, approvalNeeded: true }
    expect([failed, running, passed, draft].map((pr) => prMatches(pr, filters, new Map()))).toEqual([true, false, false, false])
  })

  it('moves an approval check out of CI and into the review mark', () => {
    const pr = withApprovalChecks(stored(), [REVIEW])
    expect(pr.checks.map((item) => item.name)).toEqual(['lint', 'test'])
    expect(pr.ci).toBe('green')
    expect(pr.approvalChecks?.map((item) => item.name)).toEqual([REVIEW])
    expect(pr.mergeMark).toBe('unmet')
    expect(pr.mergeDetail).toBe('Waiting on Engineering review.')
    expect(gateCheckNames(pr)).toEqual(['lint', 'test'])
    expect(pr.requiredCheckNames).toEqual(['lint', 'test', REVIEW])
  })

  it('marks the review met once the approval check passes', () => {
    const pr = withApprovalChecks(stored({ checks: [check('lint', 'SUCCESS'), check(REVIEW, 'SUCCESS')] }), [REVIEW])
    expect(pr.mergeMark).toBe('met')
  })

  it('changes nothing for a repository without approval checks', () => {
    const pr = stored()
    expect(withApprovalChecks(pr, [])).toBe(pr)
  })

  it('undoes the split, so a saved pull request does not depend on the setting', () => {
    const original = stored()
    const undone = withoutApprovalChecks(withApprovalChecks(original, [REVIEW]))
    expect(undone.checks.map((item) => item.name).sort()).toEqual(['Engineering review', 'lint', 'test'])
    expect(undone.ci).toBe('pending')
    expect(undone.mergeMark).toBe('none')
    expect(undone).not.toHaveProperty('approvalChecks')
    expect(undone).not.toHaveProperty('approvalCheckNames')
  })

  it('counts a skipped approval check as passed, and keeps it through a save', () => {
    const PROBATION = 'Probation'
    const pr = withApprovalChecks(stored({ checks: [check('lint', 'SUCCESS'), check(REVIEW, 'FAILURE'), check(PROBATION, 'SKIPPED')] }), [REVIEW, PROBATION])
    expect(pr.approvalChecks?.map((item) => item.name)).toEqual([REVIEW, PROBATION])
    expect(approvalsNeeded(pr).map((item) => item.name)).toEqual([REVIEW])
    expect(pr.mergeDetail).toBe('Waiting on Engineering review.')
    const saved = withoutApprovalChecks(pr)
    expect(saved.checks.map((item) => item.name)).toContain(PROBATION)
  })

  it('keeps approval checks when a refresh reuses the stored checks', () => {
    const kept = reuseChecks(withApprovalChecks(stored(), [REVIEW]), ['lint', 'test', REVIEW])
    expect(kept.checks.map((item) => item.name).sort()).toEqual(['Engineering review', 'lint', 'test'])
  })

  it('offers merge without approval when the approval check is all that is missing', () => {
    // Without the setting, the waiting check is CI, not a missing approval.
    expect(unapprovedMergeBlock(stored())).toMatch(/not waiting on an approval/)
    expect(unapprovedMergeBlock(withApprovalChecks(stored(), [REVIEW]))).toBeNull()
    const failing = stored({ checks: [check('lint', 'FAILURE'), check('test', 'SUCCESS'), check(REVIEW, null)] })
    expect(unapprovedMergeBlock(withApprovalChecks(failing, [REVIEW]))).toMatch(/failing: lint/)
    const skipped = stored({ checks: [check('lint', 'SUCCESS'), check('test', 'SKIPPED'), check(REVIEW, 'FAILURE')] })
    expect(unapprovedMergeBlock(withApprovalChecks(skipped, [REVIEW]))).toBeNull()
    const unreported = stored({ checks: [check('lint', 'SUCCESS'), check(REVIEW, 'FAILURE')] })
    expect(unapprovedMergeBlock(withApprovalChecks(unreported, [REVIEW]))).toMatch(/waiting on required checks: test/)
    const approved = stored({ checks: [check('lint', 'SUCCESS'), check(REVIEW, 'SUCCESS')] })
    expect(unapprovedMergeBlock(withApprovalChecks(approved, [REVIEW]))).toMatch(/not waiting on an approval/)
  })

  it('does not let an ordinary merge past a waiting approval check', () => {
    expect(canSquashMerge(withApprovalChecks(stored(), [REVIEW]))).toBe(false)
  })
})

describe('approval checks in the merge queue', () => {
  const live = (over: Partial<LivePull> = {}): LivePull => ({
    number: 4,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BLOCKED',
    reviewDecision: null,
    baseRef: 'main',
    headRef: 'feature',
    headOid: 'a'.repeat(40),
    behindBy: 0,
    unresolvedCount: 0,
    threadsTruncated: false,
    committedAt: null,
    reviewers: [],
    changesRequested: false,
    checks: [check('lint', 'SUCCESS')],
    approvalChecks: [check(REVIEW, 'FAILURE')],
    ...over,
  })

  it('merges past the approval check only for an entry queued without approval', () => {
    expect(interpretWait(live(), 'main', ['lint'], { requiredApprovals: 0 }).action).toBe('ready')
    expect(interpretWait(live(), 'main', ['lint'])).toEqual({ action: 'wait', reason: 'Waiting on Engineering review for #4.' })
  })

  it('still holds an entry queued without approval for its other checks', () => {
    expect(interpretWait(live({ checks: [check('lint', null)] }), 'main', ['lint'], { requiredApprovals: 0 }).action).toBe('wait')
    expect(interpretWait(live({ checks: [check('lint', 'FAILURE')] }), 'main', ['lint'], { requiredApprovals: 0 }).action).toBe('fail')
  })

  it('does not wait on a required check that was skipped', () => {
    expect(interpretWait(live({ checks: [check('lint', 'SKIPPED')] }), 'main', ['lint'], { requiredApprovals: 0 }).action).toBe('ready')
  })
})

describe('bypassing an approval check', () => {
  const ruleset = (bypass: string, contexts: string[]) => ({
    name: 'engineering review',
    enforcement: 'active',
    current_user_can_bypass: bypass,
    rules: [{ type: 'required_status_checks', parameters: { required_status_checks: contexts.map((context) => ({ context })) } }],
  })

  it('counts a ruleset that requires an approval check as a review rule', () => {
    expect(reviewBypassBlock([ruleset('always', [REVIEW])], [REVIEW])).toBeNull()
    expect(reviewBypassBlock([ruleset('never', [REVIEW])], [REVIEW])).toMatch(/not allowed to bypass the ruleset "engineering review"/)
    expect(reviewBypassBlock([ruleset('always', [REVIEW])], [])).toMatch(/nothing to bypass/)
  })

  it('does not need to bypass a ruleset whose approval check passed', () => {
    const probation = { ...ruleset('never', ['Probation']), name: 'probation' }
    // Probation passed, so only Engineering review is waiting.
    expect(reviewBypassBlock([ruleset('always', [REVIEW]), probation], [REVIEW])).toBeNull()
    expect(reviewBypassBlock([ruleset('always', [REVIEW]), probation], [REVIEW, 'Probation'])).toMatch(/not allowed to bypass the ruleset "probation"/)
  })

  it('does not need to bypass a separate CI ruleset', () => {
    expect(reviewBypassBlock([ruleset('always', [REVIEW]), ruleset('never', ['lint', 'test'])], [REVIEW])).toBeNull()
  })
})

describe('stored approval checks', () => {
  it('applies a repository setting when the snapshot is read, and saves the pull request unchanged', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-approval-')), 'db.sqlite'))
    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-12-01T12:00:00Z', pullRequests: [stored()], linearConfigured: false, warning: null })
    expect(db.snapshot().pullRequests[0]!.ci).toBe('pending')

    db.setApprovalChecks('initech/frontend', [REVIEW])
    const read = db.snapshot()
    expect(read.approvalChecks).toEqual({ 'initech/frontend': [REVIEW] })
    expect(read.pullRequests[0]!.ci).toBe('green')

    // Saving what was read, as a sync or the merge queue does, keeps the approval check.
    db.saveSnapshot({ viewer: 'ada', syncedAt: '2026-12-01T12:01:00Z', pullRequests: read.pullRequests, linearConfigured: false, warning: null })
    db.setApprovalChecks('initech/frontend', [])
    const cleared = db.snapshot()
    expect(cleared.pullRequests[0]!.checks.map((item) => item.name)).toContain(REVIEW)
    expect(cleared.pullRequests[0]!.ci).toBe('pending')
    expect(cleared.approvalChecks).toEqual({})
  })
})
