import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OpenSession, WorktreeUsage } from '../shared/machines.ts'
import type { Access } from './access.ts'
import { createBuffer, type SampleBuffer } from './buffer.ts'
import type { Sampler } from './sampler.ts'
import type { SessionSampler } from './sessions.ts'
import type { UsageReader } from './usage.ts'
import type { WorktreeSampler } from './worktrees.ts'

/** Readers a station streams to at once. PR Dash needs one; the cap keeps a flood of them from exhausting its memory. */
const MAX_STREAMS = 8

export type Station = {
  handle(request: IncomingMessage, response: ServerResponse): void
  start(): void
  stop(): void
  buffer: SampleBuffer
}

export function createStation(options: {
  sampler: Sampler
  /** Who may read it. */
  access: Access
  manifestPath: string | null
  intervalMs?: number
  /** Walking every process is slower than a sample, so it runs less often. */
  worktrees?: WorktreeSampler
  worktreesIntervalMs?: number
  sessions?: SessionSampler
  sessionsIntervalMs?: number
  usage?: UsageReader
}): Station {
  const {
    sampler,
    access,
    manifestPath,
    intervalMs = 1000,
    worktrees,
    worktreesIntervalMs = 5000,
    sessions: sessionSampler,
    sessionsIntervalMs = 5000,
    usage: usageReader,
  } = options
  const buffer = createBuffer()
  const listeners = new Set<ServerResponse>()
  let timers: ReturnType<typeof setInterval>[] = []
  let sampling = false
  let usage: WorktreeUsage[] = []
  let sessions: OpenSession[] = []
  let readingSessions = false

  async function tick() {
    // A slow tick (a hung `vm_stat`) is not stacked on: the next one waits its turn.
    if (sampling) return
    sampling = true
    try {
      const sample = await sampler.sample()
      buffer.push(sample)
      for (const listener of listeners) send(listener, 'sample', sample)
    } catch (error) {
      console.error('station: sampling failed', error)
    } finally {
      sampling = false
    }
  }

  async function walkWorktrees() {
    if (!worktrees) return
    try {
      usage = await worktrees.sample()
      for (const listener of listeners) send(listener, 'worktrees', usage)
    } catch (error) {
      console.error('station: reading worktrees failed', error)
    }
  }

  async function readSessions() {
    // Reading may take longer than the time between reads, so one is over before the next starts.
    if (!sessionSampler || readingSessions) return
    readingSessions = true
    try {
      const next = await sessionSampler.sample()
      if (JSON.stringify(next) === JSON.stringify(sessions)) return
      sessions = next
      for (const listener of listeners) send(listener, 'sessions', sessions)
    } catch (error) {
      console.error('station: reading sessions failed', error)
    } finally {
      readingSessions = false
    }
  }

  function stream(request: IncomingMessage, response: ServerResponse) {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    // Sent at once, so a reader knows it is connected before the next tick.
    response.write(': station\n\n')
    const latest = buffer.latest()
    if (latest) send(response, 'sample', latest)
    if (worktrees) send(response, 'worktrees', usage)
    if (sessionSampler) send(response, 'sessions', sessions)
    listeners.add(response)
    request.on('close', () => listeners.delete(response))
  }

  async function manifest(response: ServerResponse) {
    const text = manifestPath ? await readFile(manifestPath, 'utf8').catch(() => null) : null
    if (text === null) return reply(response, 404, { error: 'This machine has no manifest.' })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(text)
  }

  function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://station')
    // Only PR Dash's server reads a station, and it sends no Origin. A browser always does on a request from a
    // page, so refusing those stops any website open on a tailnet device from reading the manifest's wake URL.
    if (request.headers.origin !== undefined) reply(response, 403, { error: 'A station is not read from a browser.' })
    else if (request.method !== 'GET') reply(response, 404, { error: 'Not found.' })
    else void admit(request, response, url)
  }

  /** Read when it is asked for, so a machine nobody watches does no work for it. */
  async function used(response: ServerResponse, since: number) {
    if (!usageReader) return reply(response, 404, { error: 'Not found.' })
    try {
      reply(response, 200, await usageReader.read(since))
    } catch (error) {
      console.error('station: reading usage failed', error)
      reply(response, 500, { error: 'The usage could not be read.' })
    }
  }

  async function admit(request: IncomingMessage, response: ServerResponse, url: URL) {
    const verdict = await access(request)
    // One that hung up meanwhile would never be taken off the list of streams.
    if (response.destroyed) return
    if (verdict === 'refused') reply(response, 403, { error: 'This station answers only the owner of the machine and the people it allows.' })
    else if (verdict === 'unknown') reply(response, 503, { error: 'This station could not find out who owns the machine.' })
    else if (url.pathname === '/manifest') void manifest(response)
    else if (url.pathname === '/samples') reply(response, 200, { samples: buffer.since(Number(url.searchParams.get('since')) || 0) })
    else if (url.pathname === '/worktrees') reply(response, 200, { worktrees: usage })
    else if (url.pathname === '/sessions') reply(response, 200, { sessions })
    else if (url.pathname === '/usage') void used(response, Number(url.searchParams.get('since')) || 0)
    else if (url.pathname === '/stream') {
      if (listeners.size >= MAX_STREAMS) reply(response, 503, { error: 'Too many readers.' })
      else stream(request, response)
    } else reply(response, 404, { error: 'Not found.' })
  }

  return {
    handle,
    buffer,
    start() {
      if (timers.length > 0) return
      void tick()
      void walkWorktrees()
      void readSessions()
      timers = [setInterval(() => void tick(), intervalMs)]
      if (worktrees) timers.push(setInterval(() => void walkWorktrees(), worktreesIntervalMs))
      if (sessionSampler) timers.push(setInterval(() => void readSessions(), sessionsIntervalMs))
    },
    stop() {
      for (const timer of timers) clearInterval(timer)
      timers = []
      for (const listener of listeners) listener.end()
      listeners.clear()
    },
  }
}

function send(response: ServerResponse, event: string, data: unknown) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function reply(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}
