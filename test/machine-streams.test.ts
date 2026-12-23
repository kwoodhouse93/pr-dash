import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/server/app.ts'
import type { DashboardDb } from '../src/server/db.ts'
import { BACKOFF_MS, type Connect, costToday, createMachineStreams, type FeedEvents, STALL_MS, stationSource } from '../src/server/machine-streams.ts'
import { createSseParser, type ServerEvent } from '../src/server/sse.ts'
import { HOST_MACHINE_ID, type MachineListing } from '../src/shared/machine-list.ts'
import type { Sample } from '../src/shared/machines.ts'

const GB = 1024 ** 3
const STATION = 'https://devbox-kieron.tail1.ts.net:7311'

function sample(at: number, patch: { cpu?: number; used?: number; bootedAt?: number } = {}): Sample {
  return {
    at,
    cpu: patch.cpu ?? 0.2,
    cpus: 8,
    memory: { usedBytes: (patch.used ?? 0.4) * 32 * GB, totalBytes: 32 * GB, agentsBytes: null, swapUsedBytes: 0, swapTotalBytes: 0 },
    pressure: { cpu: null, memory: null, io: null },
    disks: [{ mount: '/', usedBytes: 50 * GB, totalBytes: 100 * GB, inodes: 0.1 }],
    io: null,
    oomKills: 0,
    bootedAt: patch.bootedAt ?? 0,
  }
}

function listing(patch: Partial<MachineListing> = {}): MachineListing {
  return {
    id: 'devbox-kieron',
    name: 'devbox-kieron',
    kind: 'devbox',
    host: false,
    manifest: null,
    stationUrl: STATION,
    shown: true,
    alert: true,
    power: 'running',
    powerCheckedAt: 0,
    startedAt: null,
    manifestReadAt: 0,
    ...patch,
  }
}

const host = listing({ id: HOST_MACHINE_ID, name: 'This Mac', host: true, stationUrl: null, power: null })

describe('reading server-sent events', () => {
  function parse(...chunks: string[]): ServerEvent[] {
    const heard: ServerEvent[] = []
    const parser = createSseParser((event) => heard.push(event))
    for (const chunk of chunks) parser.push(chunk)
    return heard
  }

  it('reads named events, and calls one without a name a message', () => {
    expect(parse('event: sample\ndata: {"at":1}\n\ndata: plain\n\n')).toEqual([
      { event: 'sample', data: '{"at":1}' },
      { event: 'message', data: 'plain' },
    ])
  })

  it('puts an event back together from pieces cut anywhere, a line end included', () => {
    expect(parse('eve', 'nt: worktrees\r', '\ndata: [', ']\r\n', '\r\n')).toEqual([{ event: 'worktrees', data: '[]' }])
  })

  it('joins data lines, skips comments, and drops an event with no data', () => {
    expect(parse(': station\n\nevent: ping\n\ndata: one\ndata:two\n\n')).toEqual([{ event: 'message', data: 'one\ntwo' }])
  })

  it('waits for the blank line before saying anything', () => {
    expect(parse('event: sample\ndata: {}\n')).toEqual([])
  })
})

describe('following a station', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** A station whose stream stays open until it is ended or aborted, and sends what the test writes to it. */
  function station() {
    const opened: number[] = []
    let refuse = true
    let writer: ReadableStreamDefaultController<Uint8Array> | null = null
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (refuse) throw new TypeError('fetch failed')
      if (url.pathname === '/samples') return new Response(JSON.stringify({ samples: [] }))
      opened.push(Date.now())
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          writer = controller
          init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    })
    const tried = () => fetch.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/samples').map(() => null).length
    return {
      fetch: fetch as unknown as typeof globalThis.fetch,
      opened,
      tried,
      answer: (on: boolean) => {
        refuse = !on
      },
      send: (text: string) => writer?.enqueue(new TextEncoder().encode(text)),
      end: () => writer?.close(),
    }
  }

  function events() {
    const samples: Sample[] = []
    const worktrees: unknown[] = []
    const open: unknown[] = []
    const connected = vi.fn()
    const heard: FeedEvents = {
      sample: (item) => samples.push(item),
      worktrees: (usage) => worktrees.push(usage),
      open: (sessions) => open.push(sessions),
      connected,
    }
    return { heard, samples, worktrees, open, connected }
  }

  it('waits longer after each try that finds nothing, up to a limit', async () => {
    const net = station()
    const source = stationSource(STATION, events().heard, net.fetch)
    await vi.advanceTimersByTimeAsync(0)
    expect(net.tried()).toBe(1)
    const gaps: number[] = []
    for (const wait of [...BACKOFF_MS, BACKOFF_MS.at(-1)!]) {
      const before = net.tried()
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(net.tried()).toBe(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(net.tried()).toBe(before + 1)
      gaps.push(wait)
    }
    expect(gaps).toEqual([1000, 2000, 5000, 10_000, 30_000, 30_000])
    source.stop()
  })

  it('reads samples, worktrees and Claude Code sessions, and starts the waits over once the station is back', async () => {
    const net = station()
    const { heard, samples, worktrees, open } = events()
    const source = stationSource(STATION, heard, net.fetch)
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 5000)
    net.answer(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(net.opened).toHaveLength(1)
    net.send(
      `event: sample\ndata: ${JSON.stringify(sample(5))}\n\nevent: worktrees\ndata: []\n\nevent: sessions\ndata: [{"id":"old"},{"id":"new","harness":"codex"}]\n\n`,
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(samples.map((item) => item.at)).toEqual([5])
    expect(worktrees).toEqual([[]])
    // A station from before Codex was read names no harness.
    expect(open).toMatchObject([
      [
        { id: 'old', harness: 'claude' },
        { id: 'new', harness: 'codex' },
      ],
    ])

    net.end()
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]!)
    expect(net.opened).toHaveLength(2)
    source.stop()
  })

  it('drops a stream that goes quiet, and opens it again', async () => {
    const net = station()
    net.answer(true)
    const source = stationSource(STATION, events().heard, net.fetch)
    await vi.advanceTimersByTimeAsync(0)
    expect(net.opened).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(STALL_MS + BACKOFF_MS[0]!)
    expect(net.opened).toHaveLength(2)
    source.stop()
  })

  it('says each time the station answers after being away, and not while it is down', async () => {
    const net = station()
    const { heard, connected } = events()
    const source = stationSource(STATION, heard, net.fetch)
    await vi.advanceTimersByTimeAsync(0)
    expect(connected).not.toHaveBeenCalled()
    net.answer(true)
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]!)
    expect(connected).toHaveBeenCalledTimes(1)
    net.end()
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[1]!)
    expect(connected).toHaveBeenCalledTimes(2)
    source.stop()
  })

  it('stops trying once stopped', async () => {
    const net = station()
    const source = stationSource(STATION, events().heard, net.fetch)
    await vi.advanceTimersByTimeAsync(0)
    source.stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(net.tried()).toBe(1)
  })
})

describe('machine states', () => {
  let clock = 0
  let machines: MachineListing[] = []
  let feeds = new Map<string, FeedEvents>()
  const connect: Connect = (machine, events) => {
    feeds.set(machine.id, events)
    return { stop: () => feeds.delete(machine.id) }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    clock = 100_000
    feeds = new Map()
  })
  afterEach(() => vi.useRealTimers())

  function streams() {
    const made = createMachineStreams(() => machines, { connect, now: () => clock })
    return { made, stop: made.start() }
  }
  const stateOf = (made: ReturnType<typeof createMachineStreams>, id = 'devbox-kieron') => made.ticks().find((tick) => tick.id === id)?.state

  it('calls a running machine whose station is silent unreachable', () => {
    machines = [listing()]
    const { made, stop } = streams()
    expect(stateOf(made)).toBe('unreachable')
    feeds.get('devbox-kieron')!.sample(sample(clock))
    expect(stateOf(made)).toBe('fine')
    clock += 6000
    expect(stateOf(made)).toBe('unreachable')
    stop()
  })

  it('gives the Claude Code sessions of a machine only while it answers', () => {
    machines = [listing()]
    const { made, stop } = streams()
    const session = { harness: 'claude' as const, id: 's1', title: 'Fix', status: 'idle' as const, worktree: null, branch: null, startedAt: 1, viaT3: false }
    feeds.get('devbox-kieron')!.open([session])
    expect(made.open().size).toBe(0)
    feeds.get('devbox-kieron')!.sample(sample(clock))
    expect(made.open().get('devbox-kieron')).toEqual([session])
    clock += 6000
    expect(made.open().size).toBe(0)
    stop()
  })

  it('calls a stopped machine stopped, and does not connect to it', () => {
    machines = [listing({ power: 'stopped' })]
    const { made, stop } = streams()
    expect(feeds.has('devbox-kieron')).toBe(false)
    expect(stateOf(made)).toBe('stopped')
    stop()
  })

  it('calls a machine started a moment ago, whose station has not answered yet, starting', () => {
    machines = [listing({ power: 'running', startedAt: clock - 30_000 })]
    const { made, stop } = streams()
    expect(stateOf(made)).toBe('starting')
    machines = [listing({ power: 'starting', startedAt: clock - 30_000 })]
    expect(stateOf(made)).toBe('starting')
    stop()
  })

  it('connects when a machine is shown or its power comes back, and lets go when it is hidden or stopped', async () => {
    machines = [listing({ shown: false })]
    const { stop } = streams()
    expect(feeds.has('devbox-kieron')).toBe(false)
    machines = [listing()]
    await vi.advanceTimersByTimeAsync(1000)
    expect(feeds.has('devbox-kieron')).toBe(true)
    machines = [listing({ power: 'stopped' })]
    await vi.advanceTimersByTimeAsync(1000)
    expect(feeds.has('devbox-kieron')).toBe(false)
    machines = [listing()]
    await vi.advanceTimersByTimeAsync(1000)
    expect(feeds.has('devbox-kieron')).toBe(true)
    machines = []
    await vi.advanceTimersByTimeAsync(1000)
    expect(feeds.has('devbox-kieron')).toBe(false)
    stop()
  })

  it('passes on which machine has answered again', () => {
    machines = [host, listing()]
    const onConnected = vi.fn()
    const stop = createMachineStreams(() => machines, { connect, now: () => clock, onConnected }).start()
    feeds.get('devbox-kieron')!.connected()
    expect(onConnected.mock.calls).toEqual([['devbox-kieron']])
    stop()
  })

  it('judges how a machine is coping from its recent samples', () => {
    machines = [listing(), host]
    const { made, stop } = streams()
    for (let at = clock - 9000; at <= clock; at += 1000) feeds.get('devbox-kieron')!.sample(sample(at, { cpu: 0.97, used: 0.5 }))
    feeds.get(HOST_MACHINE_ID)!.sample(sample(clock))
    const ticks = made.ticks()
    expect(ticks.map((tick) => [tick.id, tick.state, tick.levels])).toEqual([
      ['devbox-kieron', 'struggling', { cpu: 'struggling', memory: 'fine', disk: 'fine' }],
      [HOST_MACHINE_ID, 'fine', { cpu: 'fine', memory: 'fine', disk: 'fine' }],
    ])
    expect(ticks[0]!.reading).toEqual({ at: clock, cpu: 0.97, memoryUsed: 16 * GB, memoryTotal: 32 * GB, disk: 0.5 })
    stop()
  })
})

describe('the machines stream', () => {
  it('starts with each shown machine’s last two minutes', async () => {
    const machines = [listing(), listing({ id: 'devbox-hidden', name: 'devbox-hidden', shown: false })]
    const machineStreams = createMachineStreams(() => machines, {
      connect: (_machine, events) => {
        for (const at of [1000, 2000, 3000]) events.sample(sample(at, { cpu: at / 10_000 }))
        events.worktrees([])
        return { stop() {} }
      },
    })
    const stop = machineStreams.start()
    const app = createApp({} as DashboardDb, { loopbackOnly: true, address: 'http://127.0.0.1:4317', machineStreams })
    const response = await app.request('/api/machines/stream', { headers: { host: '127.0.0.1:4317' } })
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    const heard: ServerEvent[] = []
    const parser = createSseParser((event) => heard.push(event))
    while (heard.length === 0) parser.push((await reader.read()).value ?? '')
    await reader.cancel()
    stop()
    expect(heard[0]!.event).toBe('history')
    const history = JSON.parse(heard[0]!.data) as { machines: { id: string; readings: { at: number; cpu: number }[] }[] }
    expect(history.machines.map((machine) => [machine.id, machine.readings.map((reading) => [reading.at, reading.cpu])])).toEqual([
      [
        'devbox-kieron',
        [
          [1000, 0.1],
          [2000, 0.2],
          [3000, 0.3],
        ],
      ],
    ])
  })
})

describe('cost today', () => {
  const midnight = new Date(2026, 11, 22).getTime()
  const hour = 60 * 60_000

  it('counts from boot when it booted today, and up to now while it is up', () => {
    expect(costToday(0.5, { bootedAt: midnight + 9 * hour, lastAt: midnight + 12 * hour }, midnight + 12 * hour, true)).toBeCloseTo(1.5)
  })

  it('counts from midnight when it has been up since yesterday', () => {
    expect(costToday(0.5, { bootedAt: midnight - 5 * hour, lastAt: midnight + 2 * hour }, midnight + 2 * hour, true)).toBeCloseTo(1)
  })

  it('stops counting when it was last heard from, once it is down', () => {
    expect(costToday(0.5, { bootedAt: midnight + 9 * hour, lastAt: midnight + 10 * hour }, midnight + 15 * hour, false)).toBeCloseTo(0.5)
  })

  it('knows nothing of today without a run seen today', () => {
    expect(costToday(0.5, null, midnight + hour, false)).toBeNull()
    expect(costToday(0.5, { bootedAt: midnight - 5 * hour, lastAt: midnight - hour }, midnight + hour, false)).toBeNull()
  })
})
