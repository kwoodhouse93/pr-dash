import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { type DashboardDb, openDatabase } from '../src/server/db.ts'
import { createMachines, MANIFEST_READ_MS, type MachineDeps, parseTailnet, powerState, STALE_WAKE_URL, type Tailnet } from '../src/server/machines.ts'
import { HOST_MACHINE_ID } from '../src/shared/machine-list.ts'

const WAKE = 'https://wake.example.com/?token=secret'
const STATION = 'https://devbox-kieron.tail1.ts.net:7311'

function manifest(patch: Record<string, unknown> = {}) {
  return { format: 'pr-dash.machine/1', name: 'devbox-kieron', kind: 'devbox', station: STATION, power: { wakeUrl: WAKE }, ...patch }
}

type Call = { url: URL; action: string | null }

/** A fake network: each station answers its manifest, and the wake URL answers with whatever is queued, then `The box is running.` */
function network(stations: Record<string, unknown>) {
  const calls: Call[] = []
  const wakeAnswers: [number, string][] = []
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (url.pathname === '/manifest') {
      const body = stations[url.origin]
      if (body === undefined) throw new TypeError('fetch failed')
      return new Response(JSON.stringify(body), { status: 200 })
    }
    calls.push({ url, action: url.searchParams.get('action') })
    const [status, text] = wakeAnswers.shift() ?? [200, 'The box is running.']
    return new Response(`${text}\n`, { status })
  })
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, wakeAnswers }
}

const tailnet: Tailnet = {
  suffix: 'tail1.ts.net',
  peers: [
    { name: 'devbox-kieron', hostName: 'devbox-kieron', online: true },
    { name: 'devbox-ross', hostName: 'devbox-ross', online: false },
    { name: 'kierons-macbook', hostName: 'Kierons-MacBook', online: true },
  ],
}

describe('machines', () => {
  let dir = ''
  let db: DashboardDb
  let clock = 1_000

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-machines-'))
    db = openDatabase(path.join(dir, 'db.sqlite'))
    clock = 1_000
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function machines(net: ReturnType<typeof network>, deps: Partial<MachineDeps> = {}) {
    return createMachines(db, { fetch: net.fetch, now: () => clock, wait: async () => undefined, tailnet: async () => tailnet, ...deps })
  }

  async function added(net = network({ [STATION]: manifest() })) {
    const service = machines(net)
    await service.add({ name: 'devbox-kieron' })
    return { service, net }
  }

  describe('adding', () => {
    it('adds a devbox by its name on the tailnet, keeping its manifest', async () => {
      const service = machines(network({ [STATION]: manifest({ name: 'kieron-box' }) }))
      const machine = await service.add({ name: 'devbox-kieron' })
      // The manifest's name wins over the one typed.
      expect(machine).toMatchObject({
        id: 'kieron-box',
        name: 'kieron-box',
        kind: 'devbox',
        stationUrl: STATION,
        shown: true,
        alert: true,
        manifestReadAt: 1_000,
      })
      expect(service.list().map((item) => item.id)).toEqual(['kieron-box', HOST_MACHINE_ID])
    })

    it('adds a machine by its station URL without asking Tailscale', async () => {
      const service = machines(network({ 'http://box.lan:7311': manifest({ name: 'box' }) }), { tailnet: async () => null })
      expect(await service.add({ stationUrl: 'http://box.lan:7311/' })).toMatchObject({ name: 'box', stationUrl: 'http://box.lan:7311' })
    })

    it('says so when the station does not answer', async () => {
      await expect(machines(network({})).add({ name: 'devbox-kieron' })).rejects.toThrow(`Nothing answered at ${STATION}`)
      expect(db.machines()).toEqual([])
    })

    it('refuses a manifest it cannot read', async () => {
      await expect(machines(network({ [STATION]: { name: 'devbox-kieron' } })).add({ name: 'devbox-kieron' })).rejects.toThrow('a manifest PR Dash cannot read')
    })

    it('says who to ask when the station does not let this person in', async () => {
      const fetch = (async () => new Response('{}', { status: 403 })) as typeof globalThis.fetch
      await expect(machines(network({}), { fetch }).add({ name: 'devbox-ross' })).rejects.toThrow("answers only the machine's owner")
    })

    it('needs Tailscale only to add by name', async () => {
      const service = machines(network({ [STATION]: manifest() }), { tailnet: async () => null })
      await expect(service.add({ name: 'devbox-kieron' })).rejects.toThrow('Give its station URL instead')
      expect(await service.suggestions()).toEqual([])
    })

    it('suggests devboxes on the tailnet that are not added yet', async () => {
      const { service } = await added()
      expect(await service.suggestions()).toEqual([{ name: 'devbox-ross', online: false }])
    })
  })

  describe('power', () => {
    it('starts a machine through its wake URL, keeping the token', async () => {
      const { service, net } = await added()
      net.wakeAnswers.push([200, 'Starting. T3 Code is usually ready in about a minute.'])
      clock = 5_000
      const machine = await service.power('devbox-kieron', 'start', false)
      expect(machine).toMatchObject({ power: 'starting', startedAt: 5_000, powerCheckedAt: 5_000 })
      const [call] = net.calls
      expect(call!.url.searchParams.get('token')).toBe('secret')
      expect(call!.url.searchParams.get('format')).toBe('text')
      expect(call!.action).toBe('start')
    })

    it('answers a start at once and keeps trying while the machine is still shutting down', async () => {
      const { net } = await added()
      let release = () => {}
      const waits: number[] = []
      const slow = createMachines(db, {
        fetch: net.fetch,
        now: () => clock,
        tailnet: async () => tailnet,
        wait: (ms) => {
          waits.push(ms)
          return new Promise((resolve) => {
            release = resolve
          })
        },
      })
      net.wakeAnswers.push([409, 'Still shutting down.'], [200, 'Starting.'])
      expect(await slow.power('devbox-kieron', 'start', false)).toMatchObject({ power: 'starting', startedAt: 1_000 })
      // The status check during the wait sees it stopping, which is what the start is waiting out.
      net.wakeAnswers.push([200, 'The box is stopping.'])
      await slow.checkPower()
      expect(slow.list()[0]!.power).toBe('starting')
      release()
      await vi.waitFor(() => expect(net.calls.filter((call) => call.action === 'start')).toHaveLength(2))
      expect(waits).toEqual([10_000])
    })

    it('stops a machine only once it is confirmed', async () => {
      const { service, net } = await added()
      await expect(service.power('devbox-kieron', 'stop', false)).rejects.toThrow('Confirm that devbox-kieron should stop')
      expect(net.calls).toEqual([])
      net.wakeAnswers.push([200, 'Stopping.'])
      expect(await service.power('devbox-kieron', 'stop', true)).toMatchObject({ power: 'stopping' })
      expect(net.calls[0]!.action).toBe('stop')
    })

    it('reads the manifest again when the wake URL is refused, and uses the new one', async () => {
      const stations: Record<string, unknown> = { [STATION]: manifest() }
      const { service, net } = await added(network(stations))
      stations[STATION] = manifest({ power: { wakeUrl: 'https://wake.example.com/?token=fresh' } })
      net.wakeAnswers.push([403, 'Wrong or missing token.'], [200, 'Stopping.'])
      expect(await service.power('devbox-kieron', 'stop', true)).toMatchObject({
        power: 'stopping',
        manifest: { power: { wakeUrl: expect.stringContaining('fresh') } },
      })
      expect(net.calls[1]!.url.searchParams.get('token')).toBe('fresh')
    })

    it('says the wake URL is out of date when the station cannot give a new one', async () => {
      const stations: Record<string, unknown> = { [STATION]: manifest() }
      const { service, net } = await added(network(stations))
      delete stations[STATION]
      net.wakeAnswers.push([403, 'Wrong or missing token.'])
      await expect(service.power('devbox-kieron', 'start', false)).rejects.toThrow(STALE_WAKE_URL)
    })

    it('never starts, stops or removes the machine PR Dash runs on', async () => {
      const { service, net } = await added()
      await expect(service.power(HOST_MACHINE_ID, 'stop', true)).rejects.toThrow('PR Dash runs on this machine')
      expect(() => service.remove(HOST_MACHINE_ID)).toThrow('cannot be removed')
      expect(net.calls).toEqual([])
      expect(service.list().at(-1)).toMatchObject({ id: HOST_MACHINE_ID, host: true, kind: 'laptop', manifest: null, power: null })
    })

    it('checks the power of shown machines, and notes when a stopped one starts', async () => {
      const { service, net } = await added()
      net.wakeAnswers.push([200, 'The box is stopped.'])
      await service.checkPower()
      expect(service.list()[0]).toMatchObject({ power: 'stopped', startedAt: null })
      clock = 9_000
      net.wakeAnswers.push([200, 'The box is running.'])
      await service.checkPower()
      expect(service.list()[0]).toMatchObject({ power: 'running', startedAt: 9_000, powerCheckedAt: 9_000 })
      // An answer it cannot read keeps what it knew.
      net.wakeAnswers.push([200, 'Something else.'])
      await service.checkPower()
      expect(service.list()[0]!.power).toBe('running')
      service.setSwitches('devbox-kieron', { shown: false })
      await service.checkPower()
      expect(net.calls.filter((call) => call.action === 'status')).toHaveLength(3)
    })
  })

  describe('reading manifests again', () => {
    const before = { perHour: 0.4662, currency: 'USD', instance: 'm7i.2xlarge' }
    const after = { perHour: 0.5629, currency: 'USD', instance: 'm8a.2xlarge' }
    const reads = (net: ReturnType<typeof network>) => vi.mocked(net.fetch).mock.calls.filter(([url]) => String(url).endsWith('/manifest')).length

    it('picks up a resized machine, keeping its switches', async () => {
      const stations: Record<string, unknown> = { [STATION]: manifest({ cost: before }) }
      const { service } = await added(network(stations))
      service.setSwitches('devbox-kieron', { alert: false })
      stations[STATION] = manifest({ cost: after })
      clock = 5_000
      await service.refreshManifest('devbox-kieron')
      expect(service.list()[0]).toMatchObject({ manifest: { cost: after }, manifestReadAt: 5_000, alert: false })
    })

    it('keeps the copy it has when the station does not answer', async () => {
      const stations: Record<string, unknown> = { [STATION]: manifest({ cost: before }) }
      const { service } = await added(network(stations))
      delete stations[STATION]
      await service.refreshManifest('devbox-kieron')
      expect(service.list()[0]).toMatchObject({ manifest: { cost: before, power: { wakeUrl: WAKE } }, manifestReadAt: 1_000 })
    })

    it('does not add back a machine removed while it was being read', async () => {
      const { service } = await added()
      const reading = service.refreshManifest('devbox-kieron')
      service.remove('devbox-kieron')
      await reading
      expect(service.list().map((machine) => machine.id)).toEqual([HOST_MACHINE_ID])
    })

    it('reads one again after an hour, and waits another hour when it fails', async () => {
      const stations: Record<string, unknown> = { [STATION]: manifest() }
      const { service, net } = await added(network(stations))
      clock += MANIFEST_READ_MS - 1
      await service.refreshOldManifests()
      expect(reads(net)).toBe(1)
      delete stations[STATION]
      clock += 1
      await service.refreshOldManifests()
      await service.refreshOldManifests()
      expect(reads(net)).toBe(2)
      clock += MANIFEST_READ_MS
      await service.refreshOldManifests()
      expect(reads(net)).toBe(3)
    })

    it('leaves hidden and stopped machines alone', async () => {
      const { service, net } = await added()
      clock += MANIFEST_READ_MS
      net.wakeAnswers.push([200, 'The box is stopped.'])
      await service.checkPower()
      await service.refreshOldManifests()
      net.wakeAnswers.push([200, 'The box is running.'])
      await service.checkPower()
      service.setSwitches('devbox-kieron', { shown: false })
      await service.refreshOldManifests()
      expect(reads(net)).toBe(1)
    })
  })

  it('reads every state word the wake URL uses', () => {
    expect(powerState('The box is pending.')).toBe('starting')
    expect(powerState('Starting. T3 Code is usually ready in about a minute.')).toBe('starting')
    expect(powerState('The box is running.')).toBe('running')
    expect(powerState('The box is stopping.')).toBe('stopping')
    expect(powerState('The box is shutting-down.')).toBe('stopping')
    expect(powerState('Still shutting down.')).toBe('stopping')
    expect(powerState('Already stopped.')).toBe('stopped')
    expect(powerState('The box is terminated.')).toBeNull()
  })

  it('reads the tailnet from tailscale status', () => {
    const read = parseTailnet({
      MagicDNSSuffix: 'tail1.ts.net',
      Peer: { a: { HostName: 'devbox-kieron', DNSName: 'devbox-kieron-1.tail1.ts.net.', Online: true }, b: { DNSName: 'nameless.' } },
    })
    expect(read).toEqual({ suffix: 'tail1.ts.net', peers: [{ name: 'devbox-kieron-1', hostName: 'devbox-kieron', online: true }] })
  })

  it('serves the machines through the API', async () => {
    const net = network({ [STATION]: manifest() })
    const app = createApp(db, { loopbackOnly: true, address: 'http://127.0.0.1:4317', machines: machines(net) })
    const call = async (method: string, route: string, body?: unknown) => {
      const response = await app.request(route, {
        method,
        headers: { host: '127.0.0.1:4317', 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    }
    expect((await call('POST', '/api/machines', { name: 'devbox-kieron' })).status).toBe(200)
    expect((await call('GET', '/api/machines/suggestions')).body).toEqual({ suggestions: [{ name: 'devbox-ross', online: false }] })
    expect((await call('POST', '/api/machines/devbox-kieron/power', { action: 'stop' })).status).toBe(400)
    expect((await call('POST', '/api/machines/local/power', { action: 'start' })).status).toBe(409)
    expect((await call('DELETE', '/api/machines/local')).status).toBe(409)
    const switched = await call('PATCH', '/api/machines/local', { shown: false })
    expect(switched.body.machines).toMatchObject([
      { id: 'devbox-kieron', shown: true },
      { id: 'local', shown: false },
    ])
    expect((await call('DELETE', '/api/machines/devbox-kieron')).body.machines).toMatchObject([{ id: 'local' }])
  })
})
