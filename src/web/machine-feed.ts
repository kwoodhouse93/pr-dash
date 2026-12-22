import { useEffect, useSyncExternalStore } from 'react'
import type { MachineHistory, MachineListing, MachineReading, MachineSession, MachineTick } from '../shared/machine-list.ts'
import type { MachineState, WorktreeUsage } from '../shared/machines.ts'
import { hearing } from './changes.ts'
import { sendDesktop } from './notifications.ts'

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

/** A machine is alerted on at most this often, so one that keeps tipping over is not a stream of notices. */
export const ALERT_EVERY_MS = 10 * 60_000

/**
 * The machines that have just gone from anything else to struggling, and are to be alerted on. Nothing is new on
 * the first tick after the page loads, since a machine already struggling then was so while nobody was told.
 */
export function newlyStruggling(
  before: Map<string, MachineState> | null,
  ticks: MachineTick[],
  alerting: Set<string>,
  sent: Map<string, number>,
  now: number,
): string[] {
  if (!before) return []
  return ticks
    .filter((tick) => tick.state === 'struggling' && before.get(tick.id) !== 'struggling')
    .filter((tick) => alerting.has(tick.id) && now - (sent.get(tick.id) ?? Number.NEGATIVE_INFINITY) >= ALERT_EVERY_MS)
    .map((tick) => tick.id)
}

const GB = 1024 ** 3

function alertOn(tick: MachineTick, name: string) {
  const reading = tick.reading
  const body = reading
    ? `CPU ${Math.round(reading.cpu * 100)}% · Memory ${(reading.memoryUsed / GB).toFixed(1)}/${Math.round(reading.memoryTotal / GB)}G · Disk ${Math.round(reading.disk * 100)}%`
    : ''
  void sendDesktop('struggling', `${name} is struggling`, body, `struggling-${tick.id}`)
}

/** The shown machines whose switch says to alert on them, by id, with their names. */
let alerting = new Map<string, string>()
let states: Map<string, MachineState> | null = null
const sent = new Map<string, number>()

export function setAlerting(machines: MachineListing[]) {
  alerting = new Map(machines.filter((machine) => machine.shown && machine.alert).map((machine) => [machine.id, machine.name]))
}

function alert(ticks: MachineTick[]) {
  const now = Date.now()
  for (const id of newlyStruggling(states, ticks, new Set(alerting.keys()), sent, now)) {
    sent.set(id, now)
    const tick = ticks.find((item) => item.id === id)!
    alertOn(tick, alerting.get(id) ?? id)
  }
  states = new Map(ticks.map((tick) => [tick.id, tick.state]))
}

let feed = EMPTY_FEED
let source: EventSource | null = null
let followers = 0
const listeners = new Set<() => void>()

function take(next: MachineFeed) {
  feed = next
  for (const listener of listeners) listener()
}

/** Whether this tab follows the machines: it is in view, or it is the one tab out of view that listens for desktop notifications. */
const wanted = () => followers > 0 && hearing()

function connect() {
  if (source || !wanted()) return
  const opened = new EventSource('/api/machines/stream')
  source = opened
  const hear = (event: MessageEvent<string>) => {
    if (source !== opened) return
    try {
      const data: unknown = JSON.parse(event.data)
      if (event.type === 'tick') alert((data as { machines?: MachineTick[] }).machines ?? [])
      take(feedAfter(feed, event.type, data))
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

// A tab out of view lets its connection go, as the change feed's does, since a browser allows few to one address,
// unless it is the one listening for desktop notifications. That is settled a moment after it goes out of view,
// so it is looked at again every few seconds.
function check() {
  if (wanted()) connect()
  else disconnect()
}
let checking = 0

/** Holds the stream open while anything on the page follows the machines. */
export function useMachineFeed(follow: boolean): MachineFeed {
  useEffect(() => {
    if (!follow) return
    followers += 1
    if (followers === 1) {
      document.addEventListener('visibilitychange', check)
      checking = window.setInterval(check, 5000)
    }
    connect()
    return () => {
      followers -= 1
      if (followers > 0) return
      document.removeEventListener('visibilitychange', check)
      window.clearInterval(checking)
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
