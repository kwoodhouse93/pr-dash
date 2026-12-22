/**
 * A Mac's processes and where each is working. macOS has no /proc, so CPU time and memory come from `ps`, and
 * working directories from `lsof`, which reads this user's processes without root.
 */
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import type { ProcessReading } from './worktrees.ts'

/** Under the 5 seconds between reads, so a slow one is over before the next starts. */
const TIMEOUT_MS = 4000

/** What a command printed. `lsof` exits 1 when any process could not be read, having listed the rest. */
function output(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error && (error.killed || !stdout)) reject(error)
      else resolve(stdout)
    })
  })
}

/** Seconds from `ps`'s time column: `977:29.01`, and `1-02:03:04` or `02:03:04` should it ever give hours or days. */
export function parseCpuTime(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text)
  if (!match) return null
  const [, days = 0, hours = 0, minutes, seconds] = match
  return Number(days) * 86_400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
}

/** `lsof -Fn`: a `p<pid>` line for each process, then its working directory on an `n<path>` line. */
export function parseWorkingDirs(text: string): Map<number, string> {
  const dirs = new Map<number, string>()
  let pid = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n/')) dirs.set(pid, line.slice(1))
  }
  return dirs
}

/**
 * The processes in `ps -axo pid=,rss=,time=` with a working directory worth looking in. Apps keep theirs in
 * ~/Library, where looking for a worktree could make macOS ask the user whether to allow it, so those are left out.
 */
export function darwinProcesses(ps: string, lsof: string, home = os.homedir()): ProcessReading[] {
  const dirs = parseWorkingDirs(lsof)
  const library = path.join(home, 'Library')
  return ps.split('\n').flatMap((line) => {
    const [pid, rss, time] = line.trim().split(/\s+/)
    const cpuSeconds = parseCpuTime(time ?? '')
    if (cpuSeconds === null) return []
    const dir = dirs.get(Number(pid)) ?? null
    const cwd = dir === library || dir?.startsWith(`${library}/`) ? null : dir
    return [{ pid: Number(pid), cpuSeconds, docker: false, cwd, memoryBytes: () => Number(rss) * 1024 }]
  })
}

export async function readDarwinProcesses(): Promise<ProcessReading[]> {
  const [ps, lsof] = await Promise.all([
    output('/bin/ps', ['-axo', 'pid=,rss=,time=']),
    output('/usr/sbin/lsof', ['-w', '-a', '-d', 'cwd', '-u', String(process.getuid?.() ?? os.userInfo().uid), '-Fn']),
  ])
  return darwinProcesses(ps, lsof)
}
