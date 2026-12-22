import { inSight } from './desktop-window.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ShipRow, TrainsSnapshot } from '../shared/trains.ts'
import { api } from './api.ts'
import { hearing } from './changes.ts'

/** Trains move every few minutes at most, so the page is read every half a minute while it is open and less often elsewhere. A deploy is read every ten seconds, so its steps move as they happen, and a hold being set or lifted, or a train being cut, every three. */
const ASKED_MS = 3_000
const DEPLOYING_MS = 10_000
const SHOWN_MS = 30_000
const ELSEWHERE_MS = 120_000

/** Your pull requests that were on their way in `before` and are live in `after`. Nothing is new on the first read. */
export function wentLive(before: TrainsSnapshot | null, after: TrainsSnapshot): ShipRow[] {
  if (!before) return []
  const was = new Map(before.shipping.map((row) => [row.key, row.status]))
  return after.shipping.filter((row) => row.status === 'live' && was.has(row.key) && was.get(row.key) !== 'live' && was.get(row.key) !== 'unknown')
}

/** How long until the trains are read again. */
export function readEvery(trains: TrainsSnapshot | null, shown: boolean): number {
  if (trains?.lines.some((line) => (line.holdChange && !line.holdChange.late) || line.cut?.state === 'cutting')) return ASKED_MS
  if (trains?.lines.some((line) => line.current?.stage === 'deploying')) return DEPLOYING_MS
  return shown ? SHOWN_MS : ELSEWHERE_MS
}

/** The release trains, read while the tab is in view, or out of view and listening for desktop notifications. `shown` is whether the Releases page is open. `onLive` hears of your pull requests as they go live. */
export function useTrains(shown: boolean, onLive: (rows: ShipRow[]) => void) {
  const [trains, setTrains] = useState<TrainsSnapshot | null>(null)
  const last = useRef<TrainsSnapshot | null>(null)
  const actions = useRef(0)
  const live = useRef(onLive)
  const shownRef = useRef(shown)
  shownRef.current = shown
  live.current = onLive

  const adopt = useCallback((next: TrainsSnapshot) => {
    const landed = last.current?.source === next.source ? wentLive(last.current, next) : []
    last.current = next
    setTrains(next)
    if (landed.length > 0) live.current(landed)
  }, [])

  /** Takes the trains as they stand after an action. A read that began before it is out of date and is dropped. */
  const take = useCallback(
    (next: TrainsSnapshot) => {
      actions.current += 1
      adopt(next)
    },
    [adopt],
  )

  const load = useCallback(() => {
    if (!hearing()) return
    const began = actions.current
    api
      .trains()
      .then((next) => {
        if (began === actions.current) adopt(next)
      })
      .catch(() => undefined)
  }, [adopt])

  useEffect(() => load(), [load])

  // Reading GitHub takes a while, so the last read from before is shown until it answers. It is not taken as a read of
  // its own: what went live since then is not news.
  useEffect(() => {
    api
      .keptTrains()
      .then((kept) => setTrains((current) => current ?? kept))
      .catch(() => undefined)
  }, [])

  const every = readEvery(trains, shown)
  useEffect(() => {
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(tick, readEvery(last.current, shownRef.current && inSight()))
      load()
    }
    timer = window.setTimeout(tick, every)
    return () => window.clearTimeout(timer)
  }, [load, every])

  // Opening the page reads it at once rather than waiting for the next turn.
  useEffect(() => {
    if (shown) load()
  }, [shown, load])

  return [trains, take] as const
}
