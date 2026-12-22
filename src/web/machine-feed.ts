import { useEffect, useSyncExternalStore } from 'react'
import type { MachineHistory, MachineReading, MachineSession, MachineTick } from '../shared/machine-list.ts'
import type { WorktreeUsage } from '../shared/machines.ts'

/** How much each trace covers. The server keeps the same. */
export const TRACE_MS = 2 * 60_000

/** What the page knows of each shown machine, from `/api/machines/stream`. A new object each tick, so React sees the change. */
export type MachineFeed = {
  ticks: Map<string, MachineTick>
  readings: Map<string, MachineReading[]>
  worktrees: Map<string, WorktreeUsage[]>
  sessions: Map<string, MachineSession[]>
}

export const EMPTY_FEED: MachineFeed = { ticks: new Map(), readings: new Map(), worktrees: new Map(), sessions: new Map() }

/** The feed after one event from the stream. Readings older than a trace's span fall off the front. */
export function feedAfter(feed: MachineFeed, event: string, data: unknown): MachineFeed {
  if (event === 'history') {
    const machines = (data as { machines?: MachineHistory[] }).machines ?? []
    return { ...feed, readings: new Map(machines.map((machine) => [machine.id, machine.readings])) }
  }
  if (event !== 'tick') return feed
  const ticks = (data as { machines?: MachineTick[] }).machines ?? []
  const readings = new Map<string, MachineReading[]>()
  const worktrees = new Map<string, WorktreeUsage[]>()
  const sessions = new Map<string, MachineSession[]>()
  for (const tick of ticks) {
    const kept = feed.readings.get(tick.id) ?? []
    const reading = tick.reading
    if (reading && reading.at > (kept.at(-1)?.at ?? 0)) {
      const from = reading.at - TRACE_MS
      readings.set(tick.id, [...kept.filter((item) => item.at > from), reading])
    } else readings.set(tick.id, kept)
    const usage = tick.worktrees ?? feed.worktrees.get(tick.id)
    if (usage) worktrees.set(tick.id, usage)
    const running = tick.sessions ?? feed.sessions.get(tick.id)
    if (running) sessions.set(tick.id, running)
  }
  return { ticks: new Map(ticks.map((tick) => [tick.id, tick])), readings, worktrees, sessions }
}

let feed = EMPTY_FEED
let source: EventSource | null = null
let followers = 0
const listeners = new Set<() => void>()

function take(next: MachineFeed) {
  feed = next
  for (const listener of listeners) listener()
}

function connect() {
  if (source || followers === 0 || document.visibilityState !== 'visible') return
  const opened = new EventSource('/api/machines/stream')
  source = opened
  const hear = (event: MessageEvent<string>) => {
    if (source !== opened) return
    try {
      take(feedAfter(feed, event.type, JSON.parse(event.data)))
    } catch {
      // A line that cannot be read is skipped; the next comes a second later.
    }
  }
  opened.addEventListener('history', hear)
  opened.addEventListener('tick', hear)
}

function disconnect() {
  source?.close()
  source = null
}

// A tab out of view lets its connection go, as the change feed's does: a browser allows few to one address.
function onVisibility() {
  if (document.visibilityState === 'visible') connect()
  else disconnect()
}

/** Holds the stream open while anything on the page follows the machines. */
export function useMachineFeed(follow: boolean): MachineFeed {
  useEffect(() => {
    if (!follow) return
    followers += 1
    if (followers === 1) document.addEventListener('visibilitychange', onVisibility)
    connect()
    return () => {
      followers -= 1
      if (followers > 0) return
      document.removeEventListener('visibilitychange', onVisibility)
      disconnect()
    }
  }, [follow])
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => feed,
  )
}
