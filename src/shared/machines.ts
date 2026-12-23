/**
 * Machines PR Dash watches: a devbox, a teammate's box, the laptop it runs on. Each runs a station
 * (src/station) that samples its resources every second. A machine says what else it supports in its
 * manifest, which its station serves; docs/machines.md is the format.
 *
 * Every ratio here is 0 to 1. Times are milliseconds since the epoch.
 */

export const MANIFEST_FORMAT = 'pr-dash.machine/1'

/** The port a station listens on, on every machine. */
export const STATION_PORT = 7311

export const HARNESSES = ['t3', 'orca', 'orchestrator', 'claude', 'codex'] as const
export type HarnessId = (typeof HARNESSES)[number]

export type MachineManifest = {
  format: typeof MANIFEST_FORMAT
  name: string
  /** What sort of machine it is, such as `devbox`. Shown as a tag; nothing depends on it. */
  kind: string
  /** Where its station answers, such as `https://devbox-kieron.example.ts.net:7311`. */
  station: string | null
  /** How to start and stop it: a wake URL taking `action=start|stop|status`. */
  power: { wakeUrl: string } | null
  cost: { perHour: number; currency: string; instance: string | null } | null
  /** The machine stops itself after this long with nothing to do. */
  autoStop: { idleMinutes: number } | null
  /** Where the agents' memory limit slows them down and where it kills them, as shares of all memory. */
  limits: { agentsSlowedAt: number; agentsKilledAt: number } | null
  harnesses: HarnessId[]
}

/**
 * A manifest from untrusted JSON, or null when it is not one. A section that cannot be read is left
 * out rather than losing the rest, so a machine with one bad section keeps what it does support.
 */
export function parseManifest(raw: unknown): MachineManifest | null {
  if (!isRecord(raw) || raw.format !== MANIFEST_FORMAT) return null
  const name = text(raw.name)
  if (!name) return null
  return {
    format: MANIFEST_FORMAT,
    name,
    kind: text(raw.kind) ?? 'machine',
    station: url(raw.station),
    power: section(raw.power, (power) => {
      const wakeUrl = url(power.wakeUrl)
      return wakeUrl ? { wakeUrl } : null
    }),
    cost: section(raw.cost, (cost) =>
      typeof cost.perHour === 'number' && cost.perHour >= 0 && Number.isFinite(cost.perHour)
        ? { perHour: cost.perHour, currency: text(cost.currency) ?? 'USD', instance: text(cost.instance) }
        : null,
    ),
    autoStop: section(raw.autoStop, (auto) => (positive(auto.idleMinutes) ? { idleMinutes: auto.idleMinutes } : null)),
    limits: section(raw.limits, (limits) => {
      const { agentsSlowedAt, agentsKilledAt } = limits
      return ratio(agentsSlowedAt) && ratio(agentsKilledAt) && agentsSlowedAt <= agentsKilledAt ? { agentsSlowedAt, agentsKilledAt } : null
    }),
    harnesses: harnessesOf(raw.harnesses),
  }
}

/**
 * A machine names its harnesses as keys, `{ "t3": {} }`. The copy PR Dash keeps of a manifest is this parsed
 * form, where they are a list, so a list is read too.
 */
function harnessesOf(raw: unknown): HarnessId[] {
  if (Array.isArray(raw)) return HARNESSES.filter((id) => raw.includes(id))
  return isRecord(raw) ? HARNESSES.filter((id) => isRecord(raw[id])) : []
}

export type Capability = 'power' | 'resources' | 'cost' | HarnessId

/** What a machine's manifest turns on, in the order Settings lists them. */
export function capabilities(manifest: MachineManifest): Capability[] {
  return [
    ...(manifest.power ? (['power'] as const) : []),
    ...(manifest.station ? (['resources'] as const) : []),
    ...(manifest.cost ? (['cost'] as const) : []),
    ...manifest.harnesses,
  ]
}

export type DiskSample = {
  mount: string
  usedBytes: number
  totalBytes: number
  /** Share of the disk's inodes in use. Many small files can fill a disk that still has space. Null where unknown. */
  inodes: number | null
}

/** One second of a machine's resources, as its station measured them. */
export type Sample = {
  at: number
  /** Share of all cores busy since the last sample. */
  cpu: number
  cpus: number
  memory: {
    usedBytes: number
    totalBytes: number
    /** What the agents' cgroup holds, on a machine that puts them in one. */
    agentsBytes: number | null
    swapUsedBytes: number
    swapTotalBytes: number
  }
  /** Share of the last 10 seconds in which something waited for the resource ("some avg10"). Null where unknown. */
  pressure: { cpu: number | null; memory: number | null; io: number | null }
  disks: DiskSample[]
  io: { readBytesPerSec: number; writeBytesPerSec: number; readsPerSec: number; writesPerSec: number } | null
  /** Processes the kernel has killed for memory since boot. */
  oomKills: number
  bootedAt: number
}

/** How hard a machine, or one of its resources, is working. */
export type Level = 'fine' | 'busy' | 'struggling'

const ORDER: Level[] = ['fine', 'busy', 'struggling']

function worst(levels: Level[]): Level {
  return levels.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), 'fine' as Level)
}

/** CPU over the last few samples. One busy second is not a busy machine. */
export function cpuLevel(recent: Sample[]): Level {
  const window = recent.slice(-10)
  if (window.length === 0) return 'fine'
  const mean = window.reduce((sum, sample) => sum + sample.cpu, 0) / window.length
  return mean >= 0.95 ? 'struggling' : mean >= 0.8 ? 'busy' : 'fine'
}

/** Memory lines a trace draws, as shares of all memory: where agents are slowed and where they are killed. */
export function memoryLines(manifest: Pick<MachineManifest, 'limits'> | null): { slowed: number; killed: number } {
  return manifest?.limits ? { slowed: manifest.limits.agentsSlowedAt, killed: manifest.limits.agentsKilledAt } : { slowed: 0.85, killed: 0.95 }
}

/**
 * Memory against the agents' limits where the machine has them, and against all of memory too: Docker's
 * containers sit outside the agents' limit and can fill the machine on their own.
 */
export function memoryLevel(sample: Sample, manifest: Pick<MachineManifest, 'limits'> | null): Level {
  const { usedBytes, totalBytes, agentsBytes } = sample.memory
  if (totalBytes <= 0) return 'fine'
  const { slowed } = memoryLines(manifest)
  const all = usedBytes / totalBytes
  const agents = agentsBytes === null ? all : agentsBytes / totalBytes
  if (agents >= slowed || all >= 0.95) return 'struggling'
  if (agents >= slowed - 0.1 || all >= 0.85) return 'busy'
  return 'fine'
}

/** The fullest disk, by space or by inodes. */
export function diskUse(sample: Sample): number {
  return Math.max(0, ...sample.disks.map((disk) => Math.max(disk.totalBytes > 0 ? disk.usedBytes / disk.totalBytes : 0, disk.inodes ?? 0)))
}

export function diskLevel(sample: Sample): Level {
  const used = diskUse(sample)
  return used >= 0.9 ? 'struggling' : used >= 0.8 ? 'busy' : 'fine'
}

/**
 * Time stalled waiting for memory comes before thrashing, and before memory looks full, so it is the
 * earliest sign a machine is in trouble.
 */
export function pressureLevel(sample: Sample): Level {
  const memory = sample.pressure.memory ?? 0
  const io = sample.pressure.io ?? 0
  if (memory >= 0.2 || io >= 0.5) return 'struggling'
  if (memory >= 0.05 || io >= 0.25) return 'busy'
  return 'fine'
}

/** How a machine is coping, from its recent samples, oldest first. */
export function machineLevel(recent: Sample[], manifest: Pick<MachineManifest, 'limits'> | null): Level {
  const latest = recent.at(-1)
  if (!latest) return 'fine'
  return worst([cpuLevel(recent), memoryLevel(latest, manifest), diskLevel(latest), pressureLevel(latest)])
}

/** What the machine's power says, where it can be asked. */
export type PowerState = 'running' | 'starting' | 'stopping' | 'stopped'

export type MachineState = Level | 'starting' | 'stopping' | 'stopped' | 'unreachable'

/** A machine that was told to start this recently, and whose station does not answer yet, is still starting. */
const STARTING_MS = 5 * 60_000

export function machineState(input: {
  power: PowerState | null
  reachable: boolean
  level: Level
  /** When PR Dash last started it, or saw its power go from stopped to running. */
  startedAt: number | null
  now: number
}): MachineState {
  const { power, reachable, level, startedAt, now } = input
  if (power === 'stopped' || power === 'stopping' || power === 'starting') return power
  if (reachable) return level
  if (power === 'running' && startedAt !== null && now - startedAt < STARTING_MS) return 'starting'
  return 'unreachable'
}

const URGENCY: MachineState[] = ['stopped', 'fine', 'starting', 'stopping', 'busy', 'unreachable', 'struggling']

/** The state the Machines button shows: the one most in need of attention. */
export function worstState(states: MachineState[]): MachineState | null {
  if (states.length === 0) return null
  return states.reduce((a, b) => (URGENCY.indexOf(b) > URGENCY.indexOf(a) ? b : a))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function url(value: unknown): string | null {
  const raw = text(value)
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? raw : null
  } catch {
    return null
  }
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function ratio(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value <= 1
}

function section<T>(value: unknown, read: (value: Record<string, unknown>) => T | null): T | null {
  return isRecord(value) ? read(value) : null
}

/**
 * What one git worktree's processes use on a machine, or Docker's containers taken together. `cpu` is a
 * share of the whole machine, as `Sample.cpu` is.
 */
export type WorktreeUsage = {
  path: string | null
  branch: string | null
  kind: 'worktree' | 'docker'
  memoryBytes: number
  cpu: number
}

/** Tokens one model has used. `input` is what it read that was not in its cache, `cacheWrite` what it read and put there. */
/** `model` is empty where the provider does not say which it was. */
export type ModelTokens = { model: string; input: number; cacheRead: number; cacheWrite: number; output: number }

/** A coding agent open on a machine, as its station reports it. No prompt or reply is ever part of it. */
export type OpenSession = {
  /** The program it is open in. */
  harness: 'claude' | 'codex'
  id: string
  title: string
  /** Waiting is for an answer, such as a permission. Idle has finished its turn. */
  status: 'working' | 'waiting' | 'idle'
  /** The git worktree it was started in. Null outside one. */
  worktree: string | null
  branch: string | null
  startedAt: number
  /** T3 Code started it, so it is the engine under one of T3 Code's threads. */
  viaT3: boolean
  /** What it and its subagents have used, by model. Left out where that is not known, and by an older station. */
  tokens?: ModelTokens[]
}

/**
 * What one session used in one hour, with one model and one way of paying. `payer` says who paid and how that is
 * known, as `program/credential/account`: `claude/login/1a2b3c4d` was used by someone signed in to that account. A part
 * that the program did not write down is empty, and is never guessed.
 */
export type UsageRow = {
  /** When the hour starts. */
  hour: number
  payer: string
  /** What ran it, as the program itself names it, such as `claude:t3-code`. */
  tool: string
  /** The repository's folder, or null where the session worked outside one. */
  project: string | null
  session: string
  model: string
  input: number
  cacheRead: number
  /** Everything written to the cache. `cacheWriteLong` is the part of it kept for an hour, which has a price of its own. */
  cacheWrite: number
  cacheWriteLong: number
  output: number
}

/** How much of a plan's allowance is gone. `used` is a share, and `minutes` how long the window is. */
export type PlanWindow = { minutes: number; model: string | null; used: number; resetsAt: number }

/** What an account's plan allows, as its program last heard. `extra` is what is billed on top of the plan, in whole units of its currency. */
export type PlanLimits = {
  payer: string
  plan: string | null
  readAt: number
  windows: PlanWindow[]
  extra: { used: number; limit: number | null; currency: string } | null
  credits: number | null
}

/**
 * The conversation Claude keeps ready for a session's next reply. Each reply renews it. After `until` it is gone, and
 * the next reply reads all of `tokens` afresh, which costs many times as much, or takes that much more of a plan.
 */
export type SessionCache = {
  session: string
  tool: string
  /** The git worktree the session was started in. Null outside one. */
  worktree: string | null
  /** When it was last renewed. */
  at: number
  until: number
  tokens: number
}

/** A heavy command an agent waited for, such as a build. Only what kind of work it was is known, never its words. */
export type Job = {
  at: number
  ms: number
  /** Such as `Go tests`. */
  kind: string
  session: string
  project: string | null
}

/** `caches` has the ones not yet gone. An older station leaves out it, `jobs`, or both. */
export type MachineUsage = { rows: UsageRow[]; limits: PlanLimits[]; caches?: SessionCache[]; jobs?: Job[] }
