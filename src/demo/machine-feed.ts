import type { Connect } from '../server/machine-streams.ts'
import { HISTORY_MS } from '../server/machine-streams.ts'
import type { ModelTokens, OpenSession, Sample, WorktreeUsage } from '../shared/machines.ts'

// Invented readings for the demo's machines, so the Machines page moves as a real one would.
// devbox-ada climbs towards struggling over a minute, stays there a while and falls back; the rest are calm.

const GB = 1024 ** 3
const HOUR = 60 * 60_000
/** devbox-ada's climb, top and fall, in seconds, round and round. */
const CYCLE_S = 150
const CLIMB_S = 60
const TOP_S = 40
/** Where in its cycle devbox-ada starts, so a picture taken as the demo opens finds it near the top. */
const START_S = 50

/** What an agent would have used in this many minutes of work: mostly its own conversation, read again for each reply. */
export function demoTokens(model: string, minutes: number): ModelTokens[] {
  return [{ model, input: minutes * 310, cacheRead: minutes * 58_000, cacheWrite: minutes * 2_900, output: minutes * 640 }]
}

type Shape = {
  cpus: number
  memoryGb: number
  /** Each is a share at a moment `t` seconds into the demo. */
  cpu: (t: number) => number
  memory: (t: number) => number
  disk: number
  /** How long it had been up when the demo opened, or null for one that boots when it is started. */
  bootedAgo: number | null
  worktrees?: WorktreeUsage[]
  /** Agents open in a terminal, given when the demo opened. */
  open?: (started: number) => OpenSession[]
}

/** A wobble that looks like noise but is the same every run. */
const wobble = (t: number, seed: number) => Math.sin(t / 3.1 + seed) * 0.5 + Math.sin(t / 1.3 + seed * 2.7) * 0.3 + Math.sin(t / 7.7 + seed * 1.9) * 0.2

/** 0 when devbox-ada is calm, 1 at the top of its climb. */
function strain(t: number): number {
  const at = (((t + START_S) % CYCLE_S) + CYCLE_S) % CYCLE_S
  if (at < CLIMB_S) return at / CLIMB_S
  if (at < CLIMB_S + TOP_S) return 1
  return Math.max(0, 1 - (at - CLIMB_S - TOP_S) / (CYCLE_S - CLIMB_S - TOP_S))
}

const SHAPES: Record<string, Shape> = {
  'devbox-ada': {
    cpus: 8,
    memoryGb: 32,
    cpu: (t) => 0.3 + 0.68 * strain(t) + 0.05 * wobble(t, 1),
    memory: (t) => 0.46 + 0.42 * strain(t) + 0.008 * wobble(t, 2),
    disk: 0.63,
    bootedAgo: 3 * HOUR + 12 * 60_000,
    worktrees: [
      { path: '/home/ada/code/api', branch: 'ada/usage-counters', kind: 'worktree', memoryBytes: 11.2 * GB, cpu: 0.41 },
      { path: '/home/ada/worktrees/api/rate-limit-by-key', branch: 'ada/rate-limit-by-key', kind: 'worktree', memoryBytes: 7.8 * GB, cpu: 0.29 },
      { path: '/home/ada/worktrees/ledger/import', branch: 'feat/ledger-import', kind: 'worktree', memoryBytes: 5.1 * GB, cpu: 0.18 },
      { path: null, branch: null, kind: 'docker', memoryBytes: 2.9 * GB, cpu: 0.05 },
    ],
    // The program under the thread in T3 Code, which is listed as the thread.
    open: (started) => [
      {
        harness: 'claude',
        id: 'demo-ledger-engine',
        title: 'Import ledger entries from CSV',
        status: 'waiting',
        worktree: '/home/ada/worktrees/ledger/import',
        branch: 'feat/ledger-import',
        startedAt: started - 40 * 60_000,
        viaT3: true,
        tokens: demoTokens('claude-opus-5-6', 26),
      },
    ],
  },
  'devbox-milton': {
    cpus: 4,
    memoryGb: 16,
    cpu: (t) => 0.14 + 0.06 * wobble(t, 3),
    memory: (t) => 0.31 + 0.01 * wobble(t, 4),
    disk: 0.44,
    bootedAgo: 26 * HOUR,
    open: (started) => [
      {
        harness: 'claude',
        id: 'demo-claude',
        title: 'Try the importer on last month’s statements',
        status: 'waiting',
        worktree: '/home/milton/code/ledger',
        branch: 'main',
        startedAt: started - 48 * 60_000,
        viaT3: false,
        tokens: demoTokens('claude-opus-5-6', 33),
      },
      {
        harness: 'codex',
        id: 'demo-codex',
        title: 'Speed up the statement parser',
        status: 'working',
        worktree: '/home/milton/worktrees/ledger/parser',
        branch: 'spike/parser',
        startedAt: started - 11 * 60_000,
        viaT3: false,
        tokens: demoTokens('gpt-6.1-sol', 11),
      },
    ],
  },
  'devbox-spare': {
    cpus: 4,
    memoryGb: 16,
    cpu: (t) => 0.08 + 0.04 * wobble(t, 7),
    memory: (t) => 0.18 + 0.01 * wobble(t, 8),
    disk: 0.29,
    bootedAgo: null,
  },
  local: {
    cpus: 12,
    memoryGb: 36,
    cpu: (t) => 0.22 + 0.08 * wobble(t, 5),
    memory: (t) => 0.58 + 0.01 * wobble(t, 6),
    disk: 0.57,
    bootedAgo: 5 * 24 * HOUR,
    open: (started) => [
      {
        harness: 'codex',
        id: 'demo-search',
        title: 'Make search forgive typos',
        status: 'working',
        worktree: '/Users/ada/code/web',
        branch: 'spike/search-typos',
        startedAt: started - 6 * 60_000,
        viaT3: false,
        tokens: demoTokens('gpt-6.1-sol', 6),
      },
    ],
  },
}

const clamp = (share: number) => Math.min(1, Math.max(0, share))

function sampleOf(shape: Shape, at: number, started: number, bootedAt: number): Sample {
  const t = (at - started) / 1000
  const totalBytes = shape.memoryGb * GB
  const usedBytes = Math.round(clamp(shape.memory(t)) * totalBytes)
  return {
    at,
    cpu: clamp(shape.cpu(t)),
    cpus: shape.cpus,
    // The agents hold most of what is used; the rest is the system and Docker.
    memory: { usedBytes, totalBytes, agentsBytes: Math.round(usedBytes * 0.92), swapUsedBytes: 0, swapTotalBytes: 0 },
    pressure: { cpu: null, memory: null, io: null },
    disks: [{ mount: '/', usedBytes: shape.disk * 500 * GB, totalBytes: 500 * GB, inodes: 0.2 }],
    io: null,
    oomKills: 0,
    bootedAt,
  }
}

/** Plays a demo machine: two minutes of past readings at once, then one a second, and its worktrees every few. */
export function demoStations(started: number): Connect {
  return (machine, events) => {
    const shape = SHAPES[machine.id]
    if (!shape) return { stop() {} }
    const now = Date.now()
    const bootedAt = shape.bootedAgo === null ? now : started - shape.bootedAgo
    const from = shape.bootedAgo === null ? now : now - HISTORY_MS + 1000
    for (let at = from; at <= now; at += 1000) events.sample(sampleOf(shape, at, started, bootedAt))
    events.worktrees(shape.worktrees ?? [])
    events.open(shape.open?.(started) ?? [])
    const timers = [
      setInterval(() => events.sample(sampleOf(shape, Date.now(), started, bootedAt)), 1000),
      setInterval(() => events.worktrees(shape.worktrees ?? []), 5000),
    ]
    return { stop: () => timers.forEach(clearInterval) }
  }
}
