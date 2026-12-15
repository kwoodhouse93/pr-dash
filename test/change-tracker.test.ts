import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChangeTracker, GATHER_MS, type PullReading, READ_BATCH, REREAD_AFTER_MS } from '../src/server/change-tracker.ts'

const V1 = '2026-12-15T12:00:00Z'
const V2 = '2026-12-15T12:01:00Z'
const ready = (updatedAt = V1): PullReading => ({ updatedAt, settled: true })
const unsettled = (updatedAt = V1): PullReading => ({ updatedAt, settled: false })

describe('change tracker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A tracker whose reads answer with `reply`, and the keys each read asked for. */
  function setup(reply: (key: string) => PullReading | undefined | Promise<PullReading | undefined>, pausedUntil?: () => number | null) {
    const reads: string[][] = []
    const tracker = createChangeTracker({
      pausedUntil,
      read: async (keys) => {
        reads.push(keys)
        const found = new Map<string, PullReading>()
        for (const key of keys) {
          const one = await reply(key)
          if (one) found.set(key, one)
        }
        return found
      },
    })
    return { tracker, reads }
  }

  it('reads changes that arrive together in one request, each pull request once', async () => {
    const { tracker, reads } = setup(() => ready())
    tracker.note({ key: 'a' })
    tracker.note({ key: 'b' })
    tracker.note({ key: 'a' })
    expect(reads).toEqual([])
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    expect(reads).toEqual([['a', 'b']])
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads).toHaveLength(1)
  })

  it('is not put off by a steady run of changes to the same pull request', async () => {
    const { tracker, reads } = setup(() => ready())
    for (let step = 0; step < 4; step += 1) {
      tracker.note({ key: 'a' })
      await vi.advanceTimersByTimeAsync(GATHER_MS / 2)
    }
    expect(reads.length).toBeGreaterThan(0)
  })

  it('splits a burst into batches', async () => {
    const { tracker, reads } = setup(() => ready())
    for (let index = 0; index < READ_BATCH + 2; index += 1) tracker.note({ key: `pr-${index}` })
    await vi.advanceTimersByTimeAsync(GATHER_MS + 1)
    expect(reads.map((keys) => keys.length)).toEqual([READ_BATCH, 2])
  })

  it('reads again, after a wait, until the read is as new as the change', async () => {
    const answers = [ready(V1), ready(V1), ready(V2)]
    const { tracker, reads } = setup(() => answers.shift())
    tracker.note({ key: 'a', atLeast: V2 })
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    expect(reads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(REREAD_AFTER_MS[0]! - 1)
    expect(reads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(REREAD_AFTER_MS[1]!)
    expect(reads).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads).toHaveLength(3)
  })

  it('does not cut the wait short when the same version is noticed again, but does for a newer one', async () => {
    const { tracker, reads } = setup(() => ready(V1))
    tracker.note({ key: 'a', atLeast: V2 })
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    tracker.note({ key: 'a', atLeast: V2 })
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    expect(reads).toHaveLength(1)
    tracker.note({ key: 'a', atLeast: '2026-12-15T12:02:00Z' })
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    expect(reads).toHaveLength(2)
  })

  it('gives up on one that never catches up, and starts afresh when it is noticed again', async () => {
    const { tracker, reads } = setup(() => unsettled())
    tracker.note({ key: 'a' })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads).toHaveLength(1 + REREAD_AFTER_MS.length)
    tracker.note({ key: 'a' })
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    expect(reads).toHaveLength(2 + REREAD_AFTER_MS.length)
  })

  it('reads again for a change that arrives during a read', async () => {
    let finish: (reading: PullReading) => void = () => undefined
    const { tracker, reads } = setup(() => (reads.length === 1 ? new Promise<PullReading>((resolve) => (finish = resolve)) : ready(V2)))
    tracker.note({ key: 'a' })
    await vi.advanceTimersByTimeAsync(GATHER_MS)
    tracker.note({ key: 'a' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toHaveLength(1)
    finish(ready(V1))
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toHaveLength(2)
  })

  it('tries again when a read fails, and leaves one that is gone', async () => {
    let failures = 1
    const { tracker, reads } = setup(() => {
      if (failures-- > 0) throw new Error('GitHub 502')
      return 'gone'
    })
    tracker.note({ key: 'a' })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads).toHaveLength(2)
  })

  it('tries again only the pull request that was left out', async () => {
    const { tracker, reads } = setup((key) => (key === 'b' && reads.length === 1 ? undefined : ready()))
    tracker.note({ key: 'a' })
    tracker.note({ key: 'b' })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads).toEqual([['a', 'b'], ['b']])
  })

  it('reads nothing while the budget is paused, then reads what waited', async () => {
    const until = Date.now() + 30 * 60_000
    const { tracker, reads } = setup(
      () => ready(),
      () => (Date.now() < until ? until : null),
    )
    tracker.note({ key: 'a' })
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1)
    expect(reads).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toEqual([['a']])
  })

  it('follows up a read made elsewhere only when it has not settled', async () => {
    const { tracker, reads } = setup(() => ready())
    tracker.took('done', ready())
    tracker.took('gone', 'gone')
    tracker.took('early', unsettled())
    await vi.advanceTimersByTimeAsync(REREAD_AFTER_MS[0]! - 1)
    expect(reads).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toEqual([['early']])
  })

  it('reads nothing once stopped', async () => {
    const { tracker, reads } = setup(() => ready())
    tracker.note({ key: 'a' })
    tracker.stop()
    tracker.note({ key: 'b' })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads).toEqual([])
  })
})
