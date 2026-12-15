import { useCallback, useEffect, useRef, useState } from 'react'
import type { TrainsSnapshot } from '../shared/trains.ts'
import { api } from './api.ts'

/** Trains move every few minutes at most, so the page is read every half a minute while it is open and less often elsewhere. */
const SHOWN_MS = 30_000
const ELSEWHERE_MS = 120_000

/** The release trains, read while the tab is in view. `shown` is whether the Releases page is open. */
export function useTrains(shown: boolean) {
  const [trains, setTrains] = useState<TrainsSnapshot | null>(null)
  const shownRef = useRef(shown)
  shownRef.current = shown
  const load = useCallback(() => {
    if (document.visibilityState !== 'visible') return
    api
      .trains()
      .then(setTrains)
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let timer = 0
    const tick = () => {
      timer = window.setTimeout(tick, shownRef.current ? SHOWN_MS : ELSEWHERE_MS)
      load()
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [load])

  // Opening the page reads it at once rather than waiting for the next turn.
  useEffect(() => {
    if (shown) load()
  }, [shown, load])

  return [trains, setTrains] as const
}
