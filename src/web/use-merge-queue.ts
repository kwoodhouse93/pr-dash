import { useCallback, useEffect, useRef, useState } from 'react'
import type { QueueSnapshot } from '../shared/queue.ts'
import { api } from './api.ts'

/** While a merge is queued the queue is read every second, so its steps move as they happen. An empty queue is read less often. */
const BUSY_MS = 1_000
const IDLE_MS = 4_000

/** The merge queue, read while the page is in view. `onFinished` runs when an entry that was queued is done or cancelled. */
export function useMergeQueue(onFinished: () => void) {
  const [queue, setQueue] = useState<QueueSnapshot | null>(null)
  const seenQueue = useRef(new Set<string>())
  const finished = useRef(onFinished)
  finished.current = onFinished
  const busy = useRef(false)
  // A read that says what the last one said leaves the page alone, so an idle queue does not redraw it every few seconds.
  const shown = useRef('')
  const adopt = useCallback((next: QueueSnapshot) => {
    busy.current = next.entries.length > 0
    const text = JSON.stringify(next)
    if (text === shown.current) return
    shown.current = text
    setQueue(next)
  }, [])

  useEffect(() => {
    let cancel = false
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(tick, busy.current ? BUSY_MS : IDLE_MS)
      if (document.visibilityState !== 'visible') return
      void api
        .mergeQueue()
        .then((next) => {
          if (cancel) return
          const done = new Set(next.history.filter((entry) => entry.status === 'done' || entry.status === 'cancelled').map((entry) => entry.id))
          const landed = [...seenQueue.current].some((id) => done.has(id))
          seenQueue.current = new Set(next.entries.map((entry) => entry.id))
          adopt(next)
          if (landed) finished.current()
        })
        .catch(() => undefined)
    }
    tick()
    return () => {
      cancel = true
      window.clearTimeout(timer)
    }
  }, [])
  // A queue the page has just changed is read at the busy pace from then on.
  return [queue, adopt] as const
}
