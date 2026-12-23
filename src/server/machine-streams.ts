import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { MachineHistory, MachineListing, MachineReading, MachineSession, MachineTick } from '../shared/machine-list.ts'
import { cpuLevel, diskLevel, diskUse, machineLevel, machineState, memoryLevel, type OpenSession, type Sample, type WorktreeUsage } from '../shared/machines.ts'
import { createBuffer, createSampler, createSessionSampler, createWorktreeSampler, type SampleBuffer } from '../station/index.ts'
import { createSseParser } from './sse.ts'

/** How much of each machine is kept, which is what the page's traces cover. */
export const HISTORY_MS = 2 * 60_000
export const TICK_MS = 1000
const WORKTREES_MS = 5000
/** A machine not heard from for this long is not answering. Its station sends every second. */
export const SILENT_MS = 5000
/** A stream that sends nothing for this long has died quietly, so it is dropped and opened again. */
export const STALL_MS = 15_000
/** How long to wait before each try after a station stops answering, the last repeated. */
export const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000]
const HOUR_MS = 60 * 60_000

/** What a source hears from a machine. */
export type FeedEvents = {
  sample(sample: Sample): void
  worktrees(usage: WorktreeUsage[]): void
  open(sessions: OpenSession[]): void
  /** The station has answered, for the first time or after being away. */
  connected(): void
}
export type Source = { stop(): void }
/** Starts listening to a machine. The demo hands in its own, to play invented machines. */
export type Connect = (machine: MachineListing, events: FeedEvents) => Source
/** What runs on each machine, from the machines and the worktrees and open sessions their stations report. */
export type PlaceSessions = (
  machines: MachineListing[],
  worktrees: Map<string, WorktreeUsage[]>,
  open: Map<string, OpenSession[]>,
) => Map<string, MachineSession[]>

type Feed = {
  /** What the source was started with. When it changes, the source is started again. */
  stationUrl: string | null
  source: Source
  buffer: SampleBuffer
  heardAt: number | null
  worktrees: WorktreeUsage[]
  open: OpenSession[]
}

/** The run a machine's cost today is counted from: when it booted, and when it was last heard from. */
type Run = { bootedAt: number; lastAt: number }

export type MachineStreams = {
  start(): () => void
  ticks(): MachineTick[]
  history(): MachineHistory[]
  /** The coding agents open on each shown machine that answers, by its id. */
  open(): Map<string, OpenSession[]>
  subscribe(listener: (ticks: MachineTick[]) => void): () => void
}

/**
 * Follows every machine shown on the Machines page: the one PR Dash runs on by sampling it here, and every other by
 * holding its station's stream open. Machines are looked at again every tick, so one added, removed, shown,
 * hidden or stopped is picked up within a second without anything having to say so.
 */
export function createMachineStreams(
  list: () => MachineListing[],
  options: {
    connect?: Connect
    now?: () => number
    sessions?: PlaceSessions
    /** Called with a machine's id each time its station answers after being away, as when it has restarted. */
    onConnected?: (id: string) => void
  } = {},
): MachineStreams {
  const connect = options.connect ?? defaultConnect
  const now = options.now ?? Date.now
  const feeds = new Map<string, Feed>()
  const runs = new Map<string, Run>()
  const listeners = new Set<(ticks: MachineTick[]) => void>()

  function follow(machines: MachineListing[]) {
    const wanted = new Map(machines.filter(followed).map((machine) => [machine.id, machine]))
    for (const [id, feed] of feeds) {
      if (wanted.get(id)?.stationUrl === feed.stationUrl) continue
      feed.source.stop()
      feeds.delete(id)
    }
    for (const machine of wanted.values()) {
      if (feeds.has(machine.id)) continue
      const buffer = createBuffer(HISTORY_MS)
      const feed: Feed = { stationUrl: machine.stationUrl, buffer, heardAt: null, worktrees: [], open: [], source: { stop() {} } }
      feeds.set(machine.id, feed)
      feed.source = connect(machine, {
        sample(sample) {
          if (feeds.get(machine.id) !== feed) return
          // A reconnect starts with the latest sample again, so one already kept is not kept twice.
          if (sample.at <= (buffer.latest()?.at ?? 0)) return
          buffer.push(sample)
          feed.heardAt = now()
          runs.set(machine.id, { bootedAt: sample.bootedAt, lastAt: now() })
        },
        worktrees(usage) {
          if (feeds.get(machine.id) === feed) feed.worktrees = usage
        },
        open(sessions) {
          if (feeds.get(machine.id) === feed) feed.open = sessions
        },
        connected() {
          if (feeds.get(machine.id) === feed) options.onConnected?.(machine.id)
        },
      })
    }
  }

  function tickOf(machine: MachineListing, at: number, sessions: MachineSession[]): MachineTick {
    const feed = feeds.get(machine.id)
    const latest = feed?.buffer.latest() ?? null
    const recent = latest ? feed!.buffer.since(latest.at - 10_000) : []
    const reachable = feed?.heardAt != null && at - feed.heardAt < SILENT_MS
    const level = reachable ? machineLevel(recent, machine.manifest) : 'fine'
    const levels =
      reachable && latest
        ? { cpu: cpuLevel(recent), memory: memoryLevel(latest, machine.manifest), disk: diskLevel(latest) }
        : { cpu: 'fine' as const, memory: 'fine' as const, disk: 'fine' as const }
    const price = machine.manifest?.cost
    const today = price ? costToday(price.perHour, runs.get(machine.id) ?? null, at, reachable) : null
    return {
      id: machine.id,
      state: machineState({ power: machine.power, reachable, level, startedAt: machine.startedAt, now: at }),
      level,
      levels,
      reading: reachable && latest ? readingOf(latest) : null,
      cost: price && today !== null ? { today, currency: price.currency } : null,
      worktrees: feed?.worktrees ?? [],
      sessions,
    }
  }

  function open(): Map<string, OpenSession[]> {
    const at = now()
    // What a machine last said of its sessions is not known to hold once it stops answering.
    return new Map([...feeds].filter(([, feed]) => feed.heardAt !== null && at - feed.heardAt < SILENT_MS).map(([id, feed]) => [id, feed.open]))
  }

  function ticks(): MachineTick[] {
    const at = now()
    const shown = list().filter((machine) => machine.shown)
    const worktrees = new Map(shown.map((machine) => [machine.id, feeds.get(machine.id)?.worktrees ?? []]))
    const placed = options.sessions?.(shown, worktrees, open())
    return shown.map((machine) => tickOf(machine, at, placed?.get(machine.id) ?? []))
  }

  return {
    start() {
      const beat = () => {
        follow(list())
        if (listeners.size === 0) return
        const next = ticks()
        for (const listener of listeners) listener(next)
      }
      beat()
      const timer = setInterval(beat, TICK_MS)
      return () => {
        clearInterval(timer)
        for (const feed of feeds.values()) feed.source.stop()
        feeds.clear()
      }
    },
    ticks,
    open,
    history() {
      return list().flatMap((machine) => {
        const feed = machine.shown ? feeds.get(machine.id) : undefined
        return feed ? [{ id: machine.id, readings: feed.buffer.since(0).map(readingOf) }] : []
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** A stopped machine has no station to answer, so it is not asked until its power says otherwise. */
function followed(machine: MachineListing): boolean {
  return machine.shown && (machine.host || (machine.stationUrl !== null && machine.power !== 'stopped'))
}

const defaultConnect: Connect = (machine, events) => (machine.host || !machine.stationUrl ? localSource(events) : stationSource(machine.stationUrl, events))

const round = (share: number) => Math.round(share * 1000) / 1000

function readingOf(sample: Sample): MachineReading {
  return {
    at: sample.at,
    cpu: round(sample.cpu),
    memoryUsed: sample.memory.usedBytes,
    memoryTotal: sample.memory.totalBytes,
    disk: round(diskUse(sample)),
  }
}

/**
 * What a machine has cost since local midnight: its price for each hour of the run it is on, counted from when it
 * booted or from midnight, whichever is later, to now while it is up, or to when it was last heard from. This misses
 * any earlier run the same day, which PR Dash did not see or has forgotten. Null when no run today is known.
 */
export function costToday(perHour: number, run: Run | null, now: number, up: boolean): number | null {
  if (!run) return null
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  const end = up ? now : run.lastAt
  if (end < midnight) return null
  const since = Math.max(run.bootedAt, midnight)
  return (perHour * Math.max(0, end - since)) / HOUR_MS
}

/** The machine PR Dash runs on, sampled here every second as its station would be. */
export function localSource(events: FeedEvents): Source {
  const sampler = createSampler({ disks: ['/'], agentsCgroup: null })
  const worktrees = createWorktreeSampler()
  const sessions = createSessionSampler()
  let asking = false
  let sampling = false
  const sample = async () => {
    // A slow sample is not stacked on: the next waits its turn.
    if (sampling) return
    sampling = true
    try {
      events.sample(await sampler.sample())
    } catch (error) {
      console.error('machines: sampling this machine failed', error)
    } finally {
      sampling = false
    }
  }
  const walk = async () => {
    try {
      events.worktrees(await worktrees.sample())
    } catch (error) {
      console.error('machines: reading worktrees failed', error)
    }
  }
  const ask = async () => {
    if (asking) return
    asking = true
    try {
      events.open(await sessions.sample())
    } catch (error) {
      console.error('machines: reading sessions failed', error)
    } finally {
      asking = false
    }
  }
  void sample()
  void walk()
  void ask()
  const timers = [setInterval(() => void sample(), TICK_MS), setInterval(() => void walk(), WORKTREES_MS), setInterval(() => void ask(), WORKTREES_MS)]
  return { stop: () => timers.forEach(clearInterval) }
}

/** A station from before Codex was read says no harness, and then every session is Claude Code's. */
const withHarness = (session: OpenSession): OpenSession => ({ ...session, harness: session.harness ?? 'claude' })

/**
 * Holds a station's stream open, and opens it again when it drops, waiting longer after each try that hears
 * nothing so a machine that is down is not hammered. Each time it opens, the last two minutes are read first, so
 * the traces have no gap where it was away.
 */
export function stationSource(stationUrl: string, events: FeedEvents, fetcher: typeof fetch = (...args) => fetch(...args)): Source {
  let stopped = false
  let controller: AbortController | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let failures = 0

  const read = (data: string, use: (value: unknown) => void) => {
    try {
      use(JSON.parse(data))
    } catch {
      // A line that cannot be read is skipped; the next comes a second later.
    }
  }
  const isSample = (sample: unknown): sample is Sample => typeof (sample as Sample | null)?.at === 'number'

  async function open() {
    const opened = new AbortController()
    controller = opened
    let stall: ReturnType<typeof setTimeout> | undefined
    const watch = () => {
      clearTimeout(stall)
      stall = setTimeout(() => opened.abort(), STALL_MS)
    }
    try {
      watch()
      const recent = await fetcher(`${stationUrl}/samples?since=${Date.now() - HISTORY_MS}`, { signal: opened.signal })
      if (recent.ok) read(await recent.text(), (body) => ((body as { samples?: unknown[] }).samples ?? []).filter(isSample).forEach(events.sample))
      const response = await fetcher(`${stationUrl}/stream`, { signal: opened.signal, headers: { accept: 'text/event-stream' } })
      if (!response.ok || !response.body) throw new Error(`The station answered ${response.status}.`)
      events.connected()
      const parser = createSseParser(({ event, data }) => {
        if (event === 'sample')
          read(data, (sample) => {
            if (!isSample(sample)) return
            // Only a live sample shows the station is back, so only that starts the waits over.
            failures = 0
            events.sample(sample)
          })
        else if (event === 'worktrees') read(data, (usage) => Array.isArray(usage) && events.worktrees(usage as WorktreeUsage[]))
        else if (event === 'sessions') read(data, (sessions) => Array.isArray(sessions) && events.open(sessions.map(withHarness)))
      })
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        watch()
        parser.push(value)
      }
    } catch {
      // Not answering, refused, or dropped: all are tried again the same way.
    } finally {
      clearTimeout(stall)
    }
    if (stopped) return
    const delay = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]!
    failures += 1
    retry = setTimeout(() => void open(), delay)
  }

  void open()
  return {
    stop() {
      stopped = true
      clearTimeout(retry)
      controller?.abort()
    },
  }
}

/**
 * `/api/machines/stream`: the last two minutes of every shown machine as a `history` event, then a `tick` each
 * second with each one's latest. Worktrees and sessions ride on a tick only when they have changed since the last
 * this page was sent, since they change every few seconds at most and are the largest part.
 */
export function machineStream(streams: MachineStreams): (c: Context) => Response {
  return (c) =>
    streamSSE(c, async (stream) => {
      const sent = new Map<string, string>()
      const changed = <T extends object>(key: string, part: T): Partial<T> => {
        const said = JSON.stringify(part)
        if (sent.get(key) === said) return {}
        sent.set(key, said)
        return part
      }
      let next: MachineTick[] | null = null
      let wake = () => {}
      const stop = streams.subscribe((ticks) => {
        next = ticks
        wake()
      })
      stream.onAbort(() => {
        stop()
        wake()
      })
      await stream.writeSSE({ event: 'history', data: JSON.stringify({ machines: streams.history() }) })
      while (!stream.aborted) {
        if (!next) {
          await new Promise<void>((resolve) => {
            wake = resolve
            if (stream.aborted) resolve()
          })
          continue
        }
        const ticks: MachineTick[] = next
        next = null
        const lean = ticks.map(({ worktrees, sessions, ...tick }) => ({
          ...tick,
          ...changed(`${tick.id} worktrees`, { worktrees }),
          ...changed(`${tick.id} sessions`, { sessions }),
        }))
        await stream.writeSSE({ event: 'tick', data: JSON.stringify({ machines: lean }) })
      }
    })
}
