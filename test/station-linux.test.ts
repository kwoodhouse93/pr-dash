import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLinuxSampler, parseCgroupMemory, parseDiskstats, parseMeminfo, parseOomKills, parsePressure, parseStat } from '../src/station/linux.ts'

/** Read from a devbox (Ubuntu, 8 cores, 32 GB, a root and a data disk) while agents were working. */
const DEVBOX = path.join(import.meta.dirname, 'fixtures/station/devbox')
const fixture = (file: string) => readFileSync(path.join(DEVBOX, file), 'utf8')

describe('linux parsing', () => {
  it('reads CPU time, cores and boot time from /proc/stat', () => {
    const { times, cpus, bootedAt } = parseStat(fixture('proc/stat'))
    expect(cpus).toBe(8)
    expect(bootedAt).toBe(1797931529000)
    // user nice system irq softirq steal are busy; idle and iowait are not.
    expect(times).toEqual({ busy: 893610 + 478 + 108839 + 0 + 352 + 46, total: 893610 + 478 + 108839 + 352 + 46 + 3204346 + 34423 })
  })

  it('counts memory the kernel could not hand out, not page cache', () => {
    expect(parseMeminfo(fixture('proc/meminfo'))).toEqual({
      usedBytes: (32309376 - 27305328) * 1024,
      totalBytes: 32309376 * 1024,
      swapUsedBytes: (8388604 - 8121924) * 1024,
      swapTotalBytes: 8388604 * 1024,
    })
  })

  it('reads "some avg10" as a share', () => {
    expect(parsePressure(fixture('proc/pressure/cpu'))).toBeCloseTo(0.4023)
    expect(parsePressure(fixture('proc/pressure/memory'))).toBe(0)
    expect(parsePressure(fixture('proc/pressure/io'))).toBeCloseTo(0.0004)
    expect(parsePressure('')).toBeNull()
  })

  it('reads OOM kills', () => {
    expect(parseOomKills(fixture('proc/vmstat'))).toBe(0)
    expect(parseOomKills('pgfault 10\noom_kill 3\n')).toBe(3)
    expect(parseOomKills('')).toBe(0)
  })

  it('sums disk work over whole disks, skipping partitions and loop devices', () => {
    expect(parseDiskstats(fixture('proc/diskstats'))).toEqual({
      reads: 429653 + 28198,
      readBytes: (20271258 + 2549359) * 512,
      writes: 521649 + 5571,
      writeBytes: (126751408 + 1290939) * 512,
    })
    const sata = ['8 0 sda 10 0 100 0 20 0 200 0 0 0 0', '8 1 sda1 10 0 100 0 20 0 200 0 0 0 0', '253 0 dm-0 10 0 100 0 20 0 200 0 0 0 0']
    expect(parseDiskstats(sata.join('\n'))).toEqual({ reads: 10, readBytes: 100 * 512, writes: 20, writeBytes: 200 * 512 })
  })

  it("takes the agents' page cache off their cgroup's memory", () => {
    const current = fixture('sys/fs/cgroup/agents.slice/memory.current')
    const stat = fixture('sys/fs/cgroup/agents.slice/memory.stat')
    expect(parseCgroupMemory(current, stat)).toBe(25039691776 - 20219011072 - 1449052840)
    expect(parseCgroupMemory('4096\n', null)).toBe(4096)
  })
})

describe('linux sampler', () => {
  function copyOfDevbox() {
    const root = mkdtempSync(path.join(tmpdir(), 'pr-dash-station-'))
    cpSync(DEVBOX, root, { recursive: true })
    return root
  }

  it('measures a devbox, with rates of 0 on the first tick', async () => {
    const sampler = createLinuxSampler({ disks: [tmpdir()], agentsCgroup: 'agents.slice', root: DEVBOX })
    const sample = await sampler.sample(1_000)
    expect(sample).toMatchObject({
      at: 1_000,
      cpu: 0,
      cpus: 8,
      memory: { usedBytes: (32309376 - 27305328) * 1024, agentsBytes: 25039691776 - 20219011072 - 1449052840 },
      io: { readBytesPerSec: 0, writeBytesPerSec: 0, readsPerSec: 0, writesPerSec: 0 },
      oomKills: 0,
      bootedAt: 1797931529000,
    })
    expect(sample.pressure.cpu).toBeCloseTo(0.4023)
    expect(sample.disks).toHaveLength(1)
    expect(sample.disks[0].totalBytes).toBeGreaterThan(sample.disks[0].usedBytes)
  })

  it('gives CPU and disk work as rates since the last tick', async () => {
    const root = copyOfDevbox()
    const sampler = createLinuxSampler({ disks: [], agentsCgroup: null, root })
    await sampler.sample(0)
    const stat = fixture('proc/stat').replace(/^cpu .*$/m, 'cpu  894210 478 108839 3204746 34423 0 352 46 0 0')
    writeFileSync(path.join(root, 'proc/stat'), stat)
    const diskstats = fixture('proc/diskstats').replace(/nvme1n1 429653 123842 20271258/, 'nvme1n1 429753 123842 20273258')
    writeFileSync(path.join(root, 'proc/diskstats'), diskstats)

    const sample = await sampler.sample(2_000)
    // 600 busy ticks of 1000.
    expect(sample.cpu).toBeCloseTo(0.6)
    expect(sample.io).toEqual({ readBytesPerSec: (2000 * 512) / 2, writeBytesPerSec: 0, readsPerSec: 50, writesPerSec: 0 })
    expect(sample.memory.agentsBytes).toBeNull()
    rmSync(root, { recursive: true })
  })

  it('carries on without pressure, a cgroup or disk stats, as on an old kernel', async () => {
    const root = copyOfDevbox()
    rmSync(path.join(root, 'proc/pressure'), { recursive: true })
    rmSync(path.join(root, 'proc/diskstats'))
    rmSync(path.join(root, 'sys'), { recursive: true })
    const sample = await createLinuxSampler({ disks: ['/no/such/mount'], agentsCgroup: 'agents.slice', root }).sample(0)
    expect(sample.pressure).toEqual({ cpu: null, memory: null, io: null })
    expect(sample.memory.agentsBytes).toBeNull()
    expect(sample.io).toBeNull()
    expect(sample.disks).toEqual([])
    rmSync(root, { recursive: true })
  })

  it('does not fail with nothing to read at all', async () => {
    const sample = await createLinuxSampler({ disks: [], agentsCgroup: 'agents.slice', root: '/no/such/root' }).sample(0)
    expect(sample.cpu).toBe(0)
    expect(sample.cpus).toBeGreaterThan(0)
    expect(sample.memory.totalBytes).toBe(0)
  })
})
