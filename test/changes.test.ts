// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hearing, onChange } from '../src/web/changes.ts'
import { notificationsOf, setNotifications } from '../src/web/notifications.ts'
import { FakeLocks } from './support/locks.ts'
import { FakeEventSource } from './support/event-source.ts'

describe('hearing about changes', () => {
  let stops: (() => void)[] = []
  let visibility = 'visible'

  function show(state: 'visible' | 'hidden') {
    visibility = state
    document.dispatchEvent(new Event('visibilitychange'))
  }

  function reader(kind: 'snapshot' | 'queue', read = vi.fn(async () => undefined as unknown)) {
    stops.push(onChange(kind, read))
    return read
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeEventSource)
    FakeEventSource.made = []
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState)
  })

  afterEach(() => {
    for (const stop of stops) stop()
    stops = []
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('reads only what changed, and nothing while nothing does', async () => {
    const snapshot = reader('snapshot')
    const queue = reader('queue')
    FakeEventSource.last.say({ snapshot: 'a', queue: 'a' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect([snapshot.mock.calls.length, queue.mock.calls.length]).toEqual([1, 1])
    FakeEventSource.last.say({ snapshot: 'b', queue: 'a' })
    expect([snapshot.mock.calls.length, queue.mock.calls.length]).toEqual([2, 1])
    expect(FakeEventSource.made).toHaveLength(1)
  })

  it('reads once more after a read that changes arrived during', async () => {
    const waiting: (() => void)[] = []
    const read = reader(
      'snapshot',
      vi.fn(() => new Promise<unknown>((resolve) => waiting.push(() => resolve(null)))),
    )
    for (const snapshot of ['a', 'b', 'c']) FakeEventSource.last.say({ snapshot, queue: '' })
    expect(read).toHaveBeenCalledTimes(1)
    waiting[0]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(2)
    waiting[1]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('reads every few seconds while the server does not answer, and connects again after an error', async () => {
    const read = reader('snapshot')
    FakeEventSource.last.close()
    await vi.advanceTimersByTimeAsync(8_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(FakeEventSource.made).toHaveLength(2)
    FakeEventSource.last.say({ snapshot: 'a', queue: '' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('tries a read that failed again', async () => {
    const read = reader('snapshot', vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null))
    FakeEventSource.last.say({ snapshot: 'a', queue: '' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('lets its connection go while out of view, and reads on coming back', async () => {
    const read = reader('snapshot')
    FakeEventSource.last.say({ snapshot: 'a', queue: '' })
    const first = FakeEventSource.last
    show('hidden')
    expect(first.readyState).toBe(FakeEventSource.CLOSED)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(1)
    show('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeEventSource.made).toHaveLength(2)
    expect(read).toHaveBeenCalledTimes(2)
  })

  describe('with desktop notifications allowed', () => {
    let locks: FakeLocks

    beforeEach(() => {
      locks = new FakeLocks()
      vi.stubGlobal('navigator', { locks })
      vi.stubGlobal('Notification', { permission: 'granted' })
      setNotifications(notificationsOf(null))
    })

    it('keeps listening while out of view, and does not read again on coming back', async () => {
      const read = reader('snapshot')
      FakeEventSource.last.say({ snapshot: 'a', queue: '' })
      show('hidden')
      await vi.advanceTimersByTimeAsync(0)
      expect(hearing()).toBe(true)
      FakeEventSource.last.say({ snapshot: 'b', queue: '' })
      expect(read).toHaveBeenCalledTimes(2)
      show('visible')
      await vi.advanceTimersByTimeAsync(0)
      expect(read).toHaveBeenCalledTimes(2)
      expect(locks.held).toEqual([])
    })

    it('leaves it to another tab that is already listening, and takes over when that one stops', async () => {
      const other = new AbortController()
      void locks.request('pr-dash:behind', { mode: 'exclusive' }, () => new Promise<void>((resolve) => other.signal.addEventListener('abort', () => resolve())))
      reader('snapshot')
      const first = FakeEventSource.last
      show('hidden')
      await vi.advanceTimersByTimeAsync(0)
      expect(first.readyState).toBe(FakeEventSource.CLOSED)
      expect(hearing()).toBe(false)
      expect(FakeEventSource.made).toHaveLength(1)
      other.abort()
      await vi.advanceTimersByTimeAsync(0)
      expect(hearing()).toBe(true)
      expect(FakeEventSource.made).toHaveLength(2)
    })

    it('does not listen out of view once every unprompted one is off', async () => {
      const off = Object.fromEntries(Object.keys(notificationsOf(null)).map((kind) => [kind, false]))
      setNotifications(notificationsOf({ ...off, confirmationsDesktop: true }))
      reader('snapshot')
      show('hidden')
      await vi.advanceTimersByTimeAsync(0)
      expect(hearing()).toBe(false)
      setNotifications(notificationsOf(null))
    })
  })
})
