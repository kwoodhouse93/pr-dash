import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Sample } from '../src/shared/machines.ts'
import { createStation, type Station } from '../src/station/server.ts'
import type { UsageReader } from '../src/station/usage.ts'

/** A sampler whose readings are taken a second apart, starting at 1000. */
function fakeSampler() {
  let at = 0
  return {
    sample: async () => {
      at += 1000
      return { at, cpu: 0.5 } as Sample
    },
  }
}

let running: { station: Station; server: Server } | null = null

afterEach(async () => {
  if (!running) return
  running.station.stop()
  running.server.closeAllConnections()
  await new Promise((done) => running?.server.close(done))
  running = null
})

async function serve(options: { manifestPath?: string | null; intervalMs?: number; usage?: UsageReader } = {}) {
  const station = createStation({
    access: async () => 'allowed',
    sampler: fakeSampler(),
    manifestPath: options.manifestPath ?? null,
    intervalMs: options.intervalMs ?? 10,
    usage: options.usage,
  })
  const server = createServer(station.handle)
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  running = { station, server }
  return { station, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

async function untilSampled(station: Station, count: number) {
  while (station.buffer.since(0).length < count) await new Promise((wait) => setTimeout(wait, 5))
}

describe('station server', () => {
  it('serves the manifest file as it is', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-station-')), 'manifest.json')
    writeFileSync(file, '{"format":"pr-dash.machine/1","name":"devbox"}')
    const { base } = await serve({ manifestPath: file })
    const response = await fetch(`${base}/manifest`)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('{"format":"pr-dash.machine/1","name":"devbox"}')
  })

  it('answers 404 when no manifest is set', async () => {
    expect((await fetch(`${(await serve()).base}/manifest`)).status).toBe(404)
  })

  it('answers 404 for a missing manifest file', async () => {
    const { base } = await serve({ manifestPath: '/no/such/manifest.json' })
    expect((await fetch(`${base}/manifest`)).status).toBe(404)
  })

  it('gives samples newer than since, oldest first', async () => {
    const { station, base } = await serve()
    station.start()
    await untilSampled(station, 3)
    const { samples } = (await (await fetch(`${base}/samples?since=1000`)).json()) as { samples: Sample[] }
    expect(samples[0].at).toBe(2000)
    expect(samples.map((sample) => sample.at)).toEqual([...samples.map((sample) => sample.at)].sort((a, b) => a - b))
    const all = (await (await fetch(`${base}/samples`)).json()) as { samples: Sample[] }
    expect(all.samples[0].at).toBe(1000)
  })

  it('gives what was used since then', async () => {
    const asked: number[] = []
    const usage = {
      read: async (since: number) => {
        asked.push(since)
        return { rows: [], limits: [] }
      },
    }
    const { base } = await serve({ usage })
    expect(await (await fetch(`${base}/usage?since=5000`)).json()).toEqual({ rows: [], limits: [] })
    await fetch(`${base}/usage`)
    expect(asked).toEqual([5000, 0])
  })

  it('answers 404 for usage without a reader', async () => {
    expect((await fetch(`${(await serve()).base}/usage`)).status).toBe(404)
  })

  it('streams a sample event each tick', async () => {
    const { station, base } = await serve()
    const response = await fetch(`${base}/stream`)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    station.start()
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    while ((text.match(/event: sample\n/g) ?? []).length < 2) text += (await reader.read()).value ?? ''
    const events = text.split('\n\n').filter((event) => event.startsWith('event: sample'))
    expect(JSON.parse(events[0].split('data: ')[1])).toMatchObject({ at: 1000, cpu: 0.5 })
    await reader.cancel()
  })

  it('refuses a request from a browser page, and gives it no CORS headers', async () => {
    const { base } = await serve()
    const fromPage = await fetch(`${base}/manifest`, { headers: { origin: 'https://evil.example' } })
    expect(fromPage.status).toBe(403)
    expect(fromPage.headers.get('access-control-allow-origin')).toBeNull()
    expect((await fetch(`${base}/samples`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status).toBe(403)
  })

  it('turns away readers past its cap on streams', async () => {
    const { base } = await serve()
    const open = await Promise.all([...Array(8)].map(() => fetch(`${base}/stream`)))
    expect(open.every((response) => response.status === 200)).toBe(true)
    expect((await fetch(`${base}/stream`)).status).toBe(503)
    await Promise.all(open.map((response) => response.body?.cancel()))
  })

  it('answers 404 for anything else', async () => {
    const { base } = await serve()
    expect((await fetch(`${base}/nothing`)).status).toBe(404)
    expect((await fetch(`${base}/samples`, { method: 'OPTIONS' })).status).toBe(404)
    expect((await fetch(`${base}/samples`, { method: 'POST' })).status).toBe(404)
  })

  it('carries on when a tick fails', async () => {
    let calls = 0
    const station = createStation({
      access: async () => 'allowed',
      sampler: {
        sample: async () => {
          calls += 1
          if (calls === 1) throw new Error('vm_stat hung')
          return { at: calls } as Sample
        },
      },
      manifestPath: null,
      intervalMs: 5,
    })
    const quiet = console.error
    console.error = () => {}
    station.start()
    await untilSampled(station, 1)
    station.stop()
    console.error = quiet
    expect(station.buffer.latest()?.at).toBeGreaterThan(1)
  })
})

describe('station worktrees', () => {
  const usage = [{ path: '/home/dev/repo', branch: 'main', kind: 'worktree' as const, memoryBytes: 1e9, cpu: 0.2 }]

  it('serves the latest worktrees, and streams them', async () => {
    const station = createStation({
      access: async () => 'allowed',
      sampler: fakeSampler(),
      manifestPath: null,
      intervalMs: 10,
      worktrees: { sample: async () => usage },
      worktreesIntervalMs: 10,
    })
    const server = createServer(station.handle)
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    running = { station, server }
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect(await (await fetch(`${base}/worktrees`)).json()).toEqual({ worktrees: [] })

    station.start()
    const response = await fetch(`${base}/stream`)
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    while (!text.includes(`event: worktrees\ndata: ${JSON.stringify(usage)}`)) text += (await reader.read()).value ?? ''
    await reader.cancel()
    expect(await (await fetch(`${base}/worktrees`)).json()).toEqual({ worktrees: usage })
  })
})

describe('station sessions', () => {
  const open = {
    harness: 'claude' as const,
    id: 's1',
    title: 'Fix the build',
    status: 'waiting' as const,
    worktree: '/home/dev/repo',
    branch: 'main',
    startedAt: 1,
    viaT3: false,
  }

  it('serves the sessions, and streams them when a reader connects and when they change', async () => {
    let sessions = [open]
    const station = createStation({
      access: async () => 'allowed',
      sampler: fakeSampler(),
      manifestPath: null,
      sessions: { sample: async () => sessions },
      sessionsIntervalMs: 5,
    })
    const server = createServer(station.handle)
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    running = { station, server }
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    station.start()
    await new Promise((wait) => setTimeout(wait, 30))
    expect(await (await fetch(`${base}/sessions`)).json()).toEqual({ sessions: [open] })

    const reader = (await fetch(`${base}/stream`)).body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    while (!text.includes('event: sessions\n')) text += (await reader.read()).value ?? ''
    await new Promise((wait) => setTimeout(wait, 30))
    sessions = []
    while (!text.includes('event: sessions\ndata: []\n\n')) text += (await reader.read()).value ?? ''
    // Reads that found nothing new sent nothing.
    expect(text.match(/event: sessions\n/g)).toHaveLength(2)
    await reader.cancel()
  })
})
