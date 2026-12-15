import { useCallback, useEffect, useRef, useState } from 'react'
import type { QueueSnapshot } from '../shared/queue.ts'
import { api } from './api.ts'
import { onChange } from './changes.ts'

/** The merge queue, read again whenever it changes while the page is in view. `onFinished` runs when an entry that was queued is done or cancelled. */
export function useMergeQueue(onFinished: () => void) {
  const [queue, setQueue] = useState<QueueSnapshot | null>(null)
  const seenQueue = useRef(new Set<string>())
  const finished = useRef(onFinished)
  finished.current = onFinished
  // A read that says what the last one said leaves the page alone.
  const shown = useRef('')
  const adopt = useCallback((next: QueueSnapshot) => {
    const text = JSON.stringify(next)
    if (text === shown.current) return
    shown.current = text
    setQueue(next)
  }, [])

  useEffect(() => {
    let cancel = false
    const read = async () => {
      const next = await api.mergeQueue()
      if (cancel) return
      const done = new Set(next.history.filter((entry) => entry.status === 'done' || entry.status === 'cancelled').map((entry) => entry.id))
      const landed = [...seenQueue.current].some((id) => done.has(id))
      seenQueue.current = new Set(next.entries.map((entry) => entry.id))
      adopt(next)
      if (landed) finished.current()
    }
    void read().catch(() => undefined)
    const stop = onChange('queue', read)
    return () => {
      cancel = true
      stop()
    }
  }, [])
  return [queue, adopt] as const
}
