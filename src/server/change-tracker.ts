/**
 * Turns "this pull request may have changed" into as few GitHub reads as will show the change.
 *
 * Whatever notices a change only calls `note`. The rules for what happens next are all here:
 * - Notes about the same pull request join, and changes that arrive close together are read in one request.
 * - A read can trail what was noticed, or come back before GitHub has worked out the merge state. It is read
 *   again, waiting longer each time, and then left for the next list refresh.
 * - A note that arrives during a read is not answered by that read.
 * - Nothing is read while the GitHub budget is paused. The notes wait, and no tries are used up.
 */

export type PullChange = {
  key: string
  /** The pull request's `updatedAt` where the change was noticed. A read older than this has not caught up. */
  atLeast?: string
}

/** What a read found. `settled` is false when GitHub has more to work out, so a later read will differ. */
export type PullReading = { updatedAt: string; settled: boolean } | 'gone'

/** How long a change waits for others to join it. */
export const GATHER_MS = 250
export const READ_BATCH = 5
/** The wait before each further read of a pull request that has not caught up. */
export const REREAD_AFTER_MS = [2_000, 5_000, 10_000, 20_000, 40_000]

type Waiting = { key: string; atLeast: string; due: number; tries: number }

export type ChangeTracker = {
  note(change: PullChange): void
  /** Reports a read made elsewhere, so one that has not caught up is followed up here. */
  took(key: string, reading: PullReading): void
  stop(): void
}

export function createChangeTracker(options: {
  /** Reads these pull requests and saves what it finds. One left out of the answer could not be read. */
  read: (keys: string[]) => Promise<Map<string, PullReading>>
  /** When reads may start again, or null when they may run now. */
  pausedUntil?: () => number | null
}): ChangeTracker {
  const waiting = new Map<string, Waiting>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading = false
  let stopped = false

  function wake() {
    clearTimeout(timer)
    if (stopped || reading || waiting.size === 0) return
    const first = Math.min(...[...waiting.values()].map((item) => item.due))
    const at = Math.max(first, options.pausedUntil?.() ?? 0)
    timer = setTimeout(() => void readDue(), Math.max(0, at - Date.now()))
  }

  function note({ key, atLeast = '' }: PullChange) {
    const known = waiting.get(key)
    // The same version noticed twice is one change, and must not cut short the wait before the next try.
    if (known && atLeast && atLeast <= known.atLeast) return
    const due = Date.now() + GATHER_MS
    waiting.set(key, {
      key,
      atLeast: known && known.atLeast > atLeast ? known.atLeast : atLeast,
      due: known ? Math.min(known.due, due) : due,
      tries: 0,
    })
    wake()
  }

  function again(item: Waiting) {
    const wait = REREAD_AFTER_MS[item.tries]
    if (wait === undefined) return
    const newer = waiting.get(item.key)
    if (newer) {
      // Noted again meanwhile. That note is read soon anyway, and has to satisfy both.
      if (item.atLeast > newer.atLeast) newer.atLeast = item.atLeast
      return
    }
    waiting.set(item.key, { ...item, due: Date.now() + wait, tries: item.tries + 1 })
  }

  function answer(item: Waiting, found: PullReading | undefined) {
    if (found === 'gone') return
    if (!found?.settled || found.updatedAt < item.atLeast) again(item)
  }

  async function readDue() {
    if ((options.pausedUntil?.() ?? 0) > Date.now()) return wake()
    const now = Date.now()
    const batch = [...waiting.values()]
      .filter((item) => item.due <= now)
      .sort((left, right) => left.due - right.due)
      .slice(0, READ_BATCH)
    if (batch.length === 0) return wake()
    for (const item of batch) waiting.delete(item.key)
    reading = true
    let found = new Map<string, PullReading>()
    try {
      found = await options.read(batch.map((item) => item.key))
    } catch {
      // None of them were read, so each is tried again.
    } finally {
      reading = false
    }
    for (const item of batch) answer(item, found.get(item.key))
    wake()
  }

  return {
    note,
    took(key, found) {
      answer({ key, atLeast: '', due: 0, tries: 0 }, found)
      wake()
    },
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
