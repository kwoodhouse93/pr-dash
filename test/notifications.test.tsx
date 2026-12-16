// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MergeEntry } from '../src/shared/queue.ts'
import { NotificationSettingsPanel } from '../src/web/notification-settings.tsx'
import { type NotificationKind, type Notifications, notificationsOf, setNotifications } from '../src/web/notifications.ts'
import {
  toastBest,
  toastError,
  toastHeld,
  toastLanded,
  toastLinearHint,
  toastShipped,
  toastSuccess,
  toastSyncWarning,
  toastUnsent,
} from '../src/web/toasts.tsx'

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
    constructor(heading: string) {
      sent(heading)
    }
  }
  vi.stubGlobal('Notification', FakeNotification)
  return FakeNotification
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

  it('sends the desktop notice and the toast each by its own choice', () => {
    stubDesktop('granted')
    setNotifications(only('live'))
    toastShipped([pr])
    expect(sent).toHaveBeenCalledWith('Live: #7')
    expect(shownCount()).toBe(0)

    sent.mockClear()
    setNotifications(only('liveDesktop'))
    toastShipped([pr])
    expect(sent).not.toHaveBeenCalled()
    expect(shownCount()).toBe(1)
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
    [...document.querySelectorAll(`[role="group"][aria-label="${label}"] button`)].find((item) => item.textContent === name) as HTMLButtonElement

  afterEach(() => act(() => root?.unmount()))

  it('has a switch for every notification', async () => {
    stubDesktop('granted')
    await render(only('merged'))
    expect(document.querySelectorAll('[role="group"]')).toHaveLength(Object.keys(only()).length)
    expect(choice('Merged', 'Off').getAttribute('aria-pressed')).toBe('true')
    await act(async () => choice('Merge held', 'Off').click())
    expect(changed).toHaveBeenCalledWith('held', false)
  })

  it('asks the browser for leave when desktop notifications are switched on', async () => {
    const desktop = stubDesktop('default')
    ask.mockImplementation(async () => {
      desktop.permission = 'denied'
    })
    await render(only())
    expect(document.body.textContent).toContain('has not been asked')
    await act(async () => choice('Live in production, on your desktop', 'On').click())
    expect(ask).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain('This browser is blocking notifications')
  })
})
