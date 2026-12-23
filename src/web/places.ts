import type { AgentsView } from './history.tsx'
import type { MachinesView } from './machines.tsx'
import type { ActivityView } from './activity.tsx'
import { type DashboardPage, isPage, type Preferences } from './prefs.ts'
import { SETTINGS_TABS, type SettingsTab } from './settings.tsx'

// Where you are in the dashboard, as a step in the browser's history, so Back and Forward move between pages. The
// desktop app reads the same history. Filters and sorting change the address of a step and are not steps themselves.

/** `side` is the side of Activity, Agents or Machines, or the group of Settings. `review` is the pull request open over the page. */
export type Place = { page: DashboardPage; side: string | null; session: string | null; review: string | null }

type Placed = Pick<Preferences, 'page' | 'activityView' | 'agentsView' | 'agentsSession' | 'machinesView' | 'settingsTab'>

export function placeOf(prefs: Placed, review: string | null): Place {
  const { page } = prefs
  const sides: Partial<Record<DashboardPage, string>> = {
    activity: prefs.activityView,
    agents: prefs.agentsView,
    machines: prefs.machinesView,
    settings: prefs.settingsTab,
  }
  const side = sides[page] ?? null
  return { page, side, session: page === 'agents' && prefs.agentsView === 'now' ? prefs.agentsSession : null, review }
}

/** The preferences with this place on screen. */
export function atPlace(prefs: Preferences, place: Place | null): Preferences {
  if (!place) return prefs
  const { page, side, session } = place
  if (page === 'activity') return { ...prefs, page, activityView: side as ActivityView }
  if (page === 'agents') return { ...prefs, page, agentsView: side as AgentsView, agentsSession: session }
  if (page === 'machines') return { ...prefs, page, machinesView: side as MachinesView }
  if (page === 'settings') return { ...prefs, page, settingsTab: side as SettingsTab }
  return { ...prefs, page }
}

/** The place a step in the history was left at, or null for a step this did not make, or one from a build with other pages. */
export function placeIn(state: unknown): Place | null {
  const place = (state as { place?: Partial<Place> } | null)?.place
  if (!place || !isPage(place.page)) return null
  const { page, side } = place
  const known =
    page === 'activity'
      ? side === 'pulls' || side === 'agents'
      : page === 'agents'
        ? side === 'now' || side === 'history'
        : page === 'machines'
          ? side === 'now' || side === 'health'
          : page !== 'settings' || SETTINGS_TABS.some((tab) => tab === side)
  if (!known) return null
  const text = (value: unknown) => (typeof value === 'string' ? value : null)
  return { page, side: text(side), session: text(place.session), review: text(place.review) }
}

/**
 * Puts where you are in the history: a new step when the place has changed, and otherwise the step you are on brought up
 * to date. `unreadable` is a pull request that could not be opened, whose step is written over so Back does not try it again.
 */
export function recordPlace(place: Place, search: string, unreadable: string | null) {
  const { history, location } = window
  const at = placeIn(history.state)
  const moved = at !== null && JSON.stringify(at) !== JSON.stringify(place) && !(unreadable !== null && at.review === unreadable)
  if (!moved && at && JSON.stringify(at) === JSON.stringify(place) && search === location.search) return
  const url = `${location.pathname}${search}${location.hash}`
  try {
    if (moved) history.pushState({ place }, '', url)
    else history.replaceState({ ...(history.state as object | null), place }, '', url)
  } catch {
    // Browsers cap how often the address may change. The next change catches up.
  }
}
