/**
 * A Mac's resources. macOS has no /proc, so memory, swap and pressure come from `vm_stat` and `sysctl`,
 * which any user may run. A command that fails or hangs gives null or 0 for what it measures.
 */
import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'
import { readDisks, type PlatformSampler, share } from './common.ts'

const run = promisify(execFile)
const TIMEOUT_MS = 2000

async function output(command: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run(command, args, { timeout: TIMEOUT_MS })
    return stdout
  } catch {
    return null
  }
}

/**
 * Memory in use as Activity Monitor counts it: active, wired, and what the compressor occupies. Free memory
 * alone says little on a Mac, which fills spare memory with cache and hands it back when asked.
 */
export function parseVmStat(text: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  if (!pageSize) return null
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0)
  return (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * pageSize
}

const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }

/** `sysctl vm.swapusage`: `total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)`. */
export function parseSwapUsage(text: string): { usedBytes: number; totalBytes: number } {
  const size = (name: string) => {
    const match = new RegExp(`${name} = ([\\d.]+)([KMG])`).exec(text)
    return match ? Math.round(Number(match[1]) * UNITS[match[2]]) : 0
  }
  return { usedBytes: size('used'), totalBytes: size('total') }
}

/**
 * macOS gives memory pressure as a level, not a share of time stalled. The levels map onto the shares that
 * PR Dash's rules call fine, busy and struggling, so a warning reads as busy and critical as struggling.
 */
export function pressureFromLevel(text: string | null): number | null {
  const level = Number(text?.trim())
  return level === 1 ? 0 : level === 2 ? 0.1 : level === 4 ? 0.3 : null
}

/** `sysctl kern.boottime`: `{ sec = 1788772854, usec = 527163 } Mon Sep  7 10:20:54 2026`. */
export function parseBootTime(text: string | null): number | null {
  const match = text ? /sec = (\d+), usec = (\d+)/.exec(text) : null
  return match ? Number(match[1]) * 1000 + Math.floor(Number(match[2]) / 1000) : null
}

function cpuTimes(): { busy: number; total: number } {
  let busy = 0
  let total = 0
  for (const { times } of os.cpus()) {
    busy += times.user + times.nice + times.sys + times.irq
    total += times.user + times.nice + times.sys + times.irq + times.idle
  }
  return { busy, total }
}

export function createDarwinSampler(options: { disks: string[] }): PlatformSampler {
  let last: { busy: number; total: number } | null = null

  return {
    async sample(at) {
      const [vmStat, swap, level, boot] = await Promise.all([
        output('vm_stat', []),
        output('sysctl', ['-n', 'vm.swapusage']),
        output('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']),
        output('sysctl', ['-n', 'kern.boottime']),
      ])
      const times = cpuTimes()
      const cpu = last ? share(times.busy - last.busy, times.total - last.total) : 0
      last = times
      const total = os.totalmem()
      const swapUsage = parseSwapUsage(swap ?? '')
      return {
        at,
        cpu,
        cpus: os.availableParallelism(),
        memory: {
          usedBytes: Math.min(total, (vmStat === null ? null : parseVmStat(vmStat)) ?? total - os.freemem()),
          totalBytes: total,
          agentsBytes: null,
          swapUsedBytes: swapUsage.usedBytes,
          swapTotalBytes: swapUsage.totalBytes,
        },
        pressure: { cpu: null, memory: pressureFromLevel(level), io: null },
        disks: readDisks(options.disks, true),
        io: null,
        oomKills: 0,
        bootedAt: parseBootTime(boot) ?? Date.now() - os.uptime() * 1000,
      }
    },
  }
}
