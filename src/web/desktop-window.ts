import { onDesktopEvent } from '../shared/desktop-events.ts'

// The desktop app lays a tab over the page's middle and leaves the rail and the status bar showing round it. So the
// page can be on screen, as far as the browser knows, with nobody able to see what it is showing.

/** What the desktop app's window lets the dashboard ask of it. Older windows do not have it, and browsers never do. */
type DesktopShell = {
  /** How wide the rail is and how tall the status bar, in the page's units, for a tab to be laid inside. */
  frame: (rail: number, bar: number) => void
  /** Puts the dashboard back in front of the tab that covers it. */
  front: () => void
}

const shell = () => (window as { prDashShell?: DesktopShell }).prDashShell

/** Whether this is a desktop app that keeps the rail beside its tabs, and so lists no agents of its own. */
export const railStays = () => shell() !== undefined

let covered = false
const watchers = new Set<() => void>()

/** Whether what the page is showing can be seen: it is not in a hidden tab, nor behind one in the desktop app. */
export const inSight = () => !document.hidden && !covered

/** Runs whenever the page may have come into sight or gone out of it. Returns what stops that. */
export function onSight(listener: () => void): () => void {
  watchers.add(listener)
  document.addEventListener('visibilitychange', listener)
  return () => {
    watchers.delete(listener)
    document.removeEventListener('visibilitychange', listener)
  }
}

export function bringForward() {
  if (covered) shell()?.front()
}

/** Follows whether a tab covers the page. Called before anything else listens for keys, so it hears them first. */
export function followDesktopWindow(): () => void {
  const stop = onDesktopEvent(window, 'pr-dash:covered', (detail) => {
    if (typeof detail !== 'boolean' || detail === covered) return
    covered = detail
    document.documentElement.toggleAttribute('data-covered', covered)
    for (const watcher of [...watchers]) watcher()
  })
  // A press on the rail or the status bar gives the page the keyboard. Its shortcuts would act on what cannot be seen,
  // so only the keys that work a button are left, which the browser handles itself.
  const deaf = (event: KeyboardEvent) => {
    if (covered) event.stopImmediatePropagation()
  }
  window.addEventListener('keydown', deaf, true)
  return () => {
    stop()
    window.removeEventListener('keydown', deaf, true)
    covered = false
    document.documentElement.removeAttribute('data-covered')
  }
}

/** Keeps the window told of the room the rail and the status bar take. */
export function reportFrame(): () => void {
  const rail = document.querySelector<HTMLElement>('.page-rail')
  const bar = document.querySelector<HTMLElement>('.status-bar')
  if (!shell() || !rail || !bar) return () => {}
  const report = () => shell()?.frame(rail.offsetWidth, bar.offsetHeight)
  const sizes = new ResizeObserver(report)
  sizes.observe(rail)
  sizes.observe(bar)
  report()
  return () => sizes.disconnect()
}
