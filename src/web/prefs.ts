import { stackMethodOf, type StackMethod } from '../shared/queue.ts'
import { DEFAULT_FILTERS, DEFAULT_SORT, isListName, type CiLevel, type Filters, type ListName, type Sort, type SortKey } from '../shared/types.ts'
import { DEFAULT_THEME, themeOf, type ThemeId } from '../shared/themes.ts'
import { christmasOf, type Christmas } from '../shared/christmas.ts'
import { animationsOf, type Animations } from './animations.ts'
import { notificationsOf, type Notifications } from './notifications.ts'
import type { PrLinkHost } from './pr-links.tsx'
import type { ActivityView } from './activity.tsx'
import type { AgentsGroup } from './agent-lines.ts'
import type { AgentsView } from './history.tsx'
import type { MachinesView } from './machines.tsx'
import { SETTINGS_TABS, type SettingsTab } from './settings.tsx'

/** Where the preferences are kept in this browser. index.html reads the theme from it before the page draws. */
export const PREFERENCES_KEY = 'pr-dash.preferences.v1'
const AGENT_GROUPS: AgentsGroup[] = ['state', 'cold', 'machine', 'pull']
const SORT_KEYS = new Set<SortKey>(['updated', 'created', 'size', 'title', 'repo', 'ci'])

export type DashboardPage = ListName | 'activity' | 'agents' | 'machines' | 'queue' | 'releases' | 'usage' | 'settings'

export type ListPreferences = {
  filters: Filters
  /** The sections that list their pull requests without a heading for each issue. */
  flat: string[]
}

export type Preferences = {
  sort: Sort
  views: Record<ListName, ListPreferences>
  expanded: string[]
  collapsed: string[]
  page: DashboardPage
  /** Which side of Activity was last on screen. */
  activityView: ActivityView
  /** Which side of Agents was last on screen. */
  agentsView: AgentsView
  machinesView: MachinesView
  /** The session open on the Agents page, by its `sessionKey`. Kept in the address and not saved. */
  agentsSession: string | null
  /** What the Agents page is grouped by. */
  agentsGroup: AgentsGroup
  /** The group of Settings last on screen. */
  settingsTab: SettingsTab
  prLinks: PrLinkHost
  /** The colour theme. */
  theme: ThemeId
  /** Whether the rail names each page beside its icon. */
  railNames: boolean
  /** Whether buttons click when pressed. */
  sounds: boolean
  /** Which notices are shown. */
  notifications: Notifications
  /** Whether the page animates: as the system's motion setting asks, or always, or never. */
  animations: Animations
  /** Whether decorations are offered for the time of year. */
  seasonal: boolean
  /** The Christmas decorations, or null if they have never been put up in this browser. */
  christmas: Christmas | null
  /** Whether a pull request's menu offers to merge it without its required approval. */
  mergeUnapproved: boolean
  /** How Merge lands a stack, unless that merge picks another way. */
  stackMethod: StackMethod
  /** Whether HTML comments in descriptions and comments are shown, muted. GitHub hides them. */
  markdownComments: boolean
  /** The T3 Code this browser is paired with, so its threads open in a tab. Null hands them off to the T3 Code app. */
  t3Origin: string | null
  /** False once the user has said not to be offered pairing with T3 Code again. */
  t3PairPrompt: boolean
}

export function loadPreferences(): Preferences {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? 'null') as Partial<Preferences> | null
    if (!raw) return fresh()
    const key = SORT_KEYS.has(raw.sort?.key as SortKey) ? (raw.sort!.key as SortKey) : DEFAULT_SORT.key
    const dir = raw.sort?.dir === 'asc' || raw.sort?.dir === 'desc' ? raw.sort.dir : DEFAULT_SORT.dir
    const page: DashboardPage = raw.page && PAGES.has(raw.page) ? raw.page : 'mine'
    return {
      sort: { key, dir },
      views: {
        mine: loadListPreferences(raw.views?.mine),
        review: loadListPreferences(raw.views?.review),
      },
      expanded: Array.isArray(raw.expanded) ? raw.expanded.filter((id) => typeof id === 'string') : [],
      collapsed: Array.isArray(raw.collapsed) ? raw.collapsed.filter((id) => typeof id === 'string') : [],
      page,
      activityView: raw.activityView === 'agents' ? 'agents' : 'pulls',
      agentsView: raw.agentsView === 'history' ? 'history' : 'now',
      machinesView: raw.machinesView === 'health' ? 'health' : 'now',
      agentsSession: null,
      agentsGroup: AGENT_GROUPS.find((group) => group === raw.agentsGroup) ?? 'state',
      settingsTab: SETTINGS_TABS.find((tab) => tab === raw.settingsTab) ?? 'repositories',
      prLinks: raw.prLinks === 'github' || raw.prLinks === 'graphite' ? raw.prLinks : 'dash',
      theme: themeOf(raw.theme).id,
      railNames: raw.railNames === true,
      sounds: raw.sounds !== false,
      notifications: notificationsOf(raw.notifications),
      animations: animationsOf(raw.animations),
      seasonal: raw.seasonal !== false,
      christmas: christmasOf(raw.christmas),
      mergeUnapproved: raw.mergeUnapproved === true,
      stackMethod: stackMethodOf(raw.stackMethod),
      markdownComments: raw.markdownComments === true,
      t3PairPrompt: raw.t3PairPrompt !== false,
      t3Origin: typeof raw.t3Origin === 'string' && /^https?:\/\//.test(raw.t3Origin) ? raw.t3Origin : null,
    }
  } catch {
    return fresh()
  }
}

export function savePreferences(prefs: Preferences) {
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify(prefs))
}

function fresh(): Preferences {
  return {
    sort: DEFAULT_SORT,
    views: {
      mine: { filters: { ...DEFAULT_FILTERS }, flat: [] },
      review: { filters: { ...DEFAULT_FILTERS }, flat: [] },
    },
    expanded: [],
    collapsed: [],
    page: 'mine',
    activityView: 'pulls',
    agentsView: 'now',
    machinesView: 'now',
    agentsSession: null,
    agentsGroup: 'state',
    settingsTab: 'repositories',
    prLinks: 'dash',
    theme: DEFAULT_THEME,
    railNames: false,
    sounds: true,
    notifications: notificationsOf(null),
    animations: 'system',
    seasonal: true,
    christmas: null,
    mergeUnapproved: false,
    stackMethod: 'one-at-a-time',
    markdownComments: false,
    t3Origin: null,
    t3PairPrompt: true,
  }
}

function loadListPreferences(raw: Partial<ListPreferences> | undefined): ListPreferences {
  return {
    filters: { ...DEFAULT_FILTERS, ...(raw?.filters ?? {}) },
    flat: Array.isArray(raw?.flat) ? raw.flat.filter((id) => typeof id === 'string') : [],
  }
}

const PAGES = new Set<DashboardPage>(['mine', 'review', 'activity', 'agents', 'machines', 'queue', 'releases', 'usage', 'settings'])
export const isPage = (name: unknown): name is DashboardPage => PAGES.has(name as DashboardPage)
const CI = new Set<CiLevel>(['red', 'yellow', 'green', 'pending', 'none'])
const REVIEW = new Set<Filters['review']>(['unmet', 'met', 'human', 'changes', 'none'])
const FILTER_PARAMS = ['q', 'repo', 'ci', 'review', 'approved', 'initiative', 'awaiting', 'requested', 'approval', 'drafts']

/** The pull request an address opens on the review page, by its key. */
export const reviewIn = (search: string): string | null => new URLSearchParams(search).get('pull') || null

/** The address query for the open page, its filters and the pull request being reviewed over it. Anything at its default is left out. */
export function locationSearch(prefs: Preferences, review: string | null = null): string {
  const params = new URLSearchParams()
  if (prefs.page !== 'mine') params.set('view', prefs.page)
  if (prefs.page === 'activity' && prefs.activityView === 'agents') params.set('of', 'agents')
  if (prefs.page === 'agents' && prefs.agentsView === 'history') params.set('of', 'history')
  else if (prefs.page === 'agents' && prefs.agentsSession) params.set('session', prefs.agentsSession)
  if (prefs.page === 'machines' && prefs.machinesView === 'health') params.set('of', 'health')
  if (isListName(prefs.page)) {
    const filters = prefs.views[prefs.page].filters
    if (filters.query) params.set('q', filters.query)
    if (filters.repo) params.set('repo', filters.repo)
    if (filters.ci !== 'all') params.set('ci', filters.ci)
    if (filters.review !== 'all') params.set('review', filters.review)
    if (filters.approvedByMe !== 'all') params.set('approved', filters.approvedByMe)
    if (filters.initiativeId) params.set('initiative', filters.initiativeId)
    if (filters.awaitingOnly) params.set('awaiting', '1')
    if (filters.requestedOnly && prefs.page === 'review') params.set('requested', '1')
    if (filters.approvalNeeded) params.set('approval', 'needed')
    if (filters.hideDrafts) params.set('drafts', 'hide')
  }
  if (review) params.set('pull', review)
  const text = params.toString()
  return text ? `?${text}` : ''
}

/**
 * Saved preferences with the address applied on top. An address that names a page or a filter decides the page.
 * One that names a filter replaces every filter on that page, so a link always opens the same list.
 * A bare address changes nothing.
 */
export function withLocation(prefs: Preferences, search: string): Preferences {
  const params = new URLSearchParams(search)
  const view = params.get('view') as DashboardPage | null
  const filtered = FILTER_PARAMS.some((name) => params.has(name))
  if (!filtered && !(view && PAGES.has(view))) return prefs
  const page = view && PAGES.has(view) ? view : 'mine'
  // A link to Activity says which side it shows, so one without `of` is the pull requests.
  if (page === 'activity') return { ...prefs, page, activityView: params.get('of') === 'agents' ? 'agents' : 'pulls' }
  if (page === 'agents') return { ...prefs, page, agentsView: params.get('of') === 'history' ? 'history' : 'now', agentsSession: params.get('session') || null }
  if (page === 'machines') return { ...prefs, page, machinesView: params.get('of') === 'health' ? 'health' : 'now' }
  if (!filtered || (page !== 'mine' && page !== 'review')) return { ...prefs, page }
  const ci = params.get('ci') as CiLevel
  const review = params.get('review') as Filters['review']
  const approved = params.get('approved')
  const filters: Filters = {
    ...DEFAULT_FILTERS,
    query: params.get('q') ?? '',
    repo: params.get('repo') || null,
    ci: CI.has(ci) ? ci : 'all',
    review: REVIEW.has(review) ? review : 'all',
    approvedByMe: approved === 'only' || approved === 'exclude' ? approved : 'all',
    initiativeId: params.get('initiative') || null,
    awaitingOnly: params.get('awaiting') === '1',
    requestedOnly: page === 'review' && params.get('requested') === '1',
    approvalNeeded: params.get('approval') === 'needed',
    hideDrafts: params.get('drafts') === 'hide',
  }
  return { ...prefs, page, views: { ...prefs.views, [page]: { ...prefs.views[page], filters } } }
}
