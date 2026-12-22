// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { machines as demoMachines } from '../src/demo/data.ts'
import type { MachineListing, MachineReading, MachineTick } from '../src/shared/machine-list.ts'
import type { MachineState } from '../src/shared/machines.ts'
import { api } from '../src/web/api.ts'
import { feedAfter, EMPTY_FEED } from '../src/web/machine-feed.ts'
import { buttonState, MachineRow, MachinesButton, stateWord, wantsMachinesButton } from '../src/web/machines.tsx'
import { MenuProvider } from '../src/web/menus.tsx'
import { FakeEventSource } from './support/event-source.ts'

vi.mock('../src/web/api.ts', () => ({ api: { machinePower: vi.fn() } }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const GB = 1024 ** 3
const machine = (id: string) => demoMachines().find((item) => item.id === id)!

function reading(at: number, cpu = 0.3): MachineReading {
  return { at, cpu, memoryUsed: 12.5 * GB, memoryTotal: 32 * GB, disk: 0.63 }
}

function tick(id: string, state: MachineState, patch: Partial<MachineTick> = {}): MachineTick {
  const quiet = state === 'stopped' || state === 'starting' || state === 'stopping' || state === 'unreachable'
  return {
    id,
    state,
    level: 'fine',
    levels: { cpu: 'fine', memory: 'fine', disk: 'fine' },
    reading: quiet ? null : reading(10_000),
    cost: null,
    ...patch,
  }
}

describe('the machines button', () => {
  let root: Root | null = null

  beforeEach(() => {
    FakeEventSource.made = []
    vi.stubGlobal('EventSource', FakeEventSource)
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  function render(node: React.ReactNode) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root?.render(<MenuProvider>{node}</MenuProvider>))
  }

  it('shows only once a machine other than this one is added', () => {
    expect(wantsMachinesButton(null)).toBe(false)
    expect(wantsMachinesButton([machine('local')])).toBe(false)
    expect(wantsMachinesButton(demoMachines())).toBe(true)
  })

  it('takes the state most in need of a look, and says nothing while all are fine or stopped', () => {
    expect(buttonState(['fine', 'stopped'])).toBeNull()
    expect(buttonState([])).toBeNull()
    expect(buttonState(['fine', 'starting', 'busy'])).toBe('busy')
    expect(buttonState(['busy', 'struggling', 'unreachable'])).toBe('struggling')
  })

  it('draws its pip from the stream, and hides it when every machine is fine', () => {
    render(<MachinesButton machines={demoMachines()} onMachines={() => {}} onAllMachines={() => {}} />)
    const pip = () => document.querySelector<HTMLElement>('.machines-tool .machine-pip')
    act(() =>
      FakeEventSource.last.emit('tick', {
        machines: [tick('devbox-ada', 'struggling'), tick('devbox-spare', 'stopped'), tick('devbox-milton', 'busy'), tick('local', 'fine')],
      }),
    )
    expect(pip()?.dataset.state).toBe('struggling')
    expect(document.querySelector('.machines-tool')?.getAttribute('aria-label')).toBe('Machines · Struggling')
    act(() => FakeEventSource.last.emit('tick', { machines: [tick('devbox-ada', 'fine'), tick('devbox-spare', 'stopped'), tick('local', 'fine')] }))
    expect(pip()).toBeNull()
  })

  it('opens a row for each shown machine, and leads to Settings', () => {
    const onAllMachines = vi.fn()
    const listed = demoMachines().map((item) => (item.id === 'devbox-milton' ? { ...item, shown: false } : item))
    render(<MachinesButton machines={listed} onMachines={() => {}} onAllMachines={onAllMachines} />)
    act(() => FakeEventSource.last.emit('tick', { machines: [tick('devbox-ada', 'busy'), tick('devbox-spare', 'stopped'), tick('local', 'fine')] }))
    act(() => document.querySelector<HTMLButtonElement>('.machines-tool')!.click())
    expect([...document.querySelectorAll('.machine-name')].map((name) => name.textContent)).toEqual(['devbox-ada', 'devbox-spare', 'This Mac'])
    act(() => [...document.querySelectorAll('button')].find((button) => button.textContent === 'All machines')!.click())
    expect(onAllMachines).toHaveBeenCalledOnce()
  })
})

describe('a machine in the popover', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.clearAllMocks()
  })

  function render(listing: MachineListing, state: MachineTick | null, readings: MachineReading[] = [], onMachines = vi.fn()) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root?.render(<MachineRow machine={listing} tick={state} readings={readings} onMachines={onMachines} />))
    return onMachines
  }

  const power = () => document.querySelector<HTMLElement>('.machine-power')

  it('names its state only when it is not fine', () => {
    expect(stateWord('fine')).toBeNull()
    expect(['busy', 'struggling', 'starting', 'stopping', 'stopped', 'unreachable'].map((state) => stateWord(state as MachineState))).toEqual([
      'Busy',
      'Struggling',
      'Starting',
      'Stopping',
      'Stopped',
      'Unreachable',
    ])
    render(machine('devbox-ada'), tick('devbox-ada', 'fine'))
    expect(document.querySelector('.machine-state')).toBeNull()
  })

  it('offers to stop a running machine, outlined', () => {
    render(machine('devbox-ada'), tick('devbox-ada', 'busy'))
    expect(power()?.tagName).toBe('BUTTON')
    expect(power()?.className).toBe('machine-power on')
    expect(power()?.getAttribute('aria-label')).toBe('Stop devbox-ada')
    expect(document.querySelector('.machine-state')?.textContent).toBe('Busy')
  })

  it('offers to start a stopped machine, filled, and shows only its name row', async () => {
    vi.mocked(api.machinePower).mockResolvedValue({ machines: [] })
    render(machine('devbox-spare'), tick('devbox-spare', 'stopped'))
    expect(power()?.className).toBe('machine-power off')
    expect(document.querySelector('.machine-stats')).toBeNull()
    await act(async () => power()!.click())
    // Starting asks nothing first.
    expect(api.machinePower).toHaveBeenCalledWith('devbox-spare', 'start', false)
  })

  it('turns a ring round a still icon while it starts', () => {
    render(machine('devbox-ada'), tick('devbox-ada', 'starting'))
    expect(power()?.tagName).toBe('SPAN')
    expect(power()?.className).toBe('machine-power moving')
    expect(power()?.getAttribute('aria-label')).toBe('devbox-ada is starting')
    // The ring is the holder's own outline; the icon inside has nothing that turns it.
    expect(power()?.querySelector('svg')?.getAttribute('class')).toBeNull()
    expect(document.querySelector('.machine-stats')).toBeNull()
  })

  it('has no power button for a machine whose power it cannot reach', () => {
    render(machine('devbox-milton'), tick('devbox-milton', 'fine'))
    expect(power()).toBeNull()
  })

  it('shows a laptop, not a button, for the machine PR Dash runs on', () => {
    render(machine('local'), tick('local', 'fine'))
    expect(power()?.tagName).toBe('SPAN')
    expect(power()?.className).toBe('machine-power host')
    expect(document.querySelector('.machine-power button, button.machine-power')).toBeNull()
  })

  it('asks before stopping, naming the machine', async () => {
    vi.mocked(api.machinePower).mockResolvedValue({ machines: [] })
    const onMachines = render(machine('devbox-ada'), tick('devbox-ada', 'fine'))
    act(() => power()!.click())
    expect(api.machinePower).not.toHaveBeenCalled()
    expect(document.querySelector('.machine-confirm h4')?.textContent).toBe('Stop devbox-ada?')
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.machine-confirm button')].find((button) => button.textContent === 'Stop')!.click())
    expect(api.machinePower).toHaveBeenCalledWith('devbox-ada', 'stop', true)
    expect(onMachines).toHaveBeenCalledWith([])
  })

  it('draws a trace for each resource, with the lines it must stay under', () => {
    const readings = [reading(1000, 0.1), reading(2000, 0.5), reading(3000, 0.9)]
    render(machine('devbox-ada'), tick('devbox-ada', 'busy', { levels: { cpu: 'busy', memory: 'fine', disk: 'fine' }, reading: readings[2]! }), readings)
    const stats = [...document.querySelectorAll<HTMLElement>('.machine-stat')]
    expect(stats.map((stat) => [stat.querySelector('.machine-stat-label')?.textContent, stat.querySelector('.machine-stat-value')?.textContent])).toEqual([
      ['CPU', '90%'],
      ['Memory', '12.5/32G'],
      ['Disk', '63%'],
    ])
    expect(stats.map((stat) => stat.dataset.level)).toEqual(['busy', 'fine', 'fine'])
    expect(stats.map((stat) => [...stat.querySelectorAll('.machine-line')].map((line) => line.getAttribute('class')))).toEqual([
      ['machine-line red'],
      ['machine-line amber', 'machine-line red'],
      ['machine-line red'],
    ])
    // One path a trace, with a point for each reading.
    const paths = stats[0]!.querySelectorAll('path')
    expect(paths).toHaveLength(1)
    expect(paths[0]!.getAttribute('d')?.match(/[ML]/g)).toHaveLength(3)
  })
})

describe('the feed', () => {
  it('starts from the history and adds each tick’s reading, letting old ones go', () => {
    let feed = feedAfter(EMPTY_FEED, 'history', { machines: [{ id: 'devbox-ada', readings: [reading(1000), reading(2000)] }] })
    feed = feedAfter(feed, 'tick', { machines: [tick('devbox-ada', 'fine', { reading: reading(3000), worktrees: [] })] })
    expect(feed.readings.get('devbox-ada')?.map((item) => item.at)).toEqual([1000, 2000, 3000])
    feed = feedAfter(feed, 'tick', { machines: [tick('devbox-ada', 'fine', { reading: reading(122_500) })] })
    expect(feed.readings.get('devbox-ada')?.map((item) => item.at)).toEqual([3000, 122_500])
    // Worktrees not sent on a tick are the ones sent before.
    expect(feed.worktrees.get('devbox-ada')).toEqual([])
  })
})
