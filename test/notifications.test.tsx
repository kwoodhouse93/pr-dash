// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MergeEntry } from '../src/shared/queue.ts'
import { NotificationSettingsPanel } from '../src/web/notification-settings.tsx'
import { markInFront, type NotificationKind, type Notifications, notificationsOf, setNotifications } from '../src/web/notifications.ts'
import {
  toastBest,
  toastError,
  toastHeld,
  toastLanded,
  toastLinearHint,
  toastRerun,
  toastShipped,
  toastSuccess,
  toastSyncWarning,
  toastUnsent,
} from '../src/web/toasts.tsx'
import { FakeLocks } from './support/locks.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}))

const only = (...off: NotificationKind[]): Notifications => ({ ...notificationsOf(null), ...Object.fromEntries(off.map((kind) => [kind, false])) })
const sent = vi.fn()
const ask = vi.fn()

function stubDesktop(permission: NotificationPermission) {
  class FakeNotification {
    static permission = permission
    static requestPermission = ask
    onclick = null
    constructor(heading: string) {
      sent(heading)
    }
    close() {}
  }
  vi.stubGlobal('Notification', FakeNotification)
  return FakeNotification
}

/** Lets a send find out whether another tab is in front. */
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
}

const shownCount = () => (['error', 'warning', 'info', 'success'] as const).reduce((sum, kind) => sum + vi.mocked(toast[kind]).mock.calls.length, 0)

beforeEach(() => {
  vi.clearAllMocks()
  ask.mockReset()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
})

afterEach(() => {
  setNotifications(notificationsOf(null))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('switching notifications off', () => {
  const pr = { number: 7, title: 'Retry hook', repo: 'acme/app' }
  const held = { id: 'm1', title: 'Retry hook', error: 'Conflict', steps: [], status: 'failed' } as unknown as MergeEntry
  const raise: [NotificationKind, () => void][] = [
    ['merged', () => toastLanded([pr], 1)],
    ['live', () => toastShipped([pr])],
    ['best', () => toastBest([{ kind: 'merged', span: 'day', count: 5, was: 4 } as never])],
    ['held', () => toastHeld([held], { onRetry: () => {}, onView: () => {} })],
    ['problems', () => toastSyncWarning('Linear failed', { onRetry: () => {}, onSettings: () => {} })],
    ['unsent', () => toastUnsent([{ number: 7, count: 2 }])],
    ['linear', () => toastLinearHint(true, () => {})],
    ['confirmations', () => toastSuccess('Copied')],
  ]

  it.each(raise)('shows %s while it is on, and nothing while it is off', (kind, show) => {
    setNotifications(only(kind))
    show()
    expect(shownCount()).toBe(0)
    setNotifications(only())
    show()
    expect(shownCount()).toBe(1)
  })

  it('takes down a standing notice when it is switched off', () => {
    setNotifications(only('held'))
    toastHeld([held], { onRetry: () => {}, onView: () => {} })
    expect(toast.dismiss).toHaveBeenCalledWith('queue-held')
  })

  it.each(raise.filter(([kind]) => kind !== 'unsent'))('sends %s to the desktop by its own choice', async (kind, show) => {
    stubDesktop('granted')
    const desktop = `${kind}Desktop` as NotificationKind
    // A standing notice is sent when it arrives, so each go starts with none up.
    const clear = () => {
      toastHeld([], { onRetry: () => {}, onView: () => {} })
      toastSyncWarning(null, { onRetry: () => {}, onSettings: () => {} })
      toastLinearHint(false, () => {})
    }
    clear()
    setNotifications(only(desktop))
    show()
    await settle()
    expect(sent).not.toHaveBeenCalled()
    expect(shownCount()).toBe(1)

    clear()
    setNotifications(only(kind))
    show()
    await settle()
    expect(sent).toHaveBeenCalledOnce()
    expect(shownCount()).toBe(1)
  })

  it('sends only the merges newly held, not the notice again as it is redrawn', async () => {
    stubDesktop('granted')
    const actions = { onRetry: () => {}, onView: () => {} }
    toastHeld([], actions)
    toastHeld([held], actions)
    toastHeld([{ ...held, error: 'Still in conflict' }], actions)
    toastHeld([held, { ...held, id: 'm2' }], actions)
    await settle()
    expect(sent.mock.calls).toEqual([['Merge held'], ['Merge held']])
    toastHeld([], actions)
  })

  it('sends failures to the desktop, and an automatic one by the choice for refresh problems', async () => {
    stubDesktop('granted')
    setNotifications(only('failuresDesktop', 'problems'))
    toastError('GitHub returned 502', { heading: 'Could not merge' })
    toastError('GitHub returned 502', { heading: 'Refresh failed', automatic: true })
    toastRerun({ reran: 0, errors: ['no'] }, () => {})
    await settle()
    expect(sent.mock.calls).toEqual([['Refresh failed']])
    expect(vi.mocked(toast.error).mock.calls.map(([heading]) => heading)).toEqual(['Could not merge'])
  })

  it('sends nothing while this tab, or another dashboard tab, is in front', async () => {
    stubDesktop('granted')
    vi.mocked(document.hasFocus).mockReturnValue(true)
    toastShipped([pr])
    await settle()
    expect(sent).not.toHaveBeenCalled()

    vi.stubGlobal('navigator', { locks: new FakeLocks() })
    // Another tab, which has focus.
    const stop = markInFront()
    vi.mocked(document.hasFocus).mockReturnValue(false)
    toastShipped([pr])
    await settle()
    expect(sent).not.toHaveBeenCalled()

    stop()
    await settle()
    toastShipped([pr])
    await settle()
    expect(sent).toHaveBeenCalledOnce()
  })

  it('still says when something you did failed', () => {
    setNotifications(Object.fromEntries(Object.keys(only()).map((kind) => [kind, false])) as Notifications)
    toastError('GitHub returned 502')
    expect(toast.error).toHaveBeenCalledOnce()
  })
})

describe('notification settings', () => {
  let root: Root | null = null
  const changed = vi.fn()

  async function render(notifications: Notifications) {
    document.body.innerHTML = '<div id="root"></div>'
    root = createRoot(document.getElementById('root')!)
    await act(async () => root?.render(<NotificationSettingsPanel notifications={notifications} onChange={changed} />))
  }
  const choice = (label: string, name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${label}"] button`)].find((item) => item.textContent === name)!

  afterEach(() => act(() => root?.unmount()))

  it('has a switch for every notification', async () => {
    stubDesktop('granted')
    await render(only('merged'))
    expect(document.querySelectorAll('[role="group"]')).toHaveLength(Object.keys(only()).length)
    expect(choice('Merged, in the dashboard', 'Off').getAttribute('aria-pressed')).toBe('true')
    await act(async () => choice('Merge held, on your desktop', 'Off').click())
    expect(changed).toHaveBeenCalledWith('heldDesktop', false)
  })

  it('asks the browser for leave when desktop notifications are switched on', async () => {
    const desktop = stubDesktop('default')
    ask.mockImplementation(async () => {
      desktop.permission = 'denied'
    })
    await render(only('liveDesktop'))
    expect(document.body.textContent).toContain("need this browser's permission")
    await act(async () => choice('Live in production, on your desktop', 'On').click())
    expect(ask).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain('This browser is blocking desktop notifications')
  })
})
