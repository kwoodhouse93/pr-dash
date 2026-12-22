import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Sample } from '../shared/machines.ts'
import { createBuffer, type SampleBuffer } from './buffer.ts'
import type { Sampler } from './sampler.ts'

/**
 * Anyone may read a station from a browser. It is only reachable on the tailnet, it holds nothing a page could
 * change, and PR Dash's server is the usual reader anyway. The last header lets Chrome reach it from a public page.
 */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-allow-private-network': 'true',
  'access-control-max-age': '86400',
}

export type Station = {
  handle(request: IncomingMessage, response: ServerResponse): void
  start(): void
  stop(): void
  buffer: SampleBuffer
}

export function createStation(options: { sampler: Sampler; manifestPath: string | null; intervalMs?: number }): Station {
  const { sampler, manifestPath, intervalMs = 1000 } = options
  const buffer = createBuffer()
  const listeners = new Set<ServerResponse>()
  let timer: ReturnType<typeof setInterval> | undefined
  let sampling = false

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

  function stream(request: IncomingMessage, response: ServerResponse) {
    response.writeHead(200, { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    // Sent at once, so a reader knows it is connected before the next tick.
    response.write(': station\n\n')
    const latest = buffer.latest()
    if (latest) send(response, 'sample', latest)
    listeners.add(response)
    request.on('close', () => listeners.delete(response))
  }

  async function manifest(response: ServerResponse) {
    const text = manifestPath ? await readFile(manifestPath, 'utf8').catch(() => null) : null
    if (text === null) return reply(response, 404, { error: 'This machine has no manifest.' })
    response.writeHead(200, { ...CORS, 'content-type': 'application/json' })
    response.end(text)
  }

  function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://station')
    if (request.method === 'OPTIONS') {
      response.writeHead(204, CORS)
      response.end()
    } else if (request.method !== 'GET') reply(response, 404, { error: 'Not found.' })
    else if (url.pathname === '/manifest') void manifest(response)
    else if (url.pathname === '/samples') reply(response, 200, { samples: buffer.since(Number(url.searchParams.get('since')) || 0) })
    else if (url.pathname === '/stream') stream(request, response)
    else reply(response, 404, { error: 'Not found.' })
  }

  return {
    handle,
    buffer,
    start() {
      if (timer) return
      void tick()
      timer = setInterval(() => void tick(), intervalMs)
    },
    stop() {
      clearInterval(timer)
      timer = undefined
      for (const listener of listeners) listener.end()
      listeners.clear()
    },
  }
}

function send(response: ServerResponse, event: string, data: Sample) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function reply(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { ...CORS, 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}
