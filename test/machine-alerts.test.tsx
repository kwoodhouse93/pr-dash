// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { machines as demoMachines } from '../src/demo/data.ts'
import type { MachineTick } from '../src/shared/machine-list.ts'
import type { MachineState } from '../src/shared/machines.ts'
import { ALERT_EVERY_MS, newlyStruggling } from '../src/web/machine-feed.ts'
import { MachinesButton } from '../src/web/machines.tsx'
import { MenuProvider } from '../src/web/menus.tsx'
import { notificationsOf, setNotifications } from '../src/web/notifications.ts'
import { FakeEventSource } from './support/event-source.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function tick(id: string, state: MachineState): MachineTick {
  return {
    id,
    state,
    level: 'fine',
    levels: { cpu: 'fine', memory: 'fine', disk: 'fine' },
    reading: { at: 1, cpu: 0.98, memoryUsed: 28 * 1024 ** 3, memoryTotal: 32 * 1024 ** 3, disk: 0.63 },
    cost: null,
  }
}

const states = (entries: Record<string, MachineState>) => new Map(Object.entries(entries))

describe('when a machine starts struggling', () => {
  const all = new Set(['devbox-ada', 'devbox-milton'])

  it('alerts on a machine going from anything else to struggling', () => {
    const before = states({ 'devbox-ada': 'busy', 'devbox-milton': 'struggling' })
    expect(newlyStruggling(before, [tick('devbox-ada', 'struggling'), tick('devbox-milton', 'struggling')], all, new Map(), 0)).toEqual(['devbox-ada'])
    expect(newlyStruggling(states({ 'devbox-ada': 'unreachable' }), [tick('devbox-ada', 'struggling')], all, new Map(), 0)).toEqual(['devbox-ada'])
    expect(newlyStruggling(states({ 'devbox-ada': 'struggling' }), [tick('devbox-ada', 'busy')], all, new Map(), 0)).toEqual([])
  })

  it('says nothing on the first tick after the page loads', () => {
    expect(newlyStruggling(null, [tick('devbox-ada', 'struggling')], all, new Map(), 0)).toEqual([])
  })

  it('alerts on a machine at most once every ten minutes', () => {
    const before = states({ 'devbox-ada': 'busy' })
    const sent = new Map([['devbox-ada', 1_000_000]])
    expect(newlyStruggling(before, [tick('devbox-ada', 'struggling')], all, sent, 1_000_000 + ALERT_EVERY_MS - 1)).toEqual([])
    expect(newlyStruggling(before, [tick('devbox-ada', 'struggling')], all, sent, 1_000_000 + ALERT_EVERY_MS)).toEqual(['devbox-ada'])
  })

  it('leaves out a machine whose alert is switched off', () => {
    expect(newlyStruggling(states({ 'devbox-ada': 'busy' }), [tick('devbox-ada', 'struggling')], new Set(['devbox-milton']), new Map(), 0)).toEqual([])
  })
})

describe('the notification', () => {
  afterEach(() => {
    setNotifications(notificationsOf(null))
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('goes to the desktop, by the machine’s switch and the event’s, while the dashboard is not in front', async () => {
    const sent: [string, string][] = []
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted'
        onclick = null
        constructor(heading: string, options: { body: string }) {
          sent.push([heading, options.body])
        }
        close() {}
      },
    )
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const settle = () =>
      act(async () => {
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
      })
    // devbox-milton is listed with its alert off.
    const listed = demoMachines()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() =>
      root.render(
        <MenuProvider>
          <MachinesButton machines={listed} onMachines={() => {}} onAllMachines={() => {}} />
        </MenuProvider>,
      ),
    )
    const say = async (ada: MachineState, milton: MachineState) => {
      act(() => FakeEventSource.last.emit('tick', { machines: [tick('devbox-ada', ada), tick('devbox-milton', milton)] }))
      await settle()
    }

    await say('struggling', 'fine')
    expect(sent).toEqual([])
    await say('busy', 'busy')
    await say('struggling', 'struggling')
    expect(sent).toEqual([['devbox-ada is struggling', 'CPU 98% · Memory 28.0/32G · Disk 63%']])

    // Within ten minutes of the last, it is not sent again.
    await say('busy', 'busy')
    await say('struggling', 'busy')
    expect(sent).toHaveLength(1)
    act(() => root.unmount())
  })

  it('is not sent with the event switched off', async () => {
    const sent = vi.fn()
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted'
        onclick = null
        constructor() {
          sent()
        }
        close() {}
      },
    )
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    setNotifications({ ...notificationsOf(null), strugglingDesktop: false })
    const { sendDesktop } = await import('../src/web/notifications.ts')
    await sendDesktop('struggling', 'devbox-ada is struggling', '', 'struggling-devbox-ada')
    expect(sent).not.toHaveBeenCalled()
  })
})
