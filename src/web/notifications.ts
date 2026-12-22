import { bringForward, inSight, onSight } from './desktop-window.ts'

/** What shows as a toast in the page. Failures of something you did always do, so they are not a choice here. */
const TOASTS = ['merged', 'live', 'best', 'held', 'problems', 'unsent', 'linear', 'confirmations'] as const
/** What also goes to the desktop while the dashboard is not in front. Unsent comments are found as you leave a review, when it always is. */
const DESKTOP = ['merged', 'live', 'best', 'held', 'problems', 'linear', 'confirmations', 'failures', 'struggling'] as const
export type ToastKind = (typeof TOASTS)[number]
export type DesktopKind = (typeof DESKTOP)[number]
export type NotificationKind = ToastKind | `${DesktopKind}Desktop`
export type Notifications = Record<NotificationKind, boolean>

const ALL: NotificationKind[] = [...TOASTS, ...DESKTOP.map((kind) => `${kind}Desktop` as const)]
/** The ones that come up by themselves, so are worth listening for while the page is out of view. */
const UNPROMPTED: DesktopKind[] = ['merged', 'live', 'best', 'held', 'problems', 'linear', 'struggling']

/** Set by "Don't show again" on the Linear notice before it was one of these choices. */
const LINEAR_HINT_HIDDEN = 'pr-dash:linear-hint-hidden'

/** Saved choices, with anything not chosen yet on. */
export function notificationsOf(raw: unknown): Notifications {
  const saved = (raw ?? {}) as Partial<Record<NotificationKind, unknown>>
  const choices = Object.fromEntries(ALL.map((kind) => [kind, saved[kind] !== false])) as Notifications
  if (saved.linear === undefined && linearHintHidden()) choices.linear = false
  // Hiding the Linear notice for good hides it everywhere.
  if (saved.linearDesktop === undefined) choices.linearDesktop = choices.linear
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

/** Whether anything that comes up by itself would be sent to the desktop. */
export function wantsDesktop(): boolean {
  return desktopPermission() === 'granted' && UNPROMPTED.some((kind) => notifies(`${kind}Desktop`))
}

/** Held by each dashboard tab while it has focus, so one behind it does not send what you are already looking at. */
const IN_FRONT = 'pr-dash:in-front'

/** Marks this tab as in front for as long as it has focus and can be seen. Returns what stops that. */
export function markInFront(): () => void {
  let leave: AbortController | null = null
  const blur = () => {
    leave?.abort()
    leave = null
  }
  const focus = () => {
    if (leave || !navigator.locks || !inSight()) return
    leave = new AbortController()
    holdLock(IN_FRONT, 'shared', leave.signal)
  }
  const sight = () => {
    if (!inSight()) blur()
    else if (document.hasFocus()) focus()
  }
  sight()
  const stopWatching = onSight(sight)
  window.addEventListener('focus', focus)
  window.addEventListener('blur', blur)
  return () => {
    blur()
    stopWatching()
    window.removeEventListener('focus', focus)
    window.removeEventListener('blur', blur)
  }
}

/** Takes a lock shared between the dashboard's tabs once it is free, and keeps it until `signal` aborts. */
export function holdLock(name: string, mode: LockMode, signal: AbortSignal, onHeld: () => void = () => {}) {
  navigator.locks
    .request(
      name,
      { mode, signal },
      () =>
        new Promise<void>((resolve) => {
          if (signal.aborted) return resolve()
          signal.addEventListener('abort', () => resolve())
          onHeld()
        }),
    )
    .catch(() => {
      // Given up before it was free.
    })
}

async function inFront(): Promise<boolean> {
  if (inSight() && document.hasFocus()) return true
  const locks = await navigator.locks?.query()
  return locks?.held?.some((lock) => lock.name === IN_FRONT) ?? false
}

/** Sends a desktop notification, unless it is switched off, not allowed, or a dashboard tab is in front. Tabs that send the same `tag` show it once. */
export async function sendDesktop(kind: DesktopKind, heading: string, body: string, tag: string): Promise<void> {
  if (!notifies(`${kind}Desktop`) || desktopPermission() !== 'granted' || (await inFront())) return
  const sent = new Notification(heading, { body, tag: `pr-dash:${tag}` })
  sent.onclick = () => {
    window.focus()
    bringForward()
    sent.close()
  }
}
