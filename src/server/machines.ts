import { execFile } from 'node:child_process'
import { platform } from 'node:os'
import { HOST_MACHINE_ID, type MachineListing, type MachinePowerAction, type MachineSuggestion } from '../shared/machine-list.ts'
import { type MachineManifest, type PowerState, parseManifest, STATION_PORT } from '../shared/machines.ts'
import type { DashboardDb, MachineSwitches, StoredMachine } from './db.ts'
import { messageOf, Refused } from './errors.ts'

/** How often the power of each shown machine is asked for. */
export const POWER_CHECK_MS = 15_000
/** How often the manifest of each running machine is read again, for a change made while it stays up. */
export const MANIFEST_READ_MS = 60 * 60_000
/** A start refused because the machine is still shutting down is tried again this often, for this long, as `bin/devbox` does. */
export const START_RETRY_MS = 10_000
export const START_RETRY_FOR_MS = 3 * 60_000

const MANIFEST_TIMEOUT_MS = 5_000
const WAKE_TIMEOUT_MS = 15_000
const TAILSCALE_TIMEOUT_MS = 5_000
/** Where the Mac app keeps its CLI, which is not on the PATH unless the user put it there. */
const MAC_TAILSCALE = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

export const STALE_WAKE_URL = 'The wake URL is out of date; read the manifest again once the machine is running.'

export type Tailnet = { suffix: string | null; peers: { name: string; hostName: string; online: boolean }[] }

export type MachineDeps = {
  fetch: typeof fetch
  now: () => number
  wait: (ms: number) => Promise<void>
  /** The tailnet as this machine's Tailscale sees it, or null when there is no Tailscale to ask. */
  tailnet: () => Promise<Tailnet | null>
}

export type Machines = ReturnType<typeof createMachines>

type Power = { power: PowerState | null; checkedAt: number | null; startedAt: number | null; retrying: boolean }

export function createMachines(db: DashboardDb, overrides: Partial<MachineDeps> = {}) {
  const deps: MachineDeps = {
    fetch: (...args) => fetch(...args),
    now: Date.now,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    tailnet: readTailnet,
    ...overrides,
  }
  // Power is what the wake URLs last said. It is soon asked again after a restart, so it is not worth a table.
  const powers = new Map<string, Power>()
  const powerOf = (name: string): Power => powers.get(name) ?? { power: null, checkedAt: null, startedAt: null, retrying: false }

  /** When each manifest was last asked for, so one that cannot be read waits its turn again rather than being asked for every tick. */
  const manifestAsked = new Map<string, number>()

  function record(name: string, power: PowerState) {
    const before = powerOf(name)
    // While a start is being retried, the machine shutting down is what is being waited out, not news.
    const now = before.retrying && (power === 'stopping' || power === 'stopped') ? 'starting' : power
    const woke = before.power === 'stopped' && (now === 'starting' || now === 'running')
    powers.set(name, { ...before, power: now, checkedAt: deps.now(), startedAt: woke ? deps.now() : before.startedAt })
  }

  function listing(machine: StoredMachine): MachineListing {
    const { power, checkedAt, startedAt } = powerOf(machine.name)
    const { name, manifest, stationUrl, shown, alert, manifestReadAt } = machine
    return {
      id: name,
      name,
      kind: manifest.kind,
      host: false,
      manifest,
      stationUrl,
      shown,
      alert,
      power: manifest.power ? power : null,
      powerCheckedAt: manifest.power ? checkedAt : null,
      startedAt,
      manifestReadAt,
    }
  }

  function hostListing(): MachineListing {
    const { shown, alert } = db.hostSwitches()
    const name = platform() === 'darwin' ? 'This Mac' : 'This machine'
    const empty = { manifest: null, stationUrl: null, power: null, powerCheckedAt: null, startedAt: null, manifestReadAt: null }
    return { id: HOST_MACHINE_ID, name, kind: 'laptop', host: true, shown, alert, ...empty }
  }

  function stored(id: string): StoredMachine {
    if (id === HOST_MACHINE_ID) throw new Refused('PR Dash runs on this machine, so it is always listed and is never started or stopped from here.', 409)
    const machine = db.machines().find((item) => item.name === id)
    if (!machine) throw new Refused('That machine is not added.', 404)
    return machine
  }

  async function readManifest(station: string): Promise<MachineManifest> {
    let response: Response
    try {
      response = await deps.fetch(`${station}/manifest`, { signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS) })
    } catch {
      throw new Refused(`Nothing answered at ${station}. Check the machine is running and its station is served to the tailnet.`, 503)
    }
    if (response.status === 403) {
      throw new Refused(`The station at ${station} answers only the machine's owner. They can let you in by adding your Tailscale login to STATION_ALLOW.`, 409)
    }
    if (response.status === 404) throw new Refused(`The station at ${station} has no manifest to serve.`, 409)
    if (!response.ok) throw new Refused(`The station at ${station} answered ${response.status}.`, 503)
    const manifest = parseManifest(await response.json().catch(() => null))
    if (!manifest) throw new Refused(`The station at ${station} sent a manifest PR Dash cannot read.`, 409)
    if (manifest.name === HOST_MACHINE_ID) throw new Refused(`A machine cannot be called ${HOST_MACHINE_ID}.`, 409)
    return manifest
  }

  async function wake(wakeUrl: string, action: MachinePowerAction | 'status'): Promise<{ status: number; text: string }> {
    // Set on the URL as parameters, so the token already on it is kept however the URL is written.
    const url = new URL(wakeUrl)
    url.searchParams.set('action', action)
    url.searchParams.set('format', 'text')
    try {
      const response = await deps.fetch(url, { signal: AbortSignal.timeout(WAKE_TIMEOUT_MS) })
      return { status: response.status, text: (await response.text()).trim() }
    } catch (error) {
      throw new Refused(`The wake URL did not answer: ${messageOf(error)}`, 503)
    }
  }

  /** A wake call that, when the token is refused, reads the manifest again for a new one and tries once more. */
  async function wakeChecked(machine: StoredMachine, action: MachinePowerAction) {
    const first = await wake(machine.manifest.power!.wakeUrl, action)
    if (first.status !== 403) return first
    // A stopped machine's station cannot answer, so this mostly helps a running machine being stopped.
    const fresh = await readManifest(machine.stationUrl).catch(() => null)
    if (fresh?.power && fresh.power.wakeUrl !== machine.manifest.power!.wakeUrl) {
      db.saveMachine({ name: machine.name, manifest: fresh, manifestReadAt: deps.now(), stationUrl: machine.stationUrl })
      const again = await wake(fresh.power.wakeUrl, action)
      if (again.status !== 403) return again
    }
    throw new Refused(STALE_WAKE_URL, 409)
  }

  async function retryStart(machine: StoredMachine) {
    powers.set(machine.name, { ...powerOf(machine.name), retrying: true })
    try {
      for (let waited = 0; waited < START_RETRY_FOR_MS; waited += START_RETRY_MS) {
        await deps.wait(START_RETRY_MS)
        const answer = await wakeChecked(stored(machine.name), 'start')
        if (answer.status === 409) continue
        if (answer.status === 200) record(machine.name, powerState(answer.text) ?? 'starting')
        return
      }
    } catch {
      // The machine may have been removed, or its wake URL gone stale. The next status check says where it stands.
    } finally {
      if (powers.has(machine.name)) powers.set(machine.name, { ...powerOf(machine.name), retrying: false })
    }
  }

  async function checkOne(machine: StoredMachine) {
    const answer = await wake(machine.manifest.power!.wakeUrl, 'status').catch(() => null)
    const state = answer?.status === 200 ? powerState(answer.text) : null
    // An answer that cannot be read keeps what was known.
    if (state) record(machine.name, state)
  }

  /** Asks every shown machine with a wake URL how it is. */
  async function checkPower(): Promise<void> {
    const due = db.machines().filter((machine) => machine.shown && machine.manifest.power)
    await Promise.all(due.map(checkOne))
  }

  /**
   * Reads a machine's manifest again without being asked to. One that cannot be read keeps the copy there is, since
   * that copy can still start the machine.
   */
  async function refreshManifest(id: string): Promise<void> {
    const machine = db.machines().find((item) => item.name === id)
    if (!machine) return
    manifestAsked.set(id, deps.now())
    const manifest = await readManifest(machine.stationUrl).catch(() => null)
    // It may have been removed meanwhile, and saving would add it back.
    if (!manifest || !db.machines().some((item) => item.name === id && item.stationUrl === machine.stationUrl)) return
    db.saveMachine({ name: id, manifest, manifestReadAt: deps.now(), stationUrl: machine.stationUrl })
  }

  /** Reads again the manifest of each shown machine that has not been read for an hour. A stopped one cannot answer. */
  async function refreshOldManifests(): Promise<void> {
    const due = db.machines().filter((machine) => {
      const last = Math.max(machine.manifestReadAt, manifestAsked.get(machine.name) ?? 0)
      return machine.shown && powerOf(machine.name).power !== 'stopped' && deps.now() - last >= MANIFEST_READ_MS
    })
    await Promise.all(due.map((machine) => refreshManifest(machine.name)))
  }

  let checking: Promise<void> | null = null

  return {
    list(): MachineListing[] {
      return [...db.machines().map(listing), hostListing()]
    },

    async suggestions(): Promise<MachineSuggestion[]> {
      const tailnet = await deps.tailnet()
      if (!tailnet) return []
      const added = db.machines()
      const isAdded = (name: string) => added.some((machine) => machine.name === name || new URL(machine.stationUrl).hostname.startsWith(`${name}.`))
      return tailnet.peers
        .filter((peer) => peer.hostName.toLowerCase().startsWith('devbox-') && !isAdded(peer.name))
        .map((peer) => ({ name: peer.name, online: peer.online }))
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    /** Adds a machine by its name on the tailnet, or by its station's URL. The name in its manifest is the one kept. */
    async add(input: { name?: unknown; stationUrl?: unknown }): Promise<MachineListing> {
      const station = await stationFor(input, deps)
      const manifest = await readManifest(station)
      if (db.machines().some((machine) => machine.name === manifest.name)) throw new Refused(`${manifest.name} is added already.`, 409)
      db.saveMachine({ name: manifest.name, manifest, manifestReadAt: deps.now(), stationUrl: station })
      return listing(stored(manifest.name))
    },

    async readAgain(id: string): Promise<MachineListing> {
      const machine = stored(id)
      const manifest = await readManifest(machine.stationUrl)
      db.saveMachine({ name: machine.name, manifest, manifestReadAt: deps.now(), stationUrl: machine.stationUrl })
      return listing(stored(id))
    },

    remove(id: string) {
      if (id === HOST_MACHINE_ID) throw new Refused('PR Dash runs on this machine, so it cannot be removed.', 409)
      db.forgetMachine(stored(id).name)
      powers.delete(id)
      manifestAsked.delete(id)
    },

    setSwitches(id: string, switches: MachineSwitches): MachineListing {
      if (id === HOST_MACHINE_ID) {
        db.setHostSwitches(switches)
        return hostListing()
      }
      db.setMachineSwitches(stored(id).name, switches)
      return listing(stored(id))
    },

    /**
     * Starts or stops a machine through its wake URL. A start answers at once; a machine still shutting down is
     * tried again in the background until it starts.
     */
    async power(id: string, action: MachinePowerAction, confirm: boolean): Promise<MachineListing> {
      const machine = stored(id)
      if (!machine.manifest.power) throw new Refused(`${machine.name}'s manifest has no wake URL, so PR Dash cannot start or stop it.`, 409)
      if (action === 'stop' && !confirm) throw new Refused(`Confirm that ${machine.name} should stop. Its agents stop with it.`)
      const answer = await wakeChecked(machine, action)
      if (action === 'start' && answer.status === 409) {
        record(machine.name, 'starting')
        powers.set(machine.name, { ...powerOf(machine.name), startedAt: deps.now() })
        void retryStart(machine)
      } else if (answer.status !== 200) {
        throw new Refused(`The wake URL answered ${answer.status}${answer.text ? `: ${answer.text}` : '.'}`, 503)
      } else if (action === 'start') {
        const state = powerState(answer.text) ?? 'starting'
        record(machine.name, state)
        if (state === 'starting') powers.set(machine.name, { ...powerOf(machine.name), startedAt: deps.now() })
      } else {
        record(machine.name, powerState(answer.text) ?? 'stopping')
      }
      return listing(stored(id))
    },

    checkPower,
    refreshManifest,
    refreshOldManifests,

    /** Checks power, and for manifests not read lately, now and every so often. A tick is skipped while the last is still waiting on a slow wake URL. */
    startWatch(everyMs = POWER_CHECK_MS): () => void {
      const tick = () => {
        if (checking) return
        checking = checkPower()
          .then(refreshOldManifests)
          .catch(() => undefined)
          .finally(() => {
            checking = null
          })
      }
      tick()
      const timer = setInterval(tick, everyMs)
      return () => clearInterval(timer)
    },
  }
}

/** The power state a wake URL's one line of text names, or null when it names none. */
export function powerState(text: string): PowerState | null {
  const said = text.toLowerCase()
  if (/\b(pending|starting)\b/.test(said)) return 'starting'
  if (/\b(stopping|shutting[- ]down)\b/.test(said)) return 'stopping'
  if (/\bstopped\b/.test(said)) return 'stopped'
  if (/\brunning\b/.test(said)) return 'running'
  return null
}

async function stationFor(input: { name?: unknown; stationUrl?: unknown }, deps: MachineDeps): Promise<string> {
  if (typeof input.stationUrl === 'string' && input.stationUrl.trim()) {
    const raw = input.stationUrl.trim()
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      throw new Refused('Give the station URL in full, such as https://devbox-kieron.example.ts.net:7311.')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Refused('A station URL starts with https:// or http://.')
    return url.origin
  }
  const name = typeof input.name === 'string' ? input.name.trim().toLowerCase() : ''
  if (!name) throw new Refused('Give a machine name or a station URL.')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Refused('Give a name as it is on the tailnet, such as devbox-kieron, or the station URL.')
  const tailnet = await deps.tailnet()
  if (!tailnet?.suffix) throw new Refused(`Tailscale is not running here, so ${name} cannot be found by name. Give its station URL instead.`, 503)
  return `https://${name}.${tailnet.suffix}:${STATION_PORT}`
}

/** `tailscale status --json`, read. */
export function parseTailnet(raw: unknown): Tailnet | null {
  if (!raw || typeof raw !== 'object') return null
  const status = raw as { MagicDNSSuffix?: unknown; Peer?: unknown }
  const suffix = typeof status.MagicDNSSuffix === 'string' && status.MagicDNSSuffix ? status.MagicDNSSuffix.replace(/\.$/, '') : null
  const peers = status.Peer && typeof status.Peer === 'object' ? Object.values(status.Peer as Record<string, unknown>) : []
  return {
    suffix,
    peers: peers.flatMap((peer) => {
      const { HostName, DNSName, Online } = (peer ?? {}) as { HostName?: unknown; DNSName?: unknown; Online?: unknown }
      if (typeof HostName !== 'string' || !HostName) return []
      // The DNS name is what the machine answers to; the host name can differ when two machines share one.
      const label = typeof DNSName === 'string' ? DNSName.split('.')[0] : ''
      return [{ name: (label || HostName).toLowerCase(), hostName: HostName, online: Online === true }]
    }),
  }
}

async function readTailnet(): Promise<Tailnet | null> {
  const commands = process.env.TAILSCALE_BIN ? [process.env.TAILSCALE_BIN] : ['tailscale', ...(platform() === 'darwin' ? [MAC_TAILSCALE] : [])]
  for (const file of commands) {
    try {
      return parseTailnet(JSON.parse(await run(file, ['status', '--json'])))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      return null
    }
  }
  return null
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: TAILSCALE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
  })
}
