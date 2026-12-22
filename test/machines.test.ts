import { describe, expect, it } from 'vitest'
import {
  capabilities,
  cpuLevel,
  diskLevel,
  machineLevel,
  machineState,
  memoryLevel,
  parseManifest,
  pressureLevel,
  type Sample,
  worstState,
} from '../src/shared/machines.ts'

const GB = 1024 ** 3

const devbox = {
  format: 'pr-dash.machine/1',
  name: 'devbox-kieron',
  kind: 'devbox',
  station: 'https://devbox-kieron.example.ts.net:7311',
  power: { wakeUrl: 'https://wake.example.com/?token=abc' },
  cost: { perHour: 0.47, currency: 'USD', instance: 'm7i.2xlarge' },
  autoStop: { idleMinutes: 60 },
  limits: { agentsSlowedAt: 0.8, agentsKilledAt: 0.85 },
  harnesses: { t3: {}, orca: {}, claude: {}, codex: {} },
}

function sample(over: Partial<Sample> = {}, memory: Partial<Sample['memory']> = {}): Sample {
  return {
    at: 0,
    cpu: 0.1,
    cpus: 8,
    memory: { usedBytes: 8 * GB, totalBytes: 32 * GB, agentsBytes: null, swapUsedBytes: 0, swapTotalBytes: 0, ...memory },
    pressure: { cpu: 0, memory: 0, io: 0 },
    disks: [{ mount: '/data', usedBytes: 40 * GB, totalBytes: 100 * GB, inodes: 0.2 }],
    io: null,
    oomKills: 0,
    bootedAt: 0,
    ...over,
  }
}

describe('machine manifests', () => {
  it('reads every section of a devbox manifest', () => {
    const manifest = parseManifest(devbox)
    expect(manifest).toEqual({
      format: 'pr-dash.machine/1',
      name: 'devbox-kieron',
      kind: 'devbox',
      station: 'https://devbox-kieron.example.ts.net:7311',
      power: { wakeUrl: 'https://wake.example.com/?token=abc' },
      cost: { perHour: 0.47, currency: 'USD', instance: 'm7i.2xlarge' },
      autoStop: { idleMinutes: 60 },
      limits: { agentsSlowedAt: 0.8, agentsKilledAt: 0.85 },
      harnesses: ['t3', 'orca', 'claude', 'codex'],
    })
    expect(capabilities(manifest!)).toEqual(['power', 'resources', 'cost', 't3', 'orca', 'claude', 'codex'])
  })

  it('reads back the copy PR Dash keeps of a manifest unchanged', () => {
    const manifest = parseManifest(devbox)
    expect(parseManifest(JSON.parse(JSON.stringify(manifest)))).toEqual(manifest)
  })

  it('refuses a manifest in another format or without a name', () => {
    expect(parseManifest({ ...devbox, format: 'pr-dash.machine/2' })).toBeNull()
    expect(parseManifest({ ...devbox, name: ' ' })).toBeNull()
    expect(parseManifest('devbox')).toBeNull()
    expect(parseManifest(null)).toBeNull()
  })

  it('leaves out a section it cannot read and keeps the rest', () => {
    const manifest = parseManifest({
      ...devbox,
      power: { wakeUrl: 'not a url' },
      cost: { perHour: -1 },
      limits: { agentsSlowedAt: 0.9, agentsKilledAt: 0.8 },
      harnesses: { t3: true, orchestrator: {}, emacs: {} },
    })
    expect(manifest).toMatchObject({ power: null, cost: null, limits: null, autoStop: { idleMinutes: 60 }, harnesses: ['orchestrator'] })
    expect(capabilities(manifest!)).toEqual(['resources', 'orchestrator'])
  })

  it('takes a manifest with only a name, as a machine that supports nothing yet', () => {
    expect(parseManifest({ format: 'pr-dash.machine/1', name: 'box' })).toEqual({
      format: 'pr-dash.machine/1',
      name: 'box',
      kind: 'machine',
      station: null,
      power: null,
      cost: null,
      autoStop: null,
      limits: null,
      harnesses: [],
    })
  })
})

describe('machine levels', () => {
  const limits = { limits: { agentsSlowedAt: 0.8, agentsKilledAt: 0.85 } }

  it('calls CPU busy only when it stays high', () => {
    expect(cpuLevel([sample({ cpu: 1 })])).toBe('struggling')
    expect(cpuLevel([...Array(9)].map(() => sample({ cpu: 0.1 })).concat(sample({ cpu: 1 })))).toBe('fine')
    expect(cpuLevel([...Array(10)].map(() => sample({ cpu: 0.85 })))).toBe('busy')
    expect(cpuLevel([])).toBe('fine')
  })

  it("judges memory against the agents' limits where a machine has them", () => {
    expect(memoryLevel(sample({}, { usedBytes: 26 * GB, agentsBytes: 26 * GB }), limits)).toBe('struggling')
    expect(memoryLevel(sample({}, { usedBytes: 23 * GB, agentsBytes: 23 * GB }), limits)).toBe('busy')
    expect(memoryLevel(sample({}, { usedBytes: 20 * GB, agentsBytes: 16 * GB }), limits)).toBe('fine')
  })

  it("counts memory outside the agents' limit, such as Docker's, against the whole machine", () => {
    expect(memoryLevel(sample({}, { usedBytes: 31 * GB, agentsBytes: 10 * GB }), limits)).toBe('struggling')
    expect(memoryLevel(sample({}, { usedBytes: 28 * GB, agentsBytes: 10 * GB }), limits)).toBe('busy')
  })

  it('uses its own lines on a machine without limits', () => {
    expect(memoryLevel(sample({}, { usedBytes: 26 * GB }), null)).toBe('busy')
    expect(memoryLevel(sample({}, { usedBytes: 28 * GB }), null)).toBe('struggling')
  })

  it('looks at the fullest disk, by space or by inodes', () => {
    expect(diskLevel(sample({ disks: [{ mount: '/', usedBytes: 92, totalBytes: 100, inodes: 0.1 }] }))).toBe('struggling')
    expect(diskLevel(sample({ disks: [{ mount: '/', usedBytes: 10, totalBytes: 100, inodes: 0.85 }] }))).toBe('busy')
    expect(diskLevel(sample({ disks: [] }))).toBe('fine')
  })

  it('treats waiting on memory as trouble before memory looks full', () => {
    expect(pressureLevel(sample({ pressure: { cpu: 0.9, memory: 0.25, io: 0 } }))).toBe('struggling')
    expect(pressureLevel(sample({ pressure: { cpu: 0.9, memory: 0.06, io: 0 } }))).toBe('busy')
    expect(pressureLevel(sample({ pressure: { cpu: null, memory: null, io: null } }))).toBe('fine')
  })

  it('gives a machine the worst of its resources', () => {
    expect(machineLevel([sample()], limits)).toBe('fine')
    expect(machineLevel([sample({ pressure: { cpu: 0, memory: 0.3, io: 0 } })], limits)).toBe('struggling')
    expect(machineLevel([], limits)).toBe('fine')
  })
})

describe('machine states', () => {
  const base = { power: 'running' as const, reachable: true, level: 'fine' as const, startedAt: null, now: 1_000_000 }

  it('follows the power where it says the machine is not running', () => {
    expect(machineState({ ...base, power: 'stopped', reachable: false })).toBe('stopped')
    expect(machineState({ ...base, power: 'starting', reachable: false })).toBe('starting')
    expect(machineState({ ...base, power: 'stopping' })).toBe('stopping')
  })

  it('waits a while for a started machine to answer before calling it unreachable', () => {
    expect(machineState({ ...base, reachable: false, startedAt: base.now - 60_000 })).toBe('starting')
    expect(machineState({ ...base, reachable: false, startedAt: base.now - 10 * 60_000 })).toBe('unreachable')
    expect(machineState({ ...base, power: null, reachable: false })).toBe('unreachable')
  })

  it("shows the station's level once it answers", () => {
    expect(machineState({ ...base, level: 'struggling' })).toBe('struggling')
    expect(machineState({ ...base, power: null, level: 'busy' })).toBe('busy')
  })

  it('shows the state most in need of attention on the button', () => {
    expect(worstState(['fine', 'stopped', 'struggling', 'busy'])).toBe('struggling')
    expect(worstState(['stopped', 'fine'])).toBe('fine')
    expect(worstState(['fine', 'unreachable', 'busy'])).toBe('unreachable')
    expect(worstState([])).toBeNull()
  })
})
