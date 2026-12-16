/** Everything the dashboard says without being asked, and its confirmations. `liveDesktop` is the only one sent outside the page. */
export const NOTIFICATIONS = ['liveDesktop', 'merged', 'live', 'best', 'held', 'problems', 'unsent', 'linear', 'confirmations'] as const
export type NotificationKind = (typeof NOTIFICATIONS)[number]
export type Notifications = Record<NotificationKind, boolean>

/** Set by "Don't show again" on the Linear notice before it was one of these choices. */
const LINEAR_HINT_HIDDEN = 'pr-dash:linear-hint-hidden'

/** Saved choices, with anything not chosen yet on. */
export function notificationsOf(raw: unknown): Notifications {
  const saved = (raw ?? {}) as Partial<Record<NotificationKind, unknown>>
  const choices = Object.fromEntries(NOTIFICATIONS.map((kind) => [kind, saved[kind] !== false])) as Notifications
  if (saved.linear === undefined && linearHintHidden()) choices.linear = false
  return choices
}

function linearHintHidden(): boolean {
  try {
    return localStorage.getItem(LINEAR_HINT_HIDDEN) === '1'
  } catch {
    return false
  }
}

let current: Notifications | null = null

/** Takes the choices from the preferences, so a notice raised anywhere goes by them. */
export function setNotifications(choices: Notifications) {
  current = choices
}

export function notifies(kind: NotificationKind): boolean {
  return current?.[kind] ?? true
}

/** Whether this browser lets the dashboard send desktop notifications. */
export function desktopPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
}

/** Asks the browser for leave if it has not been asked. Browsers want this to come from a press. */
export async function askDesktopPermission(): Promise<void> {
  if (desktopPermission() === 'default') await Notification.requestPermission()
}
