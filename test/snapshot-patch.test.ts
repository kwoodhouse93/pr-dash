import { describe, expect, it } from 'vitest'
import { applyPatch, diffSnapshot } from '../src/shared/snapshot-patch.ts'
import type { Snapshot } from '../src/shared/types.ts'
import { pullRequest } from './support/pull.ts'

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  viewer: 'ada',
  syncedAt: null,
  mineSyncedAt: null,
  reviewSyncedAt: null,
  repos: ['initech/frontend'],
  pullRequests: [pullRequest(1), pullRequest(2), pullRequest(3)],
  reviewPullRequests: [pullRequest(8, { author: 'grace' })],
  departed: [],
  initiatives: [],
  linearConfigured: false,
  warning: null,
  ...over,
})

describe('snapshot patches', () => {
  /** The patch, having checked that it leads from one to the other after being sent as JSON. */
  function patch(before: Snapshot, after: Snapshot) {
    const made = diffSnapshot('"a"', before, after)
    expect(applyPatch(before, JSON.parse(JSON.stringify(made)))).toEqual(after)
    return made
  }

  it('holds only the pull request that changed', () => {
    const changed = pullRequest(2, { title: 'Renamed' })
    expect(patch(snapshot(), snapshot({ pullRequests: [pullRequest(1), changed, pullRequest(3)] }))).toEqual({
      base: '"a"',
      fields: {},
      lists: { pullRequests: { changed: [changed] } },
    })
  })

  it('follows one that joins, leaves or moves', () => {
    const [one, two, three, four] = [pullRequest(1), pullRequest(2), pullRequest(3), pullRequest(4)]
    expect(patch(snapshot(), snapshot({ pullRequests: [one, two, three, four] })).lists.pullRequests?.changed).toEqual([four])
    expect(patch(snapshot(), snapshot({ pullRequests: [one, three] })).lists.pullRequests?.changed).toEqual([])
    expect(patch(snapshot(), snapshot({ pullRequests: [three, one, two] })).lists.pullRequests?.changed).toEqual([])
    patch(snapshot(), snapshot({ pullRequests: [], reviewPullRequests: [two] }))
  })

  it('holds the other things that changed, including one that became nothing', () => {
    const before = snapshot({ warning: 'GitHub is down' })
    expect(patch(before, snapshot({ live: ['mine'] }))).toEqual({ base: '"a"', fields: { live: ['mine'], warning: null }, lists: {} })
  })

  it('leaves what did not change as the same objects', () => {
    const before = snapshot()
    const after = applyPatch(before, diffSnapshot('"a"', before, snapshot({ pullRequests: [pullRequest(1), pullRequest(2), pullRequest(3, { title: 'x' })] })))
    expect(after.pullRequests[0]).toBe(before.pullRequests[0])
    expect(after.reviewPullRequests).toBe(before.reviewPullRequests)
  })
})
