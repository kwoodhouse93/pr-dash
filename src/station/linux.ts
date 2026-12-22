/**
 * A Linux machine's resources, from /proc, /sys/fs/cgroup and statfs. Everything here is readable by an
 * ordinary user. Each parse function takes a file's text; the reader around them turns a missing file
 * into null or 0, because an old kernel has no /proc/pressure and a machine may have no agents' cgroup.
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Sample } from '../shared/machines.ts'
import { readDisks, type PlatformSampler, perSecond, share } from './common.ts'

export type CpuTimes = { busy: number; total: number }

/** The machine's CPU time so far, and its cores. Waiting on disk (iowait) counts as idle, as `top` counts it. */
export function parseStat(text: string): { times: CpuTimes | null; cpus: number; bootedAt: number | null } {
  let times: CpuTimes | null = null
  let cpus = 0
  let bootedAt: number | null = null
  for (const line of text.split('\n')) {
    const [key, ...rest] = line.trim().split(/\s+/)
    if (key === 'cpu') {
      const [user, nice, system, idle, iowait, irq, softirq, steal] = rest.map(Number)
      const busy = user + nice + system + irq + softirq + (steal || 0)
      times = { busy, total: busy + idle + iowait }
    } else if (/^cpu\d+$/.test(key)) cpus += 1
    else if (key === 'btime') bootedAt = Number(rest[0]) * 1000
  }
  return { times, cpus, bootedAt }
}

/** Used memory is what the kernel cannot hand out: MemTotal less MemAvailable, so page cache is not counted. */
export function parseMeminfo(text: string): Omit<Sample['memory'], 'agentsBytes'> {
  const kb = new Map<string, number>()
  for (const line of text.split('\n')) {
    const match = /^(\w+):\s+(\d+)/.exec(line)
    if (match) kb.set(match[1], Number(match[2]) * 1024)
  }
  const total = kb.get('MemTotal') ?? 0
  const swapTotal = kb.get('SwapTotal') ?? 0
  return {
    usedBytes: Math.max(0, total - (kb.get('MemAvailable') ?? total)),
    totalBytes: total,
    swapUsedBytes: Math.max(0, swapTotal - (kb.get('SwapFree') ?? swapTotal)),
    swapTotalBytes: swapTotal,
  }
}

/** The "some avg10" of a /proc/pressure file, as a share. */
export function parsePressure(text: string): number | null {
  const match = /^some\b.*\bavg10=([\d.]+)/m.exec(text)
  return match ? Number(match[1]) / 100 : null
}

export function parseOomKills(vmstat: string): number {
  const match = /^oom_kill (\d+)/m.exec(vmstat)
  return match ? Number(match[1]) : 0
}

export type DiskCounters = { reads: number; writes: number; readBytes: number; writeBytes: number }

const SECTOR = 512
/** Loop, RAM and zram devices are not disks; device-mapper and RAID devices would count their disks' work twice. */
const NOT_A_DISK = /^(loop|ram|zram|dm-|md|sr|fd)/
const PARTITION = /^((nvme\d+n\d+|mmcblk\d+)p\d+|(sd|vd|xvd|hd)[a-z]+\d+)$/

/** Disk work since boot, summed over whole disks: a partition's work is already in its disk's. */
export function parseDiskstats(text: string): DiskCounters {
  const sum: DiskCounters = { reads: 0, writes: 0, readBytes: 0, writeBytes: 0 }
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/)
    const name = fields[2]
    if (fields.length < 10 || NOT_A_DISK.test(name) || PARTITION.test(name)) continue
    sum.reads += Number(fields[3])
    sum.readBytes += Number(fields[5]) * SECTOR
    sum.writes += Number(fields[7])
    sum.writeBytes += Number(fields[9]) * SECTOR
  }
  return sum
}

/**
 * What the agents' cgroup holds that the kernel could not simply drop. memory.current counts page cache,
 * which on a devbox is most of it (git and node_modules reads), so it would show the agents near their limit
 * on an idle machine. Taking the file cache and reclaimable slab off matches how `usedBytes` is measured.
 */
export function parseCgroupMemory(current: string, stat: string | null): number {
  const bytes = Number(current.trim())
  if (!Number.isFinite(bytes)) return 0
  if (!stat) return bytes
  const field = (name: string) => Number(new RegExp(`^${name} (\\d+)`, 'm').exec(stat)?.[1] ?? 0)
  return Math.max(0, bytes - field('file') - field('slab_reclaimable'))
}

function read(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** `root` is where /proc and /sys are found: `/` on a machine, a fixture directory in tests. */
export function createLinuxSampler(options: { disks: string[]; agentsCgroup: string | null; root?: string }): PlatformSampler {
  const root = options.root ?? '/'
  const file = (...parts: string[]) => read(path.join(root, ...parts))
  let last: { at: number; cpu: CpuTimes | null; disk: DiskCounters | null } | null = null

  return {
    async sample(at) {
      const stat = parseStat(file('proc', 'stat') ?? '')
      const diskstats = file('proc', 'diskstats')
      const disk = diskstats === null ? null : parseDiskstats(diskstats)
      const seconds = last ? (at - last.at) / 1000 : 0
      const cpu = stat.times && last?.cpu ? share(stat.times.busy - last.cpu.busy, stat.times.total - last.cpu.total) : 0
      const io =
        disk === null
          ? null
          : {
              readBytesPerSec: perSecond(disk.readBytes, last?.disk?.readBytes, seconds),
              writeBytesPerSec: perSecond(disk.writeBytes, last?.disk?.writeBytes, seconds),
              readsPerSec: perSecond(disk.reads, last?.disk?.reads, seconds),
              writesPerSec: perSecond(disk.writes, last?.disk?.writes, seconds),
            }
      last = { at, cpu: stat.times, disk }

      const cgroup = options.agentsCgroup ? path.join('sys', 'fs', 'cgroup', options.agentsCgroup) : null
      const current = cgroup ? file(cgroup, 'memory.current') : null
      const pressure = (name: string) => {
        const text = file('proc', 'pressure', name)
        return text === null ? null : parsePressure(text)
      }
      return {
        at,
        cpu,
        cpus: stat.cpus || os.availableParallelism(),
        memory: {
          ...parseMeminfo(file('proc', 'meminfo') ?? ''),
          agentsBytes: cgroup && current !== null ? parseCgroupMemory(current, file(cgroup, 'memory.stat')) : null,
        },
        pressure: { cpu: pressure('cpu'), memory: pressure('memory'), io: pressure('io') },
        disks: readDisks(options.disks),
        io,
        oomKills: parseOomKills(file('proc', 'vmstat') ?? ''),
        bootedAt: stat.bootedAt ?? Date.now() - os.uptime() * 1000,
      }
    },
  }
}
