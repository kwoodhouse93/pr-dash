/**
 * Which worktrees are using a machine: every process grouped by the git worktree it is working in, so a
 * devbox running out of memory shows which piece of work is to blame. Docker's containers are one group,
 * since their processes run elsewhere in the filesystem.
 */
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WorktreeUsage } from '../shared/machines.ts'
import { readDarwinProcesses } from './darwin-processes.ts'

/** Linux counts CPU time in ticks of 1/100 s. */
const TICKS_PER_SECOND = 100
/** Smaller groups are left out unless they are busy, so the list shows what matters. */
const MIN_MEMORY_BYTES = 50 * 1024 ** 2
const MIN_CPU = 0.01

export type WorktreeSampler = { sample(): Promise<WorktreeUsage[]> }

/** A process as either platform reads it. Its memory is asked for only once it is known to count. */
export type ProcessReading = { pid: number; cpuSeconds: number; docker: boolean; cwd: string | null; memoryBytes: () => number }
/** Every process on the machine. CPU time is counted from when each one started. */
export type ReadProcesses = () => ProcessReading[] | Promise<ProcessReading[]>

/** User and system CPU ticks from /proc/[pid]/stat. The name in brackets may hold spaces, so fields count from its end. */
export function parseProcessTicks(stat: string): number | null {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const ticks = Number(fields[11]) + Number(fields[12])
  return Number.isFinite(ticks) ? ticks : null
}

/** Resident memory from /proc/[pid]/status. Kernel threads have none. */
export function parseResidentBytes(status: string): number {
  return Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * 1024
}

/** Docker puts each container in `docker-<id>.scope` under systemd, or `/docker/<id>` without it. */
export function inDocker(cgroup: string): boolean {
  return cgroup.includes('docker-') || cgroup.includes('/docker/')
}

/** The branch a worktree has checked out, or null when it is detached or unreadable. */
export function readBranch(root: string): string | null {
  const dotGit = path.join(root, '.git')
  try {
    let gitDir = dotGit
    // A linked worktree's .git is a file pointing at its own directory inside the main repository's.
    if (!statSync(dotGit).isDirectory()) {
      const pointer = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]
      if (!pointer) return null
      gitDir = path.resolve(root, pointer.trim())
    }
    return /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(path.join(gitDir, 'HEAD'), 'utf8'))?.[1].trim() ?? null
  } catch {
    return null
  }
}

/** The git worktree a directory is inside, or null outside one. */
export function worktreeRoot(dir: string): string | null {
  for (let at = dir; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, '.git'))) return at
    if (path.dirname(at) === at) return null
  }
}

function read(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** Every process in /proc. */
function readProc(procRoot: string): ProcessReading[] {
  return readdirSafe(procRoot).flatMap((name) => {
    const pid = Number(name)
    if (!Number.isInteger(pid)) return []
    const dir = path.join(procRoot, name)
    const ticks = parseProcessTicks(read(path.join(dir, 'stat')) ?? '')
    if (ticks === null) return []
    const docker = inDocker(read(path.join(dir, 'cgroup')) ?? '')
    return [
      {
        pid,
        cpuSeconds: ticks / TICKS_PER_SECOND,
        docker,
        cwd: docker ? null : cwdOf(dir),
        memoryBytes: () => parseResidentBytes(read(path.join(dir, 'status')) ?? ''),
      },
    ]
  })
}

/**
 * Reads every process each time it is asked. `procRoot` and `processes` are injectable for tests. CPU is the time a
 * process used since the last read; a process first seen after the first read started since then, so all of its counts.
 */
export function createWorktreeSampler(options: { procRoot?: string; processes?: ReadProcesses; now?: () => number; cpus?: number } = {}): WorktreeSampler {
  const onMac = !options.procRoot && process.platform === 'darwin'
  const processes = options.processes ?? (onMac ? readDarwinProcesses : () => readProc(options.procRoot ?? '/proc'))
  const now = options.now ?? Date.now
  const cpus = options.cpus ?? os.availableParallelism()
  const roots = new Map<string, string | null>()
  let last: { at: number; cpuSeconds: Map<number, number> } | null = null

  /** The worktree a directory is inside. Agents sit in the same few directories, so answers are remembered. */
  function worktreeOf(dir: string): string | null {
    const known = roots.get(dir)
    if (known !== undefined) return known
    const parent = path.dirname(dir)
    const root = existsSync(path.join(dir, '.git')) ? dir : parent === dir ? null : worktreeOf(parent)
    // Directories come and go with worktrees; starting over now and then keeps this from growing for ever.
    if (roots.size > 10_000) roots.clear()
    roots.set(dir, root)
    return root
  }

  return {
    async sample() {
      const found = await processes()
      const at = now()
      const cpuSeconds = new Map<number, number>()
      const groups = new Map<string, WorktreeUsage>()
      const seconds = last ? (at - last.at) / 1000 : 0

      for (const item of found) {
        cpuSeconds.set(item.pid, item.cpuSeconds)
        const key = item.docker ? 'docker' : item.cwd ? worktreeOf(item.cwd) : null
        if (!key) continue
        const group = groups.get(key) ?? {
          path: item.docker ? null : key,
          branch: null,
          kind: item.docker ? 'docker' : 'worktree',
          memoryBytes: 0,
          cpu: 0,
        }
        group.memoryBytes += item.memoryBytes()
        if (last && seconds > 0) group.cpu += Math.max(0, item.cpuSeconds - (last.cpuSeconds.get(item.pid) ?? 0)) / (seconds * cpus)
        groups.set(key, group)
      }
      last = { at, cpuSeconds }

      return [...groups.values()]
        .filter((group) => group.memoryBytes >= MIN_MEMORY_BYTES || group.cpu > MIN_CPU)
        .map((group) => ({ ...group, cpu: Math.min(1, group.cpu), branch: group.path ? readBranch(group.path) : null }))
        .sort((a, b) => b.memoryBytes - a.memoryBytes)
    },
  }
}

/** Where a process is working. Another user's processes cannot be read without root, and are skipped. */
function cwdOf(processDir: string): string | null {
  try {
    return readlinkSync(path.join(processDir, 'cwd'))
  } catch {
    return null
  }
}

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
