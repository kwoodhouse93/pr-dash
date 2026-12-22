import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWorktreeSampler, inDocker, parseProcessTicks, parseResidentBytes, readBranch } from '../src/station/worktrees.ts'

const MB = 1024 ** 2

/** A line of /proc/[pid]/stat, as read on a devbox, with the given user and system ticks. */
const statLine = (name: string, utime: number, stime: number) =>
  `33259 (${name}) S 33229 33259 33229 34816 33259 4194304 101470 26151 118 1 ${utime} ${stime} 16 14 20 0 14 0 159832 40613089280 61710\n`

/** Two worktrees of one repository, and a fake /proc whose processes work in them. */
function machine() {
  const home = mkdtempSync(path.join(tmpdir(), 'pr-dash-worktrees-'))
  const main = path.join(home, 'repo')
  mkdirSync(path.join(main, '.git', 'worktrees', 'feature'), { recursive: true })
  mkdirSync(path.join(main, 'src'))
  writeFileSync(path.join(main, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  const linked = path.join(home, 'feature')
  mkdirSync(linked)
  writeFileSync(path.join(linked, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'feature')}\n`)
  writeFileSync(path.join(main, '.git', 'worktrees', 'feature', 'HEAD'), 'ref: refs/heads/kieron/feature\n')
  const proc = path.join(home, 'proc')
  mkdirSync(proc)

  function spawn(pid: number, options: { cwd?: string; rssMb: number; ticks?: number; cgroup?: string }) {
    const dir = path.join(proc, String(pid))
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'stat'), statLine('node', options.ticks ?? 0, 0))
    writeFileSync(path.join(dir, 'status'), `Name:\tnode\nVmRSS:\t  ${options.rssMb * 1024} kB\n`)
    writeFileSync(path.join(dir, 'cgroup'), options.cgroup ?? '0::/agents.slice/t3code.service\n')
    if (options.cwd) symlinkSync(options.cwd, path.join(dir, 'cwd'))
  }
  const tick = (pid: number, ticks: number) => writeFileSync(path.join(proc, String(pid), 'stat'), statLine('node', ticks, 0))
  return { home, main, linked, proc, spawn, tick }
}

describe('worktree parsing', () => {
  it('reads user and system ticks, even with spaces and brackets in the name', () => {
    expect(parseProcessTicks(statLine('claude', 1143, 542))).toBe(1685)
    expect(parseProcessTicks(statLine('Web Content (x)', 10, 5))).toBe(15)
    expect(parseProcessTicks('')).toBeNull()
  })

  it('reads resident memory', () => {
    expect(parseResidentBytes('Name:\tclaude\nVmRSS:\t  247192 kB\n')).toBe(247192 * 1024)
    expect(parseResidentBytes('Name:\tkthreadd\n')).toBe(0)
  })

  it("knows a container's processes by their cgroup", () => {
    expect(inDocker('0::/system.slice/docker-762ad2562bbd.scope\n')).toBe(true)
    expect(inDocker('12:memory:/docker/762ad2562bbd\n')).toBe(true)
    expect(inDocker('0::/system.slice/docker.service\n')).toBe(false)
    expect(inDocker('0::/agents.slice/t3code.service\n')).toBe(false)
  })

  it("reads a worktree's branch, linked or not", () => {
    const { main, linked, home } = machine()
    expect(readBranch(main)).toBe('main')
    expect(readBranch(linked)).toBe('kieron/feature')
    expect(readBranch(home)).toBeNull()
  })
})

describe('worktree sampler', () => {
  it("groups processes by the worktree they work in, and Docker's together", async () => {
    const { main, linked, proc, spawn } = machine()
    spawn(100, { cwd: path.join(main, 'src'), rssMb: 300 })
    spawn(101, { cwd: main, rssMb: 200 })
    spawn(200, { cwd: linked, rssMb: 80 })
    spawn(300, { cwd: '/', rssMb: 500, cgroup: '0::/system.slice/docker-abc.scope\n' })
    spawn(301, { rssMb: 400, cgroup: '0::/system.slice/docker-def.scope\n' })
    // Another user's process: its working directory cannot be read.
    spawn(400, { rssMb: 900 })
    spawn(500, { cwd: '/', rssMb: 100 })

    const usage = await createWorktreeSampler({ procRoot: proc, cpus: 4 }).sample()
    expect(usage).toEqual([
      { path: null, branch: null, kind: 'docker', memoryBytes: 900 * MB, cpu: 0 },
      { path: main, branch: 'main', kind: 'worktree', memoryBytes: 500 * MB, cpu: 0 },
      { path: linked, branch: 'kieron/feature', kind: 'worktree', memoryBytes: 80 * MB, cpu: 0 },
    ])
  })

  it('gives CPU as a share of the machine since the last walk, and keeps small but busy worktrees', async () => {
    const { main, linked, proc, spawn, tick } = machine()
    spawn(100, { cwd: main, rssMb: 20, ticks: 1000 })
    spawn(200, { cwd: linked, rssMb: 20, ticks: 50 })
    let now = 0
    const sampler = createWorktreeSampler({ procRoot: proc, cpus: 4, now: () => now })
    expect(await sampler.sample()).toEqual([])

    now = 5000
    // 1000 ticks in 5 s is 2 of 4 cores.
    tick(100, 2000)
    tick(200, 51)
    spawn(101, { cwd: main, rssMb: 20, ticks: 200 })
    const usage = await sampler.sample()
    expect(usage).toHaveLength(1)
    expect(usage[0].path).toBe(main)
    expect(usage[0].cpu).toBeCloseTo((1000 + 200) / (5 * 100 * 4))
  })

  it('finds nothing where there is no /proc', async () => {
    expect(await createWorktreeSampler({ procRoot: '/no/such/proc' }).sample()).toEqual([])
  })
})
