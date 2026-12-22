// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { machines as demoMachines } from '../src/demo/data.ts'
import type { MachineListing } from '../src/shared/machine-list.ts'
import { api } from '../src/web/api.ts'
import { MachineSettingsPanel } from '../src/web/machine-settings.tsx'

vi.mock('../src/web/api.ts', () => ({
  api: {
    machineSuggestions: vi.fn(),
    addMachine: vi.fn(),
    removeMachine: vi.fn(),
    setMachineSwitches: vi.fn(),
    readMachineManifest: vi.fn(),
  },
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function Panel({ initial }: { initial: MachineListing[] }) {
  const [machines, setMachines] = useState(initial)
  return <MachineSettingsPanel machines={machines} onMachines={setMachines} />
}

describe('machine settings', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.clearAllMocks()
  })

  async function render(initial = demoMachines()) {
    vi.mocked(api.machineSuggestions).mockResolvedValue({ suggestions: [{ name: 'devbox-peter', online: true }] })
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(<Panel initial={initial} />)
    })
  }

  const cards = () => [...document.querySelectorAll<HTMLElement>('.machine-card')]
  const card = (name: string) => cards().find((item) => item.querySelector('.agent-health-name')?.textContent === name)!
  const button = (within: ParentNode, text: string) => [...within.querySelectorAll('button')].find((item) => item.textContent === text)
  const open = (...names: string[]) =>
    act(async () => {
      for (const name of names) card(name).querySelector<HTMLButtonElement>('.agent-scan')!.click()
    })

  it('shows a card for each machine, shut, with its state, kind and instance', async () => {
    await render()
    expect(
      cards().map((item) => [
        item.querySelector('.agent-health-name')?.textContent,
        item.dataset.state,
        item.querySelector('.agent-default')?.textContent,
        item.querySelector('.machine-summary')?.textContent,
      ]),
    ).toEqual([
      ['devbox-ada', 'running', 'Devbox', 'm7i.2xlarge'],
      ['devbox-spare', 'stopped', 'Devbox', 'Stopped · m7i.xlarge'],
      ['devbox-milton', 'unknown', 'Devbox', ''],
      ['This Mac', 'running', 'PR Dash runs here', ''],
    ])
    expect(cards().every((item) => item.querySelector('.agent-scan')?.getAttribute('aria-expanded') === 'false')).toBe(true)
  })

  it('lists what each machine supports, and the harnesses it lacks', async () => {
    await render()
    await open('devbox-ada', 'devbox-milton', 'This Mac')
    const chips = (name: string) =>
      [...card(name).querySelectorAll('.machine-caps li')].map((chip) => `${chip.textContent}${chip.hasAttribute('data-missing') ? ' (missing)' : ''}`)
    expect(chips('devbox-ada')).toEqual(['Start and stop', 'Resources', 'Cost', 'T3 Code', 'Orca', 'Orchestrator (missing)', 'Claude Code', 'Codex'])
    expect(chips('devbox-milton')).toEqual(['Resources', 'T3 Code', 'Orca (missing)', 'Orchestrator (missing)', 'Claude Code', 'Codex (missing)'])
    expect(chips('This Mac')).toEqual(['Resources'])
    expect(card('devbox-ada').textContent).toContain('Stops after idle60 minset on the box')
    // PR Dash runs on the laptop, so it cannot be removed.
    expect(button(card('This Mac'), 'Remove')).toBeUndefined()
  })

  it('asks before removing a machine', async () => {
    await render()
    vi.mocked(api.removeMachine).mockResolvedValue({ machines: demoMachines().filter((machine) => machine.id !== 'devbox-spare') })
    await open('devbox-spare')
    await act(async () => button(card('devbox-spare'), 'Remove')!.click())
    expect(api.removeMachine).not.toHaveBeenCalled()
    expect(card('devbox-spare').textContent).toContain('Remove devbox-spare?')
    await act(async () => button(card('devbox-spare'), 'Cancel')!.click())
    expect(button(card('devbox-spare'), 'Read again')).toBeDefined()
    await act(async () => button(card('devbox-spare'), 'Remove')!.click())
    await act(async () => button(card('devbox-spare'), 'Remove')!.click())
    expect(api.removeMachine).toHaveBeenCalledWith('devbox-spare')
    expect(cards().map((item) => item.querySelector('.agent-health-name')?.textContent)).toEqual(['devbox-ada', 'devbox-milton', 'This Mac'])
  })

  it('switches a machine out of the popover', async () => {
    await render()
    const listed = demoMachines().map((machine) => (machine.id === 'devbox-ada' ? { ...machine, shown: false } : machine))
    vi.mocked(api.setMachineSwitches).mockResolvedValue({ machines: listed })
    await act(async () => card('devbox-ada').querySelector<HTMLButtonElement>('[aria-label="Show devbox-ada in the Machines popover"]')!.click())
    expect(api.setMachineSwitches).toHaveBeenCalledWith('devbox-ada', { shown: false })
    expect(card('devbox-ada').querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  })

  it('adds a suggested devbox, and shows why the server would not', async () => {
    await render()
    vi.mocked(api.addMachine).mockRejectedValue(new Error('Nothing answered at https://devbox-peter.tail1.ts.net:7311.'))
    await act(async () => button(document, 'devbox-peter')!.click())
    expect(api.addMachine).toHaveBeenCalledWith({ name: 'devbox-peter' })
    expect(document.querySelector('.machine-add .repo-error')?.textContent).toBe('Nothing answered at https://devbox-peter.tail1.ts.net:7311.')
    expect(document.querySelector<HTMLInputElement>('.machine-add input')?.value).toBe('devbox-peter')
  })

  it('adds another machine by its station URL', async () => {
    await render()
    vi.mocked(api.addMachine).mockResolvedValue({ machine: demoMachines()[0]!, machines: demoMachines() })
    await act(async () => button(document, 'Another machine…')!.click())
    const input = document.querySelector<HTMLInputElement>('.machine-add input')!
    expect(input.getAttribute('aria-label')).toBe('Station URL of the machine to add')
    // No suggestions here: they are devbox names, not station URLs.
    expect(button(document, 'devbox-peter')).toBeUndefined()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'http://box.lan:7311')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => document.querySelector<HTMLFormElement>('.machine-add form')!.requestSubmit())
    expect(api.addMachine).toHaveBeenCalledWith({ stationUrl: 'http://box.lan:7311' })
  })
})
