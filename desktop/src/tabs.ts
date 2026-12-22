import { clipboard, ipcMain, Menu, shell, WebContentsView, type BaseWindow, type MenuItemConstructorOptions, type Session, type WebContents } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DESKTOP_PAGES, raiseInPage, type DesktopEvents, type DesktopPage as DashboardPage } from '../../src/shared/desktop-events.ts'
import { iconState } from '../../src/shared/icon.ts'
import { queueSummary, type QueueSnapshot, type QueueSummary } from '../../src/shared/queue.ts'
import { DockIcon, RASTERIZE } from './dock-icon.ts'
import { themeOf, type Theme, type ThemeId } from '../../src/shared/themes.ts'
import { activeChristmas, christmasOf } from '../../src/shared/christmas.ts'
import { sceneSvg } from '../../src/shared/scene.ts'
import { animationsOf, type Animations } from '../../src/web/animations.ts'
import type { Snapshot, Sort } from '../../src/shared/types.ts'
import {
  buildSidebar,
  GROUPINGS,
  isAppLink,
  isGrouping,
  linearStayUrl,
  prRef,
  pruneAgentState,
  runsShownAt,
  shareUrl,
  unreadRuns,
  type AgentState,
  type DashboardPrefs,
  type Grouping,
  type SidebarModel,
  type TabInfo,
} from './sidebar.ts'
import {
  connectAnswer,
  connectOutcome,
  isConnectAction,
  isT3ConnectLink,
  isT3Handoff,
  isT3PairLink,
  T3_CONNECT_COPIED,
  T3_PROMPT_CSS,
  T3_PROMPT_SCRIPT,
  t3ConnectScript,
  t3PromptAction,
  t3PromptUpdate,
  type T3ConnectAction,
  type T3PromptAction,
} from './t3-prompt.ts'
import { agentKindLabel, pairingCode, startingAgent, t3ThreadUrl, type StartingAgent } from '../../src/shared/agents.ts'

export const STRIP_HEIGHT = 40
const SIDEBAR_WIDTH = 264
const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 560
const PAGE_MIN = 320
const ZOOM_LIMIT = 4
const SNAPSHOT_INTERVAL_MS = 30_000
const QUEUE_INTERVAL_MS = 2_000
const QUEUE_IDLE_MS = 15_000
const REST_AFTER_MS = 30 * 60_000
const REST_CHECK_MS = 60_000
const PREFERENCES_KEY = 'pr-dash.preferences.v1'
/** Chromium's code for a load that was called off, as a navigation this window stopped is. */
const LOAD_ABORTED = -3
/** How often, and how many times, an approval the dashboard's server did not answer is put to it again. A restart takes a few seconds. */
const CONNECT_RETRY_MS = 1500
const CONNECT_RETRIES = 10

type Tab = {
  id: number
  /** The tab's page, or null while it is put away: every page is a process of its own, so only tabs in use keep one. */
  view: WebContentsView | null
  /** When the tab was last looked at, or was opened if it has not been. */
  usedAt: number
  pinned: boolean
  title: string
  favicon: string | null
  loading: boolean
  url: string
  /** Where the sidebar files this tab. It follows `url` except while the tab is the one being looked at. */
  placedUrl: string
  /** False until the first page has loaded, so a redirect on the way in still decides the tab's place. */
  settled: boolean
  parent: number | null
  /** The pull request this tab last showed, or the one the tab it was opened from came from. */
  origin: string | null
  /** The agent the dashboard opened this tab for. Dropped once a snapshot read after the tab reached a page says what the tab shows. */
  starting: StartingAgent | null
  /** When that tab first reached a page. */
  landedAt: number | null
  /** Set while the tab shows T3 Code's approval page for the sign-in Settings started. */
  connect: T3Connect | null
}

type T3Connect = {
  /** The T3 Code whose pages carry the note. */
  origin: string
  /** The pairing code put on the clipboard for that page, once it is made. Null when none could be made. */
  code: Promise<string | null>
  /** The user closed the note, so the next page does not bring it back. */
  dismissed: boolean
  /** How many times the dashboard's server has been asked again for an approval it did not answer. */
  retries: number
}

/**
 * `parents` holds, for each address, the index of the tab it was opened from, and `origins` the pull request it came from.
 * `titles` and `favicons` are what each tab showed last, which name it until its page is loaded again.
 */
export type SavedTabs = {
  urls: string[]
  active: number
  parents?: (number | null)[]
  origins?: (string | null)[]
  titles?: (string | null)[]
  favicons?: (string | null)[]
}

export type SidebarState = { open: boolean; width: number; grouping: Grouping; collapsed: string[]; earlierOpen: boolean; linearByProject: boolean }

/** A page of the dashboard the sidebar links to. `list` is whichever list was open last. */

/** `theme` is the name of the theme the dashboard was last in. */
export type TabsOptions = { sidebar?: Partial<SidebarState> | null; agentFile: string; theme?: unknown }

/**
 * Resolves true once T3 Code has taken the pairing link and moved on from its pairing page.
 * A refused link stays on that page, so it resolves false after waiting a while.
 */
function leftPairing(contents: WebContents): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (left: boolean) => {
      clearTimeout(timer)
      contents.off('did-navigate', check)
      contents.off('did-navigate-in-page', check)
      resolve(left)
    }
    const check = () => {
      try {
        if (new URL(contents.getURL()).pathname !== '/pair') done(true)
      } catch {
        done(false)
      }
    }
    const timer = setTimeout(() => done(false), 15_000)
    contents.on('did-navigate', check)
    contents.on('did-navigate-in-page', check)
    check()
  })
}

function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/** Where a tab is now, or where it is headed while its first page loads, as an address to hand on. */
function linkOf(tab: Tab): string {
  return shareUrl(tab.view?.webContents.getURL() || tab.url)
}

// One window: the tab strip on top, the active tab's page below. The first
// tab is the dashboard and cannot be closed.
export class Tabs {
  private readonly chrome: WebContentsView
  private readonly tabs: Tab[] = []
  private readonly closed: string[] = []
  private activeId = 0
  private nextId = 0
  private updateReady = false
  private readonly sidebar: SidebarState
  private readonly agentFile: string
  private agentState: AgentState
  private data: Snapshot | null = null
  private prefs: DashboardPrefs = { mineFlat: [], reviewFlat: [] }
  /** The dashboard's colour theme, which the window follows. */
  private theme: Theme
  /** The dashboard's choice of animations, which the strip and sidebar follow. */
  private animations: Animations = 'system'
  /** The Christmas scene the dashboard's decorations put at the foot of the sidebar, as SVG markup, or empty for none. */
  private scene = ''
  private overlay = false
  /** Agent runs read in the active tab, kept in their row until another tab is chosen. */
  private held: string[] = []
  /** Tabs in the order they were last looked at, newest last. */
  private readonly visited: number[] = []
  private fetching = false
  private queue: QueueSummary | null = null
  private snapshotTag: string | null = null
  private queueTag: string | null = null
  /** What in Settings wants putting right, as the dashboard page puts it. Empty when nothing does. */
  private settingsAttention = ''
  /** Whether release trains are set up, as the dashboard page says. The sidebar links to them only then. */
  private releases = false
  /** The state of the machine most in need of a look, or `fine`, as the dashboard page says. Empty while it has no Machines button. */
  private machines = ''
  private fetchingQueue = false
  /** The room the dashboard's rail and status bar take, in its own units. Null until its page says, and for a build that has neither. */
  private frame: { rail: number; bar: number } | null = null
  /** Whether the dashboard was last told a tab covers it. */
  private covered: boolean | null = null
  // The shell's own page draws the icon, since it is the one page that is always there.
  private readonly dockIcon = new DockIcon((svg) => this.chrome.webContents.executeJavaScript(`(${RASTERIZE})(${JSON.stringify(svg)})`) as Promise<string>)
  private refreshTimer: NodeJS.Timeout | null = null
  onChange: () => void = () => {}
  onApplyUpdate: () => void = () => {}

  constructor(
    private readonly win: BaseWindow,
    private readonly session: Session,
    private readonly dashboardUrl: string,
    options: TabsOptions,
  ) {
    this.sidebar = {
      open: options.sidebar?.open === true,
      width: clampWidth(options.sidebar?.width),
      grouping: isGrouping(options.sidebar?.grouping) ? options.sidebar.grouping : 'match',
      collapsed: Array.isArray(options.sidebar?.collapsed) ? options.sidebar.collapsed.filter((id) => typeof id === 'string') : [],
      earlierOpen: options.sidebar?.earlierOpen === true,
      linearByProject: options.sidebar?.linearByProject !== false,
    }
    this.theme = themeOf(options.theme)
    this.agentFile = options.agentFile
    this.agentState = readAgentState(options.agentFile)
    this.chrome = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload.cjs') } })
    // The view fills the window: the sidebar and the strip are its opaque
    // parts, and the rest shows through to the page when a menu raises it.
    this.chrome.setBackgroundColor('#00000000')
    win.contentView.addChildView(this.chrome)
    void this.chrome.webContents.loadFile(path.join(__dirname, 'chrome', 'index.html'))
    // The strip's zoom is remembered between launches, and the page below has to start where the strip ends.
    this.chrome.webContents.on('did-finish-load', () => this.layout())

    ipcMain.on('chrome', (event, command: string, arg?: number | string | boolean) => {
      if (event.sender !== this.chrome.webContents) return
      const id = typeof arg === 'number' ? arg : undefined
      const key = typeof arg === 'string' ? arg : undefined
      if (command === 'ready') this.publish()
      else if (command === 'select' && typeof id === 'number') this.activate(id)
      else if (command === 'close' && typeof id === 'number') this.close(id)
      else if (command === 'toggle-sidebar') this.toggleSidebar()
      else if (command === 'grouping-menu') this.groupingMenu()
      else if (command === 'toggle-group' && key) this.toggleGroup(key)
      else if (command === 'toggle-earlier') this.setSidebar({ earlierOpen: !this.sidebar.earlierOpen })
      else if (command === 'agent-open' && key) this.openAgent(key)
      else if (command === 'agent-dismiss' && key) this.dismissAgent(key)
      else if (command === 'agents-clear') this.clearUnread()
      else if (command === 'overlay') this.setOverlay(arg === true)
      else if (command === 'flight-target' && key) this.flightTarget(key)
      else if (command === 'sidebar-width' && typeof id === 'number') this.setWidth(id)
      else if (command === 'dashboard' && DESKTOP_PAGES.includes(key as DashboardPage)) this.showDashboard(key as DashboardPage)
      else if (command === 'machines') this.showMachines()
      else if (command === 'back') this.back()
      else if (command === 'forward') this.forward()
      else if (command === 'reload') this.reload()
      else if (command === 'open-external') this.openExternal()
      else if (command === 'copy-link') this.copyLink()
      else if (command === 'tab-menu' && typeof id === 'number') this.tabMenu(id)
      else if (command === 'apply-update') this.onApplyUpdate()
    })

    ipcMain.on('dashboard', (event, command: string, rail?: unknown, bar?: unknown) => {
      if (event.sender !== this.dash) return
      if (command === 'front') this.activate(this.dashboard.id)
      else if (command === 'frame' && isLength(rail) && isLength(bar)) {
        this.frame = rail > 0 || bar > 0 ? { rail, bar } : null
        // A page that has just loaded knows neither.
        this.covered = null
        this.layout()
      }
    })

    for (const event of ['resize', 'enter-full-screen', 'leave-full-screen'] as const) {
      win.on(event as 'resize', () => {
        this.layout()
        this.publish()
      })
    }

    const dashboard = this.create(dashboardUrl, { pinned: true })
    // The local API can merge pull requests and has no login. Only the
    // dashboard tab may call it; a page in another tab may not.
    const apiOrigin = new URL(dashboardUrl).origin
    // A session takes one listener here, so it also keeps Linear in the window.
    // Linear's page hands a link to its desktop app, through a server that app
    // runs on this machine, unless the address says not to.
    session.webRequest.onBeforeRequest(
      { urls: [`${apiOrigin}/*`, 'https://linear.app/*', 'http://127.0.0.1/linear/*', 'http://localhost/linear/*'] },
      (details, done) => {
        if (details.url.startsWith(`${apiOrigin}/`)) {
          // Only the dashboard's own page may reach its server, which acts with the user's GitHub token.
          // The one way in for a tab is the page T3 Code sends it to with the answer to a sign-in: that page
          // is outside the API, and does nothing without the secret the sign-in was started with.
          const answer = details.resourceType === 'mainFrame' && details.method === 'GET' && connectAnswer(details.url, dashboardUrl) !== null
          return done({ cancel: details.webContentsId !== this.dash.id && !answer })
        }
        if (!details.url.startsWith('https://linear.app/')) return done({ cancel: true })
        const stay = details.resourceType === 'mainFrame' && details.method === 'GET' ? linearStayUrl(details.url) : null
        done(stay ? { redirectURL: stay } : {})
      },
    )
    // The dashboard reads the snapshot again whenever something changes, and
    // writes when the user acts. Either is the moment to read it here too.
    // A read that came back unchanged says nothing new.
    session.webRequest.onCompleted({ urls: [`${apiOrigin}/api/*`] }, (details) => {
      if (details.method !== 'GET') {
        this.refreshSoon()
        void this.refreshQueue()
      } else if (details.url.includes('/api/snapshot') && details.statusCode !== 304) this.refreshSoon()
    })
    win.on('focus', () => {
      this.noteSeen()
      this.publish()
    })
    const poll = setInterval(() => void this.refresh(), SNAPSHOT_INTERVAL_MS)
    // The queue moves on its own while a merge runs, so it is read more often than the snapshot.
    // An empty one is read now and then, in case something was queued from elsewhere.
    let queuePoll: NodeJS.Timeout | undefined
    const pollQueue = async () => {
      await this.refreshQueue()
      if (!win.isDestroyed()) queuePoll = setTimeout(pollQueue, this.queue?.count ? QUEUE_INTERVAL_MS : QUEUE_IDLE_MS)
    }
    const rest = setInterval(() => this.rest(), REST_CHECK_MS)
    win.on('closed', () => {
      clearInterval(poll)
      clearTimeout(queuePoll)
      clearInterval(rest)
    })
    void this.refresh()
    void pollQueue()
    this.activate(dashboard.id)
  }

  get sidebarState(): SidebarState {
    return this.sidebar
  }

  get themeId(): ThemeId {
    return this.theme.id
  }

  toggleSidebar() {
    this.setSidebar({ open: !this.sidebar.open })
    this.layout()
    void this.refreshQueue()
  }

  private setWidth(width: number) {
    this.sidebar.width = clampWidth(width)
    this.layout()
    this.changed()
  }

  /** Zooms the strip and sidebar when they have the keyboard, and the page otherwise. Null goes back to actual size. */
  zoom(step: number | null) {
    const target = this.chrome.webContents.isFocused() ? this.chrome.webContents : this.page
    target.setZoomLevel(step === null ? 0 : Math.max(-ZOOM_LIMIT, Math.min(ZOOM_LIMIT, target.getZoomLevel() + step)))
    this.layout()
  }

  // The dashboard is one page that shows a list, the agents, the release trains, the merge queue or settings.
  // It keeps its own scroll position for each, so this only asks it to switch.
  private showDashboard(page: DashboardPage) {
    this.activate(this.dashboard.id)
    const contents = this.dash
    if (page === 'list' && dashboardPage(this.dashboard.url) === 'list') return
    void contents.executeJavaScript(raiseInPage('pr-dash:page', page)).catch(() => undefined)
  }

  /** Asks the dashboard for its Machines page, by an event because `DESKTOP_PAGES` has no entry for it. */
  private showMachines() {
    this.activate(this.dashboard.id)
    void this.dash.executeJavaScript(raiseInPage('pr-dash:machines', null)).catch(() => undefined)
  }

  private setSidebar(patch: Partial<SidebarState>) {
    Object.assign(this.sidebar, patch)
    this.changed()
  }

  private toggleGroup(id: string) {
    const collapsed = this.sidebar.collapsed.includes(id) ? this.sidebar.collapsed.filter((item) => item !== id) : [...this.sidebar.collapsed, id]
    this.setSidebar({ collapsed })
  }

  private groupingMenu() {
    Menu.buildFromTemplate([
      ...GROUPINGS.map(({ value, label }) => ({
        label,
        type: 'radio' as const,
        checked: this.sidebar.grouping === value,
        click: () => this.setSidebar({ grouping: value }),
      })),
      { type: 'separator' },
      {
        label: 'Linear Tabs by Project',
        type: 'checkbox',
        checked: this.sidebar.linearByProject,
        enabled: this.sidebar.grouping !== 'none',
        click: () => this.setSidebar({ linearByProject: !this.sidebar.linearByProject }),
      },
    ]).popup({ window: this.win })
  }

  // A menu drawn by the strip has to sit over the page, so the strip's view
  // goes on top while one is open.
  private setOverlay(on: boolean) {
    this.overlay = on
    this.layout()
    if (on) this.chrome.webContents.focus()
    else this.page.focus()
  }

  // A task flies from where it was started on the dashboard to where its agent is listed in the strip's
  // page, which lies under the dashboard's. Each page plays the same flight in its own measure, and shows
  // the part that is over it, so nothing covers the dashboard and it can be used all the while. The page
  // and the strip can be zoomed apart, so a place is turned from one's units to the other's here.
  private sendOff(opened: Tab, starting: StartingAgent) {
    if (!starting.from || this.activeId !== this.dashboard.id) return
    const page = this.dash.getZoomFactor()
    const own = this.chrome.webContents.getZoomFactor()
    const bounds = this.awake(this.dashboard).getBounds()
    const box = starting.from
    this.chrome.webContents.send('flight', {
      key: `starting:${opened.id}`,
      label: agentKindLabel(starting.kind),
      from: { x: (bounds.x + box.x * page) / own, y: (bounds.y + box.y * page) / own, width: (box.width * page) / own, height: (box.height * page) / own },
    })
  }

  /** The strip's answer: where the task lands, and when both pages start. Passed on to the dashboard in its own units. */
  private flightTarget(answer: string) {
    let to: { x: number; y: number; width: number; height: number } | null = null
    let at: unknown
    try {
      const read = JSON.parse(answer) as { to?: Record<string, unknown> | null; at?: unknown }
      at = read.at
      const box = read.to
      if (box && [box.x, box.y, box.width, box.height].every((part) => typeof part === 'number' && Number.isFinite(part))) {
        const page = this.dash.getZoomFactor()
        const own = this.chrome.webContents.getZoomFactor()
        const bounds = this.awake(this.dashboard).getBounds()
        const [x, y, width, height] = [box.x, box.y, box.width, box.height] as number[]
        to = { x: (x! * own - bounds.x) / page, y: (y! * own - bounds.y) / page, width: (width! * own) / page, height: (height! * own) / page }
      }
    } catch {
      return
    }
    if (typeof at !== 'number' || !Number.isFinite(at)) return
    void this.dash.executeJavaScript(raiseInPage('pr-dash:flight', { to, at })).catch(() => undefined)
  }

  private model(): SidebarModel {
    return buildSidebar({
      tabs: this.tabs.map(
        (tab): TabInfo => ({
          id: tab.id,
          pinned: tab.pinned,
          url: tab.url,
          placedUrl: tab.placedUrl,
          title: tab.title,
          favicon: tab.favicon,
          loading: tab.loading,
          parent: tab.parent,
          origin: tab.origin,
          starting: tab.starting,
        }),
      ),
      activeId: this.activeId,
      data: this.data,
      grouping: this.sidebar.grouping,
      prefs: this.prefs,
      collapsed: this.sidebar.collapsed,
      linearByProject: this.sidebar.linearByProject,
      agentState: this.agentState,
      held: this.held,
      now: Date.now(),
    })
  }

  /** Tabs in the order the user sees them: the sidebar's when it is open, the strip's otherwise. */
  private ordered(): Tab[] {
    const byId = new Map(this.tabs.map((tab) => [tab.id, tab]))
    const model = this.model()
    if (!this.sidebar.open) return model.strip.flatMap((item) => byId.get(item.id) ?? [])
    return [this.dashboard, ...model.order.flatMap((id) => byId.get(id) ?? [])]
  }

  private refreshSoon() {
    if (this.refreshTimer) return
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      void this.refresh()
    }, 250)
  }

  private async refresh() {
    if (this.fetching || this.win.isDestroyed()) return
    this.fetching = true
    const asked = Date.now()
    try {
      const known = this.data ? this.snapshotTag : null
      const res = await fetch(`${this.dashboardUrl}/api/snapshot`, {
        headers: known ? { 'If-None-Match': known } : {},
        signal: AbortSignal.timeout(10_000),
      })
      // One unchanged since the last read comes back empty, as a 304, and the last is kept.
      if (res.ok) {
        this.snapshotTag = res.headers.get('ETag')
        this.data = (await res.json()) as Snapshot
        // This snapshot has the agent of any tab that was on its page before the snapshot was asked for.
        for (const tab of this.tabs) if (tab.landedAt !== null && tab.landedAt < asked) tab.starting = null
        this.saveAgentState(pruneAgentState(this.agentState, this.data))
      }
      await this.readPrefs()
    } catch {
      // The server restarts during an update. The last snapshot stays until the next read.
    } finally {
      this.fetching = false
    }
    if (this.win.isDestroyed()) return
    this.noteSeen()
    this.publish()
  }

  // The sidebar and the Dock icon both show the queue, so it is read whether or not the sidebar is open.
  private async refreshQueue() {
    if (this.fetchingQueue || this.win.isDestroyed()) return
    this.fetchingQueue = true
    let next = this.queue
    try {
      const res = await fetch(`${this.dashboardUrl}/api/merge-queue`, {
        headers: this.queueTag ? { 'If-None-Match': this.queueTag } : {},
        signal: AbortSignal.timeout(5_000),
      })
      if (res.ok) {
        this.queueTag = res.headers.get('ETag')
        next = queueSummary(((await res.json()) as QueueSnapshot).entries)
      }
    } catch {
      // The server restarts during an update. The last reading stays until the next one.
    } finally {
      this.fetchingQueue = false
    }
    if (this.win.isDestroyed() || JSON.stringify(next) === JSON.stringify(this.queue)) return
    this.queue = next
    this.publish()
  }

  // How the dashboard groups its lists lives in the dashboard page's own storage.
  private async readPrefs() {
    const contents = this.dash
    if (contents.isDestroyed() || contents.isLoading()) return
    // The page also says, on its root element, what in Settings wants putting right, if anything.
    const [raw, attention, releases, machines] = (await contents.executeJavaScript(
      `[localStorage.getItem(${JSON.stringify(PREFERENCES_KEY)}), document.documentElement.dataset.settingsAttention ?? '', document.documentElement.dataset.releases ?? '', document.documentElement.dataset.machines ?? '']`,
    )) as [unknown, unknown, unknown, unknown]
    this.settingsAttention = typeof attention === 'string' ? attention : ''
    this.releases = releases === 'on'
    this.machines = typeof machines === 'string' ? machines : ''
    if (typeof raw !== 'string') return
    const { views, sort, theme, animations, t3Origin, t3PairPrompt, seasonal, christmas } = JSON.parse(raw) as {
      views?: Record<string, { flat?: unknown } | undefined>
      sort?: Partial<Sort>
      theme?: unknown
      animations?: unknown
      seasonal?: unknown
      christmas?: unknown
      t3Origin?: unknown
      t3PairPrompt?: unknown
    }
    this.prefs = {
      mineFlat: flatSections(views?.mine?.flat),
      reviewFlat: flatSections(views?.review?.flat),
      sort: typeof sort?.key === 'string' && (sort.dir === 'asc' || sort.dir === 'desc') ? { key: sort.key, dir: sort.dir } : undefined,
      t3Origin: typeof t3Origin === 'string' ? t3Origin : null,
      t3PairPrompt: t3PairPrompt !== false,
    }
    this.setTheme(themeOf(theme))
    this.animations = animationsOf(animations)
    const decorations = activeChristmas(christmasOf(christmas), seasonal !== false, new Date())
    this.scene = decorations ? sceneSvg(decorations.scene) : ''
  }

  /** Paints the window behind its pages in the theme's page colour. The strip and sidebar take the theme when it is next published. */
  private setTheme(theme: Theme) {
    if (theme.id === this.theme.id) return
    this.theme = theme
    this.win.setBackgroundColor(theme.bg)
    for (const tab of this.tabs) tab.view?.setBackgroundColor(theme.bg)
    this.onChange()
  }

  /** Tells the dashboard page, which keeps these settings, about a change made from a tab. */
  private tellDashboard(detail: DesktopEvents['pr-dash:t3']) {
    void this.dash.executeJavaScript(raiseInPage('pr-dash:t3', detail)).catch(() => undefined)
  }

  /**
   * Pairs this app with T3 Code out of sight: the pairing link is opened in a page that
   * is never shown, which shares the tabs' sign-ins, and that page is dropped once T3 Code
   * has taken the link. The dashboard is told if T3 Code did not take it.
   */
  private async pairUnseen(pairUrl: string) {
    const view = new WebContentsView({ webPreferences: { session: this.session, backgroundThrottling: false } })
    try {
      await view.webContents.loadURL(pairUrl)
      if (!(await leftPairing(view.webContents))) throw new Error('T3 Code did not take the pairing link.')
    } catch {
      this.prefs = { ...this.prefs, t3Origin: null }
      this.tellDashboard({ failed: true })
    } finally {
      view.webContents.close()
    }
  }

  /** Lays the note about pairing over T3 Code's hand-off page, unless this app is paired or the user said not to ask. */
  private offerPairing(tab: Tab) {
    const contents = this.awake(tab).webContents
    if (!isT3Handoff(contents.getURL()) || this.prefs.t3Origin || this.prefs.t3PairPrompt === false) return
    void contents
      .insertCSS(T3_PROMPT_CSS)
      .then(() => contents.executeJavaScript(T3_PROMPT_SCRIPT))
      .catch(() => undefined)
  }

  /** A pairing link from the dashboard's server, which only makes one for a page of its own. So the dashboard page asks. */
  private async pairLink(signIn = false): Promise<{ pairUrl: string; origin: string }> {
    const made = (await this.dash.executeJavaScript(
      `fetch('/api/agents/t3/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '${JSON.stringify({ signIn })}' }).then(async (res) => ({ ok: res.ok, body: await res.json().catch(() => ({})) }))`,
    )) as { ok: boolean; body: { pairUrl?: unknown; origin?: unknown; error?: unknown } }
    const { pairUrl, origin } = made.body
    if (!made.ok || typeof pairUrl !== 'string' || typeof origin !== 'string' || !isWebUrl(origin) || !pairUrl.startsWith(`${origin}/`)) {
      throw new Error(typeof made.body.error === 'string' ? made.body.error : 'Could not pair with T3 Code.')
    }
    return { pairUrl, origin }
  }

  /**
   * Opens T3 Code's approval page for the sign-in Settings started. That page asks a browser it does
   * not know for a pairing code, so one is put on the clipboard and a note on the page says to paste it.
   */
  private connectT3(url: string, from: Tab) {
    const tab = this.create(url, { after: from })
    const code = this.pairLink(true)
      .then(({ pairUrl }) => pairingCode(pairUrl))
      .catch(() => null)
    tab.connect = { origin: new URL(url).origin, code, dismissed: false, retries: 0 }
    void code.then((made) => {
      if (made) clipboard.writeText(made)
    })
    this.activate(tab.id)
  }

  /** Lays the note about the pairing code over T3 Code's pages while the sign-in is in this tab. */
  private async explainConnect(tab: Tab) {
    const connect = tab.connect
    // With no code on the clipboard there is nothing to paste, and the note would mislead.
    const code = connect ? await connect.code : null
    if (!connect || !code) return
    const contents = tab.view?.webContents
    if (!contents || contents.isDestroyed() || tab.connect !== connect || connect.dismissed || !contents.getURL().startsWith(`${connect.origin}/`)) return
    await contents
      .insertCSS(T3_PROMPT_CSS)
      .then(() => contents.executeJavaScript(t3ConnectScript(code)))
      .catch(() => undefined)
  }

  private async connectAction(tab: Tab, action: T3ConnectAction) {
    const connect = tab.connect
    if (!connect) return
    if (action === 'dismiss') {
      connect.dismissed = true
      return
    }
    const code = await connect.code
    if (!code) return
    clipboard.writeText(code)
    void tab.view?.webContents.executeJavaScript(T3_CONNECT_COPIED).catch(() => undefined)
  }

  /** The sign-in is over, approved or not: back to Settings, which looks again at whether PR Dash is connected. */
  private connectEnded(unanswered = false) {
    if (this.win.isDestroyed() || this.dash.isDestroyed()) return
    this.showDashboard('settings')
    void this.dash.executeJavaScript(raiseInPage('pr-dash:t3-connect', { ended: true, unanswered })).catch(() => undefined)
  }

  /** Closes the sign-in's tab, which has nothing left to show, and goes back to Settings. */
  private connectDone(tab: Tab, unanswered = false) {
    tab.connect = null
    // Not `close`, which would keep the address to reopen, and it works once.
    const contents = tab.view?.webContents
    this.forget(tab.id)
    contents?.close()
    this.connectEnded(unanswered)
  }

  /**
   * The dashboard's server did not answer when T3 Code sent the tab back to it. It restarts for an update
   * as tabs change, so an approval is put to it again for a while: the code it carries is what signs PR Dash in.
   */
  private connectUnanswered(tab: Tab, url: string) {
    const connect = tab.connect
    if (!connect || !connectAnswer(url, this.dashboardUrl)) return
    const answer = connectAnswer(url, this.dashboardUrl)
    if (answer === 'denied' || connect.retries >= CONNECT_RETRIES) return this.connectDone(tab, answer === 'approved')
    connect.retries += 1
    setTimeout(() => {
      const contents = tab.view?.webContents
      if (tab.connect === connect && contents && !contents.isDestroyed()) void contents.loadURL(url).catch(() => undefined)
    }, CONNECT_RETRY_MS)
  }

  /** Where the sign-in's tab went. Once T3 Code has sent it back with an answer, the tab has nothing left to show. */
  private connectMoved(tab: Tab, url: string, status: number) {
    if (!tab.connect) return
    const outcome = connectOutcome(url, status, this.dashboardUrl)
    // A sign-in that was approved and still did not take stays, since its page says why.
    if (outcome === 'failed') tab.connect = null
    else if (outcome === 'done') this.connectDone(tab)
  }

  private async pairingAction(tab: Tab, action: T3PromptAction) {
    const contents = this.awake(tab).webContents
    const update = (change: Parameters<typeof t3PromptUpdate>[0]) => contents.executeJavaScript(t3PromptUpdate(change)).catch(() => undefined)
    if (action === 'settings') {
      this.showDashboard('settings')
      return this.tellDashboard({ show: true })
    }
    if (action === 'never') {
      this.prefs = { ...this.prefs, t3PairPrompt: false }
      this.tellDashboard({ prompt: false })
      return void update('remove')
    }
    const handoff = contents.getURL()
    await update({ busy: true })
    try {
      const { pairUrl, origin } = await this.pairLink()
      await contents.loadURL(pairUrl)
      if (!(await leftPairing(contents))) throw new Error('T3 Code did not take the pairing link.')
      this.prefs = { ...this.prefs, t3Origin: origin }
      this.tellDashboard({ origin })
      const thread = t3ThreadUrl(origin, handoff)
      if (thread) await contents.loadURL(thread)
    } catch (error) {
      await update({ busy: false, error: error instanceof Error ? error.message : 'Could not pair with T3 Code.' })
    }
  }

  private saveAgentState(next: AgentState) {
    if (JSON.stringify(next) === JSON.stringify(this.agentState)) return
    this.agentState = next
    try {
      writeFileSync(this.agentFile, JSON.stringify(next))
    } catch {
      // Read state is a convenience; the app works without it being kept.
    }
  }

  private markSeen(keys: string[]) {
    if (keys.length === 0) return
    const now = new Date().toISOString()
    this.saveAgentState({ ...this.agentState, seen: { ...this.agentState.seen, ...Object.fromEntries(keys.map((key) => [key, now])) } })
  }

  // An agent that finishes while its tab is in front has been seen. Its row
  // stays where it is until the user moves on, so it does not jump on a click.
  private noteSeen() {
    if (!this.win.isFocused()) return
    const keys = runsShownAt(this.active.url, this.data, this.agentState)
    this.held.push(...keys)
    this.markSeen(keys)
  }

  private openAgent(key: string) {
    const row = [...this.model().agents, ...this.model().earlier].find((item) => item.key === key)
    if (!row) return
    if (row.tabId !== null) this.activate(row.tabId)
    else if (row.url) this.open(row.url)
    if (row.mark !== 'read') this.held.push(key)
    this.markSeen([key])
    this.publish()
  }

  private dismissAgent(key: string) {
    const row = this.model().agents.find((item) => item.key === key)
    if (!row) return
    this.saveAgentState({ ...this.agentState, dismissed: [...this.agentState.dismissed, key] })
    if (row.tabId !== null) this.close(row.tabId)
    this.publish()
  }

  private clearUnread() {
    this.markSeen(unreadRuns(this.data, this.agentState))
    this.publish()
  }

  get dashboardActive(): boolean {
    return this.active.pinned
  }

  private get active(): Tab {
    return this.tabs.find((tab) => tab.id === this.activeId) ?? this.tabs[0]!
  }

  private get dashboard(): Tab {
    return this.tabs[0]!
  }

  /** The dashboard's page, which is never put away. */
  private get dash(): WebContents {
    return this.awake(this.dashboard).webContents
  }

  /** The page being looked at. */
  private get page(): WebContents {
    return this.awake(this.active).webContents
  }

  open(url: string, options: { background?: boolean; after?: Tab; reuse?: boolean } = {}) {
    if (isAppLink(url)) return void shell.openExternal(url)
    if (!isWebUrl(url)) return
    const from = options.after ?? this.active
    const existing = options.reuse ? this.showing(url) : null
    if (existing) {
      // A link to a place inside the pull request still has to land there.
      if (existing.url !== url && prRef(url)?.bare === false) {
        if (existing.view) void existing.view.webContents.loadURL(url).catch(() => undefined)
        else existing.url = existing.placedUrl = url
      }
      if (!options.background) this.activate(existing.id)
      return
    }
    const tab = this.create(url, { after: from, parent: from.pinned ? null : from.id })
    if (!options.background) this.activate(tab.id)
    else this.changed()
  }

  /** The tab already on this pull request, on the same site, or on this Cursor agent, when there is one. */
  private showing(url: string): Tab | null {
    const ref = prRef(url)
    if (ref)
      return (
        this.tabs.find((tab) => {
          const other = tab.pinned ? null : prRef(tab.url)
          return other?.key === ref.key && other.site === ref.site
        }) ?? null
      )
    const agent = /^https:\/\/cursor\.com\/agents\/([\w-]+)$/.exec(url)?.[1]
    return agent ? (this.tabs.find((tab) => !tab.pinned && tab.url.startsWith('https://cursor.com/') && tab.url.includes(agent)) ?? null) : null
  }

  async openFromClipboard() {
    const text = (await clipboard.readText()).trim()
    if (isWebUrl(text)) this.open(text)
    else shell.beep()
  }

  restore(saved: SavedTabs | null) {
    if (!saved) return
    // Only the tab that was showing loads now. The others load when they are chosen.
    const made = saved.urls.map((url) => (isWebUrl(url) ? this.create(url, { asleep: true }) : null))
    for (const [index, tab] of made.entries()) {
      if (!tab) continue
      const parent = saved.parents?.[index]
      if (typeof parent === 'number') tab.parent = made[parent]?.id ?? null
      const origin = saved.origins?.[index]
      if (typeof origin === 'string') tab.origin = origin
      const title = saved.titles?.[index]
      if (typeof title === 'string' && title) tab.title = title
      const favicon = saved.favicons?.[index]
      if (typeof favicon === 'string') tab.favicon = favicon
    }
    const target = this.tabs[saved.active]
    if (target) this.activate(target.id)
  }

  snapshot(): SavedTabs {
    const address = (tab: Tab) => (tab.view ? tab.view.webContents.getURL() : tab.url)
    const kept = this.tabs.filter((tab) => !tab.pinned && isWebUrl(address(tab)))
    const parents = kept.map((tab) => {
      const index = kept.findIndex((other) => other.id === tab.parent)
      return index < 0 ? null : index
    })
    return {
      urls: kept.map((tab) => shareUrl(address(tab))),
      active: this.tabs.indexOf(this.active),
      parents,
      origins: kept.map((tab) => tab.origin),
      titles: kept.map((tab) => tab.title),
      favicons: kept.map((tab) => tab.favicon),
    }
  }

  closeActive() {
    this.close(this.activeId)
  }

  reopenClosed() {
    const url = this.closed.pop()
    if (url) this.open(url)
  }

  step(by: number) {
    const tabs = this.ordered()
    const index = (tabs.indexOf(this.active) + by + tabs.length) % tabs.length
    this.activate(tabs[index]!.id)
  }

  // Cmd+1 is the dashboard; Cmd+9 is the last tab, as in a browser.
  selectIndex(index: number) {
    const tabs = this.ordered()
    const tab = index === 8 ? tabs.at(-1) : tabs[index]
    if (tab) this.activate(tab.id)
  }

  back() {
    const history = this.page.navigationHistory
    if (history.canGoBack()) history.goBack()
  }

  forward() {
    const history = this.page.navigationHistory
    if (history.canGoForward()) history.goForward()
  }

  reload() {
    this.page.reload()
  }

  reloadDashboard() {
    this.dash.reload()
  }

  openExternal() {
    void shell.openExternal(linkOf(this.active))
  }

  copyLink() {
    if (!this.active.pinned) clipboard.writeText(linkOf(this.active))
  }

  // A right click on a tab in the strip or the sidebar. The tab need not be the one showing.
  private tabMenu(id: number) {
    const tab = this.tabs.find((item) => item.id === id)
    if (!tab || tab.pinned) return
    Menu.buildFromTemplate([
      { label: 'Copy Link', click: () => clipboard.writeText(linkOf(tab)) },
      { label: 'Open in Browser', click: () => void shell.openExternal(linkOf(tab)) },
      { type: 'separator' },
      { label: 'Close Tab', click: () => this.close(id) },
    ]).popup({ window: this.win })
  }

  toggleDevTools() {
    this.page.toggleDevTools()
  }

  setUpdateReady(ready: boolean) {
    this.updateReady = ready
    this.publish()
  }

  private create(
    url: string,
    options: { pinned?: boolean; after?: Tab; adopt?: WebContents; parent?: number | null; starting?: StartingAgent | null; asleep?: boolean },
  ): Tab {
    const from = options.parent == null ? null : this.tabs.find((tab) => tab.id === options.parent)
    const origin = prRef(url)?.key ?? (from ? (prRef(from.url)?.key ?? from.origin) : null)
    const tab: Tab = {
      id: this.nextId++,
      view: null,
      usedAt: Date.now(),
      pinned: options.pinned ?? false,
      title: options.pinned ? 'Pull requests' : url,
      favicon: null,
      loading: false,
      url,
      placedUrl: url,
      settled: false,
      parent: options.parent ?? null,
      origin,
      starting: options.starting ?? null,
      landedAt: null,
      connect: null,
    }
    const at = options.after ? this.tabs.indexOf(options.after) + 1 : this.tabs.length
    this.tabs.splice(at, 0, tab)
    if (!options.asleep) this.awake(tab, options.adopt)
    return tab
  }

  /**
   * The tab's page. A tab that has none is given one first: the contents Electron made
   * for it when a page opened it, or its own, loading the address the tab was last on.
   */
  private awake(tab: Tab, adopt?: WebContents): WebContentsView {
    if (tab.view) return tab.view
    const view = new WebContentsView(
      adopt
        ? { webContents: adopt }
        : { webPreferences: { session: this.session, ...(tab.pinned ? { preload: path.join(__dirname, 'dashboard-preload.cjs') } : {}) } },
    )
    view.setBackgroundColor(this.theme.bg)
    view.setVisible(false)
    tab.view = view
    tab.usedAt = Date.now()
    this.win.contentView.addChildView(view)
    this.wire(tab, view)
    if (!adopt) {
      tab.loading = true
      void view.webContents.loadURL(tab.url).catch(() => undefined)
    }
    return view
  }

  /** Drops a tab's page and the process behind it. The tab keeps its place, name and address, and loads again when chosen. */
  private sleep(tab: Tab) {
    const view = tab.view
    if (!view) return
    tab.view = null
    tab.loading = false
    this.win.contentView.removeChildView(view)
    view.webContents.close()
  }

  // Puts away tabs nobody has looked at for a while. A page that is still loading, starting
  // an agent, playing sound or being inspected is in use though it is out of sight.
  private rest() {
    const now = Date.now()
    let rested = false
    for (const tab of this.tabs) {
      const contents = tab.view?.webContents
      if (!contents || tab.pinned || tab.id === this.activeId || now - tab.usedAt < REST_AFTER_MS) continue
      if (tab.loading || tab.starting || !isWebUrl(tab.url) || contents.isCurrentlyAudible() || contents.isDevToolsOpened()) continue
      this.sleep(tab)
      rested = true
    }
    if (rested) this.publish()
  }

  private wire(tab: Tab, view: WebContentsView) {
    const contents = view.webContents
    contents.setWindowOpenHandler(({ url, disposition }) => {
      // The dashboard pairing with T3 Code. There is nothing to look at, so no tab is opened for it.
      if (tab.pinned && isT3PairLink(url)) {
        void this.pairUnseen(url)
        return { action: 'deny' }
      }
      // The dashboard signing in to T3 Code, which the user approves on T3 Code's own page.
      if (tab.pinned && isT3ConnectLink(url)) {
        this.connectT3(url, tab)
        return { action: 'deny' }
      }
      // A script-opened popup (a sign-in window, say) needs to stay a real
      // window so it can talk to the page that opened it.
      if (disposition === 'new-window') return { action: 'allow' }
      // A page can open an empty tab during a click and send it to an address
      // later, as the dashboard does while a Cursor agent starts. The page
      // needs that tab's window back, so the tab takes the contents Electron
      // made for it instead of loading its own.
      // The dashboard names the agent it is starting in that tab's address.
      const starting = tab.pinned ? startingAgent(url) : null
      if (url === 'about:blank' || starting) {
        return {
          action: 'allow',
          createWindow: (options) => {
            const adopt = (options as { webContents: WebContents }).webContents
            const opened = this.create(url, { after: tab, adopt, parent: tab.pinned ? null : tab.id, starting })
            // A tab for an agent opens behind the dashboard, and the task is shown flying to where it is listed.
            if (disposition === 'background-tab' || starting) this.changed()
            else this.activate(opened.id)
            if (starting) this.sendOff(opened, starting)
            return adopt
          },
        }
      }
      this.open(url, { background: disposition === 'background-tab', after: tab, reuse: tab.pinned })
      return { action: 'deny' }
    })
    if (tab.pinned) {
      // The dashboard does a few things differently in this app, such as pairing with T3 Code out of sight.
      // A page that has just loaded has yet to say what room its rail and status bar take.
      contents.on('did-navigate', () => {
        this.frame = null
        this.layout()
      })
      contents.on('dom-ready', () => void contents.executeJavaScript('window.prDashDesktop = true').catch(() => undefined))
      contents.on('will-navigate', (event) => {
        if (new URL(event.url).origin === new URL(this.dashboardUrl).origin) return
        event.preventDefault()
        this.open(event.url, { after: tab, reuse: true })
      })
    } else {
      // A page handing off to T3 Code or Cursor. A tab cannot load such a link, so the system opens it.
      contents.on('will-navigate', (event) => {
        // A button on a note. Only T3 Code's hand-off page carries the pairing one, and only a sign-in's tab the other.
        const action = t3PromptAction(event.url)
        if (action) {
          event.preventDefault()
          if (isConnectAction(action)) void this.connectAction(tab, action)
          else if (isT3Handoff(contents.getURL())) void this.pairingAction(tab, action)
          return
        }
        // A sign-in turned down in T3 Code. The answer is in the address, so there is nothing to load:
        // the dashboard's server may be restarting on an update just then, and the tab would be left on nothing.
        if (tab.connect && connectAnswer(event.url, this.dashboardUrl) === 'denied') {
          event.preventDefault()
          this.connectDone(tab)
          return
        }
        if (!isAppLink(event.url)) return
        event.preventDefault()
        void shell.openExternal(event.url)
      })
      contents.on('did-finish-load', () => {
        this.offerPairing(tab)
        void this.explainConnect(tab)
      })
      contents.on('did-navigate', (_event, url, status) => this.connectMoved(tab, url, status))
      contents.on('did-fail-load', (_event, code, _text, url, isMainFrame) => {
        if (isMainFrame && code !== LOAD_ABORTED) this.connectUnanswered(tab, url)
      })
      contents.on('page-title-updated', (_event, title) => {
        tab.title = title
        this.publish()
      })
      contents.on('page-favicon-updated', (_event, favicons) => {
        tab.favicon = favicons[0] ?? null
        this.publish()
      })
    }
    contents.on('did-start-loading', () => {
      tab.loading = true
      this.publish()
    })
    contents.on('did-stop-loading', () => {
      tab.loading = false
      tab.settled = true
      this.publish()
    })
    const navigated = () => {
      const url = contents.getURL()
      if (url) tab.url = url
      const shown = tab.pinned ? null : prRef(tab.url)
      if (shown) tab.origin = shown.key
      if (tab.starting && tab.landedAt === null && isWebUrl(url)) tab.landedAt = Date.now()
      // The row of the tab being looked at keeps its place, so nothing moves
      // under the pointer. It is filed again when another tab takes over.
      if (tab.id !== this.activeId || !tab.settled) tab.placedUrl = tab.url
      this.noteSeen()
      this.changed()
    }
    contents.on('did-navigate', navigated)
    contents.on('did-navigate-in-page', navigated)
    contents.on('context-menu', (_event, params) => this.contextMenu(tab, contents, params))
    // A page put away is destroyed too, and its tab stays.
    contents.once('destroyed', () => {
      if (tab.view !== view) return
      // T3 Code's page closes itself when the sign-in is turned down, and so may the user.
      const connecting = tab.connect !== null
      tab.connect = null
      this.forget(tab.id)
      if (connecting) this.connectEnded()
    })
  }

  private contextMenu(tab: Tab, contents: WebContents, params: Electron.ContextMenuParams) {
    const items: MenuItemConstructorOptions[] = []
    if (isWebUrl(params.linkURL)) {
      items.push(
        { label: 'Open Link in New Tab', click: () => this.open(params.linkURL, { background: true, after: tab }) },
        { label: 'Open Link in Browser', click: () => void shell.openExternal(params.linkURL) },
        { label: 'Copy Link', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' },
      )
    }
    if (params.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' })
    else if (params.selectionText.trim()) items.push({ role: 'copy' }, { type: 'separator' })
    items.push(
      { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Reload', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Open Page in Browser', click: () => void shell.openExternal(shareUrl(contents.getURL())) },
      { label: 'Copy Page Link', click: () => clipboard.writeText(shareUrl(contents.getURL())) },
      { type: 'separator' },
      { label: 'Inspect Element', click: () => contents.inspectElement(params.x, params.y) },
    )
    Menu.buildFromTemplate(items).popup({ window: this.win })
  }

  private activate(id: number) {
    if (!this.tabs.some((tab) => tab.id === id)) return
    const previous = this.active
    if (previous.id !== id) {
      previous.placedUrl = previous.url
      previous.usedAt = Date.now()
      this.held = []
    }
    this.visited.splice(0, this.visited.length, ...this.visited.filter((item) => item !== id), id)
    this.activeId = id
    this.noteSeen()
    this.awake(this.active)
    this.layout()
    this.page.focus()
    this.changed()
  }

  private close(id: number) {
    const index = this.tabs.findIndex((tab) => tab.id === id)
    const tab = this.tabs[index]
    if (!tab || tab.pinned) return
    const contents = tab.view?.webContents
    const url = contents ? contents.getURL() : tab.url
    if (isWebUrl(url)) this.closed.push(shareUrl(url))
    this.forget(id)
    contents?.close()
  }

  /**
   * Takes a tab off the list. A page can also close a tab it opened, as the dashboard
   * does when an agent fails to start, and the view then has no contents left to ask.
   */
  private forget(id: number) {
    const index = this.tabs.findIndex((tab) => tab.id === id)
    const tab = this.tabs[index]
    if (!tab || tab.pinned) return
    // The window is going, and its pages with it. The tabs are kept as they were saved.
    if (this.win.isDestroyed() || this.dashboard.view?.webContents?.isDestroyed() !== false) return
    this.tabs.splice(index, 1)
    for (const other of this.tabs) if (other.parent === id) other.parent = null
    this.visited.splice(0, this.visited.length, ...this.visited.filter((item) => item !== id))
    if (tab.view) this.win.contentView.removeChildView(tab.view)
    // Closing a tab goes back to the one looked at before it.
    if (this.activeId === id) this.activate(this.visited.at(-1) ?? (this.tabs[index] ?? this.tabs[index - 1])!.id)
    else this.changed()
  }

  private layout() {
    const { width, height } = this.win.getContentBounds()
    // The strip and sidebar are sized in their own page's units, which zooming scales.
    const zoom = this.chrome.webContents.getZoomFactor()
    const left = this.sidebar.open ? Math.round(Math.min(this.sidebar.width * zoom, Math.max(0, width - PAGE_MIN))) : 0
    const top = Math.round(Math.min(STRIP_HEIGHT * zoom, height))
    this.chrome.setBounds({ x: 0, y: 0, width, height })
    const view = this.awake(this.active)
    const dash = this.awake(this.dashboard)
    const page = { x: left, y: top, width: Math.max(0, width - left), height: Math.max(0, height - top) }
    // A tab lies over the dashboard's middle, so the dashboard's rail and status bar stay where they are round it.
    const scale = dash.webContents.getZoomFactor()
    const rail = Math.min(page.width, Math.round((this.frame?.rail ?? 0) * scale))
    const bar = Math.min(page.height, Math.round((this.frame?.bar ?? 0) * scale))
    dash.setBounds(page)
    if (view !== dash) view.setBounds({ x: page.x + rail, y: page.y, width: page.width - rail, height: page.height - bar })
    for (const tab of this.tabs) tab.view?.setVisible(tab.view === view || (tab.view === dash && this.frame !== null))
    // Adding a view that is already there moves it to the front.
    for (const next of this.overlay ? [this.chrome] : view === dash ? [dash] : [dash, view]) this.win.contentView.addChildView(next)
    this.tellCovered(view !== dash)
  }

  private tellCovered(covered: boolean) {
    if (this.covered === covered || this.dash.isDestroyed()) return
    this.covered = covered
    void this.dash.executeJavaScript(raiseInPage('pr-dash:covered', covered)).catch(() => undefined)
  }

  private changed() {
    this.publish()
    this.onChange()
  }

  private publish() {
    if (this.chrome.webContents.isDestroyed()) return
    if (!this.chrome.webContents.isLoading()) this.dockIcon.show(iconState(this.data, this.queue))
    const contents = this.page
    const model = this.model()
    this.chrome.webContents.send('state', {
      tabs: model.strip,
      nodes: model.nodes,
      agents: model.agents,
      earlier: model.earlier,
      running: model.running,
      unread: model.unread,
      crumb: model.crumb,
      sidebar: this.sidebar.open,
      width: this.sidebar.width,
      dashboard: dashboardPage(this.dashboard.url),
      queue: this.queue,
      settingsAttention: this.settingsAttention,
      releases: this.releases,
      machines: this.machines,
      grouping: GROUPINGS.find((item) => item.value === this.sidebar.grouping)!.label,
      earlierOpen: this.sidebar.earlierOpen,
      activeId: this.activeId,
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
      external: !this.active.pinned,
      updateReady: this.updateReady,
      fullscreen: this.win.isFullScreen(),
      theme: this.theme.id,
      animations: this.animations,
      scene: this.scene,
    })
  }
}

function isLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function clampWidth(width: unknown): number {
  return typeof width === 'number' && Number.isFinite(width) ? Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width))) : SIDEBAR_WIDTH
}

function dashboardPage(url: string): DashboardPage {
  const view = URL.canParse(url) ? new URL(url).searchParams.get('view') : null
  return DESKTOP_PAGES.find((page) => page !== 'list' && page === view) ?? 'list'
}

function readAgentState(file: string): AgentState {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<AgentState>
    if (typeof raw.since === 'string' && raw.seen && typeof raw.seen === 'object' && Array.isArray(raw.dismissed)) {
      return { since: raw.since, seen: raw.seen, dismissed: raw.dismissed.filter((key) => typeof key === 'string') }
    }
  } catch {
    // First launch, or a file that cannot be read.
  }
  // Agents that finished before the app first tracked them are not unread.
  const fresh: AgentState = { since: new Date().toISOString(), seen: {}, dismissed: [] }
  try {
    writeFileSync(file, JSON.stringify(fresh))
  } catch {
    // Kept in memory for this run.
  }
  return fresh
}

function flatSections(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
}
