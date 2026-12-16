import { useCallback, useEffect, useRef, useState } from 'react'
import type { ShipRow, TrainsSnapshot } from '../shared/trains.ts'
import { api } from './api.ts'
import { hearing } from './changes.ts'

/** Trains move every few minutes at most, so the page is read every half a minute while it is open and less often elsewhere. A deploy is read every ten seconds, so its steps move as they happen. */
const DEPLOYING_MS = 10_000
const SHOWN_MS = 30_000
const ELSEWHERE_MS = 120_000

/** Your pull requests that were on their way in `before` and are live in `after`. Nothing is new on the first read. */
export function wentLive(before: TrainsSnapshot | null, after: TrainsSnapshot): ShipRow[] {
  if (!before) return []
  const was = new Map(before.shipping.map((row) => [row.key, row.status]))
  return after.shipping.filter((row) => row.status === 'live' && was.has(row.key) && was.get(row.key) !== 'live' && was.get(row.key) !== 'unknown')
}

/** The release trains, read while the tab is in view, or out of view and listening for desktop notifications. `shown` is whether the Releases page is open. `onLive` hears of your pull requests as they go live. */
export function useTrains(shown: boolean, onLive: (rows: ShipRow[]) => void) {
  const [trains, setTrains] = useState<TrainsSnapshot | null>(null)
  const last = useRef<TrainsSnapshot | null>(null)
  const shownRef = useRef(shown)
  shownRef.current = shown
  const live = useRef(onLive)
  live.current = onLive

  const adopt = useCallback((next: TrainsSnapshot) => {
    const landed = last.current?.source === next.source ? wentLive(last.current, next) : []
    last.current = next
    setTrains(next)
    if (landed.length > 0) live.current(landed)
  }, [])

  const load = useCallback(() => {
    if (!hearing()) return
    api
      .trains()
      .then(adopt)
      .catch(() => undefined)
  }, [adopt])

  useEffect(() => {
    let timer = 0
    const tick = () => {
      const deploying = last.current?.lines.some((line) => line.current?.stage === 'deploying') ?? false
      timer = window.setTimeout(tick, deploying ? DEPLOYING_MS : shownRef.current && !document.hidden ? SHOWN_MS : ELSEWHERE_MS)
      load()
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [load])

  // Opening the page reads it at once rather than waiting for the next turn.
  useEffect(() => {
    if (shown) load()
  }, [shown, load])

  return [trains, adopt] as const
}
