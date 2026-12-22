import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { personalBests, type Activity } from '../shared/activity.ts'
import { collectHolds, mergeHolds, reconcileHolds, withoutHolds, type CheckHold } from '../shared/ci.ts'
import { DESKTOP_PAGES, onDesktopEvent } from '../shared/desktop-events.ts'
import type { FeedbackCounts } from '../shared/feedback.ts'
import { ICON_FRAMES, iconState, iconSvg } from '../shared/icon.ts'
import { pullMethodFor, queueSummary, rowMarks } from '../shared/queue.ts'
import type { QueueSnapshot, StackMethod } from '../shared/queue.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import { themeOf } from '../shared/themes.ts'
import { DEFAULT_FILTERS, type AgentSession, isListName, type Filters, type ListName, type PullRequest, type SortKey } from '../shared/types.ts'
import { type AgentChecks, providerFor, startingSession, withStartingSessions } from '../shared/agents.ts'
import { pullKeyRepo } from '../shared/repos.ts'
import { attentionOf, buildOutline, needsAttention, outlineEmpty, prMatches } from '../shared/view.ts'
import { ActivityPage, type ActivityView } from './activity.tsx'
import { api } from './api.ts'
import { ManageInitiatives } from './editors.tsx'
import { FilterBar, activeFilterLabels } from './filter-bar.tsx'
import { CommandBox } from './command-box.tsx'
import { MachinesButton, MachinesPage, wantsMachinesButton } from './machines.tsx'
import { MenuProvider } from './menus.tsx'
import { loadPreferences, locationSearch, savePreferences, withLocation, type DashboardPage } from './prefs.ts'
import { askDesktopPermission, markInFront, setNotifications, type NotificationKind } from './notifications.ts'
import { PrLinksProvider } from './pr-links.tsx'
import { MarkdownCommentsContext } from './markdown.tsx'
import { ReviewPageProvider } from './review-page.tsx'
import { MergeQueuePage } from './queue.tsx'
import { AgentProvider, type StartAgent } from './agent-launch.tsx'
import { AgentsTabs, HistoryPage } from './history.tsx'
import { agentItems, agentStatuses } from './agents.tsx'
import { AgentsGroups, AgentsPage } from './agents-page.tsx'
import { useAgentThreads } from './use-agent-threads.ts'
import { SETTINGS_TABS, SettingsPage, settingsAttention } from './settings.tsx'
import type { SettingEntry } from './settings-search.ts'
import { fold, setSoundsEnabled } from './sounds.ts'
import { type SlotPage, StatusBar } from './status-bar.tsx'
import { pressBox, QUEUE_BUTTON, sendOff } from './send-off.ts'
import { applyAnimations } from './animations.ts'
import { applyTheme } from './theme.ts'
import { RepoMarksProvider } from './repo-mark.tsx'
import { Shortcuts } from './shortcuts.tsx'
import { Roll, reducedMotion, useLingering } from './motion.tsx'
import { PrTable, SkeletonTable } from './table.tsx'
import {
  Toasts,
  clearActionError,
  toastBest,
  toastError,
  toastHeld,
  toastLanded,
  toastLinearHint,
  toastRerun,
  toastShipped,
  toastSyncWarning,
} from './toasts.tsx'
import { AgentsButton, QueueButton } from './top-tools.tsx'
import { useMergeQueue } from './use-merge-queue.ts'
import { useTrains } from './use-trains.ts'
import { ReleasesButton, ReleasesPage, TrainSourceSetting } from './trains.tsx'
import { useSnapshot } from './use-snapshot.ts'
import { Icon } from './icons.tsx'
import { activeChristmas, chosenThisYear, offerChristmas, switchChristmas } from '../shared/christmas.ts'
import {
  AgentCandles,
  askLightsIntro,
  ChristmasProvider,
  ChristmasSettings,
  Countdown,
  SnowploughButton,
  FairyLights,
  FestiveButton,
  MergeTrees,
  useChristmasEffects,
} from './christmas.tsx'

/** How long a row stays after its pull request merged, while the merge plays out on it. */
const LANDING_MS = 1500
/** A merge older than this when it is first seen is not news: the dashboard was closed when it landed. */
const LANDED_NEWS_MS = 10 * 60 * 1000
/** The header draws a tick for each merge today, up to this many. */
const TICKS_SHOWN = 12

export function App() {
  const [prefs, setPrefs] = useState(() => withLocation(loadPreferences(), window.location.search))
  const snapshot = useSnapshot(prefs.page)
  const { data, booting, refreshing, status, progress, sync, setSync, refresh, mutate } = snapshot
  const [now, setNow] = useState(() => Date.now())
  /** Agents asked for that their provider has not made yet. */
  const [starting, setStarting] = useState<{ key: string; session: AgentSession }[]>([])
  const [holds, setHolds] = useState<Map<string, CheckHold[]>>(() => new Map())
  const [queue, setQueue] = useMergeQueue(() => void refresh({ force: true, focus: 'mine' }))
  const [trains, setTrains] = useTrains(prefs.page === 'releases', toastShipped)

  useEffect(() => setSoundsEnabled(prefs.sounds), [prefs.sounds])
  // In a layout effect, so it is set before any effect below raises a notice.
  useLayoutEffect(() => setNotifications(prefs.notifications), [prefs.notifications])
  useEffect(() => markInFront(), [])
  const setNotification = (kind: NotificationKind, on: boolean) =>
    setPrefs((current) => ({ ...current, notifications: { ...current.notifications, [kind]: on } }))
  // In a layout effect, so the first thing drawn already goes by the choice.
  useLayoutEffect(() => applyAnimations(prefs.animations), [prefs.animations])
  useEffect(() => applyTheme(prefs.theme), [prefs.theme])
  const today = new Date(now)
  const christmas = activeChristmas(prefs.christmas, prefs.seasonal, today)
  useChristmasEffects(christmas)

  useEffect(() => {
    savePreferences(prefs)
    const search = locationSearch(prefs)
    if (search === window.location.search) return
    try {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`)
    } catch {
      // Browsers cap how often the address may change. The next change catches up.
    }
  }, [prefs])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    setHolds((current) => {
      if (current.size === 0) return current
      const byKey = new Map([...(data?.pullRequests ?? []), ...(data?.reviewPullRequests ?? [])].map((pr) => [pr.key, pr]))
      let changed = false
      const next = new Map<string, CheckHold[]>()
      for (const [key, list] of current) {
        const pr = byKey.get(key)
        const kept = pr ? reconcileHolds(list, pr.checks) : []
        if (kept.length !== list.length) changed = true
        if (kept.length > 0) next.set(key, kept)
      }
      if (!changed && next.size === current.size) return current
      return next
    })
  }, [data])

  const linearHint = Boolean(
    data && !data.linearConfigured && [...data.pullRequests, ...(data.reviewPullRequests ?? [])].some((pr) => pr.linearIssues.length > 0),
  )

  useEffect(() => {
    toastSyncWarning(data?.warning ?? null, {
      onRetry: () => void refresh({ force: true }),
      onSettings: () => setPrefs((current) => ({ ...current, page: 'settings' })),
    })
  }, [data?.warning, prefs.notifications.problems])

  useEffect(() => {
    toastLinearHint(linearHint, () => {
      setNotification('linear', false)
      setNotification('linearDesktop', false)
    })
  }, [linearHint, prefs.notifications.linear])

  const heldEntries = (queue?.entries ?? []).filter((entry) => entry.status === 'failed')
  // The notice is redrawn only when what it says would change, not on every queue poll.
  const heldKey = heldEntries.map((entry) => `${entry.id}:${entry.error ?? ''}:${entry.updatedAt}`).join('|')
  useEffect(() => {
    toastHeld(heldEntries, {
      onRetry: (entryId) => void changeQueue(() => api.retryMerge(entryId)),
      onView: () => setPrefs((current) => ({ ...current, page: 'queue' })),
    })
  }, [heldKey, prefs.notifications.held])

  // The tab's icon takes the list's most urgent colour, and its bars ripple while the queue works.
  const icon = useMemo(() => iconState(data, queue ? queueSummary(queue.entries) : null), [data, queue])
  const iconKey = JSON.stringify(icon)
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!link) return
    let frame = 0
    const draw = () => {
      link.href = `data:image/svg+xml,${encodeURIComponent(iconSvg(icon, frame))}`
      frame = (frame + 1) % ICON_FRAMES
    }
    draw()
    if (!icon.merging || reducedMotion()) return
    const timer = window.setInterval(draw, 450)
    return () => window.clearInterval(timer)
  }, [iconKey])

  const page = prefs.page

  // Read on each page turn, so a machine added or shown in Settings is in the popover once you leave.
  const [machines, setMachines] = useState<MachineListing[] | null>(null)
  useEffect(() => {
    let stale = false
    api
      .machines()
      .then((answer) => {
        if (!stale && Array.isArray(answer.machines)) setMachines(answer.machines)
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [page])

  // Each page keeps its own scroll position, so a look at the queue or
  // settings comes back to the same place in the list.
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrolls = useRef<Partial<Record<DashboardPage, number>>>({})
  const lastList = useRef<ListName>('mine')
  if (isListName(page)) lastList.current = page
  // The list on screen. Every other page works from your own.
  const list: ListName = page === 'review' ? 'review' : 'mine'
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrolls.current[page] ?? 0
  }, [page])
  // The desktop app's sidebar links to the agents, the release trains, the queue and settings, and back to the list.
  useEffect(() => {
    return onDesktopEvent(window, 'pr-dash:page', (detail) => {
      const target = DESKTOP_PAGES.find((item) => item === detail)
      if (target) setPrefs((current) => ({ ...current, page: target === 'list' ? lastList.current : target }))
    })
  }, [])
  // The desktop app pairs with T3 Code from a tab, and says so here, where the setting is kept.
  useEffect(() => {
    return onDesktopEvent(window, 'pr-dash:t3', (heard) => {
      const detail = heard as { origin?: unknown; prompt?: unknown; failed?: unknown; show?: unknown } | null
      const origin = detail?.origin
      if (typeof origin === 'string') setPrefs((current) => ({ ...current, t3Origin: origin }))
      if (detail?.failed === true) {
        setPrefs((current) => ({ ...current, t3Origin: null }))
        toastError('T3 Code did not take the pairing link. Try again, or enter a pairing code under Agents in Settings.', {
          heading: 'Could not pair with T3 Code',
        })
      }
      if (detail?.prompt === false) setPrefs((current) => ({ ...current, t3PairPrompt: false }))
      if (detail?.show === true) setPrefs((current) => ({ ...current, page: 'settings', settingsTab: 'agents' }))
    })
  }, [])
  const viewPrefs = prefs.views[list]
  const watched = useMemo(() => new Set(data?.repos ?? []), [data?.repos])
  const mine = useMemo(
    () =>
      withStartingSessions(
        (data?.pullRequests ?? []).filter((pr) => watched.has(pr.repo)),
        starting,
      ),
    [data?.pullRequests, watched, starting],
  )
  const review = useMemo(
    () =>
      withStartingSessions(
        (data?.reviewPullRequests ?? []).filter((pr) => watched.has(pr.repo)),
        starting,
      ),
    [data?.reviewPullRequests, watched, starting],
  )
  const agents = useMemo(() => agentItems([...mine, ...review]), [mine, review])
  const threads = useAgentThreads(page === 'agents')
  // A pull request that merged stays listed for a moment, so its row can show the merge before it goes.
  const merged = useMemo(() => new Map((data?.departed ?? []).filter((pr) => pr.outcome === 'merged').map((pr) => [pr.key, pr])), [data?.departed])
  const justMerged = (pr: { key: string }) => {
    const at = merged.get(pr.key)?.at
    return at != null && Date.now() - Date.parse(at) < LANDED_NEWS_MS
  }
  // With reduced motion there is nothing to play, so the row goes at once.
  const landingMs = reducedMotion() ? 0 : LANDING_MS
  const mineShown = useLingering(mine, justMerged, landingMs)
  const reviewShown = useLingering(review, justMerged, landingMs)
  const { list: prs, leaving } = page === 'review' ? reviewShown : mineShown
  const mergedToday = useMemo(() => {
    const midnight = new Date(now).setHours(0, 0, 0, 0)
    return [...merged.values()].filter((pr) => pr.list === 'mine' && Date.parse(pr.at) >= midnight)
  }, [merged, now])
  // Pull requests you reviewed today, whether they are still open or have since merged or closed.
  const reviewedToday = useMemo(() => {
    const midnight = new Date(now).setHours(0, 0, 0, 0)
    const gone = (data?.departed ?? []).filter((pr) => pr.list === 'review')
    const numbers = new Map<string, number>()
    for (const pr of [...review, ...gone]) {
      if (pr.viewerReviewedAt && Date.parse(pr.viewerReviewedAt) >= midnight) numbers.set(pr.key, pr.number)
    }
    return [...numbers.values()]
  }, [review, data?.departed, now])
  // The record is read again whenever the day's counts move, and a day or week that has just passed your best is celebrated.
  // The first read is where this starts from, so a record set while the dashboard was shut is not announced.
  const [activity, setActivity] = useState<Activity | null>(null)
  const agentsToday = useMemo(() => {
    const midnight = new Date(now).setHours(0, 0, 0, 0)
    return (activity?.agents ?? []).filter((run) => Date.parse(run.at) >= midnight).length
  }, [activity, now])
  const openActivity = (activityView: ActivityView) => setPrefs((current) => ({ ...current, page: 'activity', activityView }))
  // Kept here so Settings shows the last answer at once on a return visit, and asks again behind it.
  const [agentChecks, setAgentChecks] = useState<AgentChecks | null>(null)
  const dashboardLoaded = data != null
  // Asked once the dashboard has loaded, so the Settings button can say a provider wants a look before Settings is opened.
  // Settings asks again each time its Agents group is shown.
  useEffect(() => {
    if (!dashboardLoaded) return
    let stale = false
    api
      .agentChecks()
      .then((next) => {
        if (!stale) setAgentChecks((current) => current ?? next)
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [dashboardLoaded])
  const wants = settingsAttention({
    repos: data?.repos ?? [],
    agentRouting: data?.agents,
    agentChecks,
    t3Origin: prefs.t3Origin,
    t3PairPrompt: prefs.t3PairPrompt,
    status: sync,
  })
  // The first group with something to put right, which is where the Settings button goes, and what it is.
  const wantedTab = SETTINGS_TABS.find((tab) => wants[tab]) ?? null
  const settingsWants = wantedTab ? (wants[wantedTab] ?? null) : null
  // The desktop app's sidebar reads this off the page to mark its own Settings link.
  useEffect(() => {
    document.documentElement.dataset.settingsAttention = settingsWants ?? ''
  }, [settingsWants])
  // And this, to link to the release trains only once they are set up, as the toolbar does.
  const releasesSetUp = Boolean(trains?.source)
  useEffect(() => {
    document.documentElement.dataset.releases = releasesSetUp ? 'on' : ''
  }, [releasesSetUp])
  const environmentNames = useMemo(
    () => Object.fromEntries((agentChecks?.t3.environments ?? []).map((environment) => [environment.id, environment.label])),
    [agentChecks],
  )
  const activitySeen = useRef<Activity | null>(null)
  const loaded = data != null
  const onActivity = page === 'activity'
  useEffect(() => {
    if (!loaded) return
    let stale = false
    api
      .activity()
      .then((next) => {
        if (stale) return
        const before = activitySeen.current
        activitySeen.current = next
        setActivity(next)
        if (before) toastBest(personalBests(before, next, Date.now()))
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [loaded, onActivity, mergedToday.length, reviewedToday.length, agents.length])
  // Say so when one of yours lands. The first snapshot is where this starts from, so old merges are not announced.
  const announced = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!data) return
    const before = announced.current
    announced.current = new Set(merged.keys())
    if (!before) return
    const landed = [...merged.values()].filter((pr) => pr.list === 'mine' && !before.has(pr.key) && Date.now() - Date.parse(pr.at) < LANDED_NEWS_MS)
    toastLanded(landed, mergedToday.length)
  }, [merged])
  const initiatives = data?.initiatives ?? []
  const initiativeCounts = useMemo(() => {
    const keys = new Map<string, Set<string>>()
    for (const pr of [...mine, ...review]) {
      for (const id of pr.initiativeIds) keys.set(id, (keys.get(id) ?? new Set()).add(pr.key))
    }
    return new Map([...keys].map(([id, set]) => [id, set.size]))
  }, [mine, review])
  const prByKey = useMemo(() => new Map(prs.map((pr) => [pr.key, pr])), [prs])
  const reviewable = useMemo(() => [...mine, ...review], [mine, review])
  const viewer = data?.viewer ?? null
  const flat = useMemo(() => new Set(viewPrefs.flat), [viewPrefs.flat])
  const outline = useMemo(
    () => buildOutline(prs, initiatives, viewPrefs.filters, prefs.sort, attentionOf(list), flat, viewer),
    [prs, initiatives, viewPrefs.filters, flat, prefs.sort, page, viewer],
  )
  const repos = useMemo(() => {
    const names = [...new Set(prs.map((pr) => pr.repo))]
    if (viewPrefs.filters.repo && !names.includes(viewPrefs.filters.repo)) names.push(viewPrefs.filters.repo)
    return names.sort()
  }, [prs, viewPrefs.filters.repo])
  const showRepo = useMemo(() => new Set(prs.map((pr) => pr.repo)).size > 1, [prs])
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const openShortcuts = useCallback(() => setShortcutsOpen(true), [])
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), [])
  const [soughtSetting, setSoughtSetting] = useState<SettingEntry | null>(null)
  const visible = !outlineEmpty(outline)
  const reviewBadge = review.filter((pr) => pr.reviewPending || needsAttention(pr, 'reviewer')).length
  const listPage = isListName(page)
  const filtersOn = JSON.stringify(viewPrefs.filters) !== JSON.stringify(DEFAULT_FILTERS)
  const matched = useMemo(() => {
    const names = new Map(initiatives.map((initiative) => [initiative.id, initiative.name]))
    return prs.filter((pr) => prMatches(pr, viewPrefs.filters, names, attentionOf(list), viewer)).length
  }, [prs, initiatives, viewPrefs.filters, page, viewer])
  const syncedAt = page === 'review' ? (data?.reviewSyncedAt ?? data?.syncedAt ?? null) : (data?.mineSyncedAt ?? data?.syncedAt ?? null)

  const applyFeedback = useCallback((key: string, counts: FeedbackCounts) => {
    snapshot.patch((current) => {
      const patch = (pr: PullRequest) => (pr.key === key ? { ...pr, ...counts, feedbackAt: pr.updatedAt } : pr)
      return {
        ...current,
        pullRequests: current.pullRequests.map(patch),
        reviewPullRequests: current.reviewPullRequests.map(patch),
      }
    })
  }, [])

  function patchFilters(patch: Partial<Filters>) {
    setPrefs((current) => {
      const target = isListName(current.page) ? current.page : 'mine'
      return {
        ...current,
        views: {
          ...current.views,
          [target]: {
            ...current.views[target],
            filters: { ...current.views[target].filters, ...patch },
          },
        },
      }
    })
  }

  async function changeQueue(work: () => Promise<QueueSnapshot>, refreshAfter = false) {
    clearActionError()
    try {
      setQueue(await work())
      if (refreshAfter) void refresh({ force: true, focus: 'mine' })
    } catch (caught) {
      toastError(caught instanceof Error ? caught.message : 'Could not update the merge queue', { heading: 'Could not update the merge queue' })
    }
  }

  /** Queues a merge. What was pressed folds into a parcel, which flies to the queue button once the queue has taken it. */
  function queueMerge(key: string, scope: 'pr' | 'downstack' | 'unapproved', method?: StackMethod): Promise<void> {
    const queued = api.enqueue(key, scope, method).then(setQueue)
    void sendOff(
      QUEUE_BUTTON,
      pressBox(),
      'Merge',
      queued.then(
        () => true,
        () => false,
      ),
    )
    return queued
  }

  function chooseSort(key: SortKey) {
    setPrefs((current) => {
      if (current.sort.key === key) {
        return { ...current, sort: { key, dir: current.sort.dir === 'asc' ? 'desc' : 'asc' } }
      }
      const dir = key === 'title' || key === 'repo' ? 'asc' : 'desc'
      return { ...current, sort: { key, dir } }
    })
  }

  const startAgent: StartAgent = async (key, request, provider) => {
    // The provider can take a while to make the session, so one stands in for it at once:
    // the row, the Agents page and the count all have it from the press.
    const session = startingSession(request, provider ?? providerFor(data?.agents, pullKeyRepo(key)))
    setStarting((current) => [...current, { key, session }])
    try {
      const result = await api.startAgent(key, request, provider)
      snapshot.replace(result.snapshot)
      return { url: result.url, environmentId: result.environmentId ?? null }
    } finally {
      // Taken away in the same turn as the list with the real one is put in, so the count never dips.
      setStarting((current) => current.filter((item) => item.session !== session))
    }
  }

  const statuses = agentStatuses(agents, threads.threads)

  function openPage(next: SlotPage) {
    // Asked on a press, as browsers want, so a pull request going live can say so while you are elsewhere.
    if (next === 'releases' && prefs.notifications.liveDesktop) void askDesktopPermission()
    // Agents is opened from a count of what is going, so it opens at that.
    setPrefs((current) => ({ ...current, page: next, ...(next === 'agents' ? { agentsView: 'now' as const, agentsSession: null } : {}) }))
  }

  async function refreshPr(key: string) {
    snapshot.replace(await api.refreshPull(key))
  }

  return (
    <PrLinksProvider host={prefs.prLinks}>
      <MarkdownCommentsContext.Provider value={prefs.markdownComments}>
        <MenuProvider>
          <RepoMarksProvider marks={data?.repoMarks}>
            <Toasts scheme={themeOf(prefs.theme).scheme} />
            <Shortcuts open={shortcutsOpen} onOpen={openShortcuts} onClose={closeShortcuts} />
            <ChristmasProvider value={christmas}>
              <ReviewPageProvider
                prs={reviewable}
                viewer={viewer}
                onFeedback={applyFeedback}
                onRefreshPr={refreshPr}
                agentRouting={data?.agents}
                t3Origin={prefs.t3Origin}
                onStartAgent={startAgent}
              >
                <CommandBox
                  prefs={prefs}
                  mine={mine}
                  review={review}
                  agents={agents}
                  threads={threads}
                  repos={data?.repos ?? []}
                  machines={machines}
                  releases={releasesSetUp}
                  wantedTab={wantedTab}
                  onGo={(patch) => setPrefs((current) => ({ ...current, ...patch }))}
                  onSetting={setSoughtSetting}
                  onShortcuts={openShortcuts}
                />
                {christmas && christmas.snow !== 'off' ? <SnowploughButton /> : null}
                <div className="app">
                  <header className="top">
                    {christmas && christmas.lights !== 'off' ? <FairyLights pattern={christmas.lights} colours={christmas.colours} /> : null}
                    <nav className="nav" aria-label="Lists">
                      <button
                        type="button"
                        className="tab"
                        aria-pressed={page === 'mine'}
                        onClick={() => setPrefs((current) => ({ ...current, page: 'mine' }))}
                      >
                        My PRs
                      </button>
                      <button
                        type="button"
                        className="tab"
                        aria-pressed={page === 'review'}
                        onClick={() => setPrefs((current) => ({ ...current, page: 'review' }))}
                      >
                        Review
                        {reviewBadge > 0 ? <Roll className="nav-count" value={reviewBadge} /> : null}
                      </button>
                      <button
                        type="button"
                        className="tab"
                        aria-pressed={page === 'activity'}
                        onClick={() => setPrefs((current) => ({ ...current, page: 'activity' }))}
                      >
                        Activity
                      </button>
                    </nav>
                    {christmas?.countdown ? <Countdown now={today} /> : null}
                    <div className="top-tools">
                      {offerChristmas(prefs.christmas, prefs.seasonal, today) ? (
                        <FestiveButton
                          onClick={() => {
                            askLightsIntro()
                            setPrefs((current) => ({ ...current, christmas: switchChristmas(current.christmas, true, new Date()) }))
                          }}
                        />
                      ) : null}
                      {listPage && mergedToday.length + reviewedToday.length + agentsToday > 0 ? (
                        <div className="tally">
                          {mergedToday.length + reviewedToday.length > 0 ? (
                            <button type="button" aria-label="Pull request activity" onClick={() => openActivity('pulls')}>
                              {mergedToday.length > 0 ? (
                                <span className="tally-part" title={`Your pull requests merged today: ${mergedToday.map((pr) => `#${pr.number}`).join(', ')}`}>
                                  {christmas?.trees ? (
                                    <MergeTrees count={mergedToday.length} />
                                  ) : (
                                    <span className="ticks" aria-hidden="true">
                                      {mergedToday.slice(0, TICKS_SHOWN).map((pr) => (
                                        <i key={pr.key} />
                                      ))}
                                    </span>
                                  )}
                                  <span>
                                    <Roll value={mergedToday.length} /> merged
                                  </span>
                                </span>
                              ) : null}
                              {reviewedToday.length > 0 ? (
                                <span
                                  className="tally-part reviewed"
                                  title={`Pull requests you reviewed today: ${reviewedToday.map((number) => `#${number}`).join(', ')}`}
                                >
                                  <span className="ticks" aria-hidden="true">
                                    {reviewedToday.slice(0, TICKS_SHOWN).map((number) => (
                                      <i key={number} />
                                    ))}
                                  </span>
                                  <span>
                                    <Roll value={reviewedToday.length} /> reviewed
                                  </span>
                                </span>
                              ) : null}
                            </button>
                          ) : null}
                          {agentsToday > 0 ? (
                            <button type="button" aria-label="Agent activity" onClick={() => openActivity('agents')}>
                              <span className="tally-part agents" title={`Agents you started today: ${agentsToday}`}>
                                {christmas?.candles ? (
                                  <AgentCandles count={agentsToday} />
                                ) : (
                                  <span className="ticks" aria-hidden="true">
                                    {Array.from({ length: Math.min(agentsToday, TICKS_SHOWN) }, (_, index) => (
                                      <i key={index} />
                                    ))}
                                  </span>
                                )}
                                <span>
                                  <Roll value={agentsToday} /> {agentsToday === 1 ? 'agent' : 'agents'}
                                </span>
                              </span>
                            </button>
                          ) : null}
                          <span>today</span>
                        </div>
                      ) : null}
                      <AgentsButton statuses={statuses} pressed={page === 'agents'} onClick={() => openPage('agents')} />
                      {trains?.source || page === 'releases' ? (
                        <ReleasesButton trains={trains} pressed={page === 'releases'} onClick={() => openPage('releases')} />
                      ) : null}
                      <QueueButton queue={queue} pressed={page === 'queue'} onClick={() => openPage('queue')} />
                      {machines && wantsMachinesButton(machines) ? (
                        <MachinesButton machines={machines} onMachines={setMachines} onAllMachines={() => openPage('machines')} />
                      ) : null}
                      <button
                        type="button"
                        className="tool-btn"
                        aria-pressed={shortcutsOpen}
                        aria-label="Keyboard shortcuts"
                        aria-keyshortcuts="?"
                        title="Keyboard shortcuts (?)"
                        onClick={() => setShortcutsOpen((current) => !current)}
                      >
                        <Icon name="keyboard" />
                      </button>
                      <button
                        type="button"
                        className="tool-btn"
                        aria-pressed={page === 'settings'}
                        aria-label="Settings"
                        title={settingsWants ? `Settings · ${settingsWants}` : 'Settings'}
                        onClick={() => setPrefs((current) => ({ ...current, page: 'settings', settingsTab: wantedTab ?? current.settingsTab }))}
                      >
                        <Icon name="settings" />
                        {settingsWants ? <span className="pip waiting" /> : null}
                      </button>
                    </div>
                  </header>
                  {listPage ? (
                    <FilterBar
                      page={page}
                      filters={viewPrefs.filters}
                      filtersOn={filtersOn}
                      prs={prs}
                      repos={repos}
                      initiatives={initiatives}
                      viewer={viewer}
                      matched={matched}
                      onPatch={patchFilters}
                      onClear={() => patchFilters(DEFAULT_FILTERS)}
                      onManageInitiatives={() => setPrefs((current) => ({ ...current, page: 'settings' }))}
                    />
                  ) : null}
                  <div
                    className="scroll"
                    ref={scrollRef}
                    onScroll={(event) => {
                      scrolls.current[page] = event.currentTarget.scrollTop
                    }}
                  >
                    {page === 'settings' ? (
                      <SettingsPage
                        tab={prefs.settingsTab}
                        seek={soughtSetting}
                        onSeek={() => setSoughtSetting(null)}
                        onTab={(settingsTab) => setPrefs((current) => ({ ...current, settingsTab }))}
                        status={sync}
                        repos={data?.repos ?? []}
                        mineSyncedAt={data?.mineSyncedAt ?? null}
                        reviewSyncedAt={data?.reviewSyncedAt ?? null}
                        live={(data?.live?.length ?? 0) > 0}
                        onEnqueue={function enqueue(kind) {
                          void api
                            .enqueueSync(kind, snapshot.focus())
                            .then(setSync)
                            .catch((caught) => {
                              toastError(caught instanceof Error ? caught.message : 'Could not queue that sync', {
                                heading: 'Could not queue that sync',
                                onRetry: () => enqueue(kind),
                              })
                            })
                        }}
                        onCancelSync={(id) => {
                          void api
                            .cancelSync(id)
                            .then(setSync)
                            .catch((caught) => {
                              toastError(caught instanceof Error ? caught.message : 'Could not cancel that sync', { heading: 'Could not cancel that sync' })
                            })
                        }}
                        initiatives={
                          <ManageInitiatives
                            initiatives={initiatives}
                            counts={initiativeCounts}
                            onCreate={(name) => mutate(() => api.createInitiative(name))}
                            onRename={(id, name) => mutate(() => api.renameInitiative(id, name))}
                            onDelete={(id) => mutate(() => api.deleteInitiative(id))}
                          />
                        }
                        prLinks={prefs.prLinks}
                        onPrLinks={(prLinks) => setPrefs((current) => ({ ...current, prLinks }))}
                        theme={prefs.theme}
                        onTheme={(theme) => setPrefs((current) => ({ ...current, theme }))}
                        sounds={prefs.sounds}
                        onSounds={(sounds) => setPrefs((current) => ({ ...current, sounds }))}
                        notifications={prefs.notifications}
                        onNotification={setNotification}
                        animations={prefs.animations}
                        onAnimations={(animations) => setPrefs((current) => ({ ...current, animations }))}
                        seasonal={prefs.seasonal}
                        onSeasonal={(seasonal) => setPrefs((current) => ({ ...current, seasonal }))}
                        christmas={
                          prefs.seasonal && chosenThisYear(prefs.christmas, today) ? (
                            <ChristmasSettings
                              christmas={prefs.christmas}
                              desktop={(window as { prDashDesktop?: unknown }).prDashDesktop === true}
                              onChange={(next) => {
                                if (next.on && !prefs.christmas?.on && next.lights !== 'off') askLightsIntro()
                                setPrefs((current) => ({ ...current, christmas: { ...next, year: new Date().getFullYear() } }))
                              }}
                            />
                          ) : null
                        }
                        mergeUnapproved={prefs.mergeUnapproved}
                        onMergeUnapproved={(mergeUnapproved) => setPrefs((current) => ({ ...current, mergeUnapproved }))}
                        stackMethod={prefs.stackMethod}
                        onStackMethod={(stackMethod) => setPrefs((current) => ({ ...current, stackMethod }))}
                        markdownComments={prefs.markdownComments}
                        onMarkdownComments={(markdownComments) => setPrefs((current) => ({ ...current, markdownComments }))}
                        onAddRepo={async (repo) => {
                          snapshot.show(await api.addRepo(repo))
                          void refresh({ force: true, full: true, focus: snapshot.focus() })
                        }}
                        onRemoveRepo={async (repo) => {
                          snapshot.show(await api.removeRepo(repo))
                        }}
                        onRepoMark={async (repo, mark) => {
                          snapshot.show(await api.setRepoMark(repo, mark))
                        }}
                        approvalChecks={data?.approvalChecks}
                        onApprovalChecks={async (repo, checks) => {
                          snapshot.show(await api.setApprovalChecks(repo, checks))
                        }}
                        botsSeen={data?.botsSeen}
                        botSettings={data?.botSettings}
                        onBotReviewer={async (repo, bot, enabled) => {
                          snapshot.show(await api.setBotReviewer(repo, bot, enabled))
                        }}
                        onAgents={snapshot.show}
                        agentRouting={data?.agents}
                        agentChecks={agentChecks}
                        onAgentChecks={setAgentChecks}
                        t3Origin={prefs.t3Origin}
                        onT3Origin={(t3Origin) => setPrefs((current) => ({ ...current, t3Origin }))}
                        t3PairPrompt={prefs.t3PairPrompt}
                        releases={<TrainSourceSetting trains={trains} onTrains={setTrains} />}
                      />
                    ) : null}
                    {page === 'activity' ? (
                      <ActivityPage
                        activity={activity}
                        now={now}
                        view={prefs.activityView}
                        onView={(activityView) => setPrefs((current) => ({ ...current, activityView }))}
                        environments={environmentNames}
                      />
                    ) : null}
                    {page === 'agents' ? (
                      <AgentProvider start={startAgent} routing={data?.agents} t3Origin={prefs.t3Origin}>
                        <AgentsTabs view={prefs.agentsView} onView={(agentsView) => setPrefs((current) => ({ ...current, agentsView, agentsSession: null }))}>
                          <AgentsGroups group={prefs.agentsGroup} onGroup={(agentsGroup) => setPrefs((current) => ({ ...current, agentsGroup }))} />
                        </AgentsTabs>
                        {prefs.agentsView === 'history' ? (
                          <HistoryPage />
                        ) : (
                          <AgentsPage
                            items={agents}
                            pulls={[...mine, ...review]}
                            running={threads}
                            group={prefs.agentsGroup}
                            now={now}
                            open={prefs.agentsSession}
                            onOpen={(agentsSession) => setPrefs((current) => ({ ...current, agentsSession }))}
                            onConnect={() => setPrefs((current) => ({ ...current, page: 'settings', settingsTab: 'agents' }))}
                          />
                        )}
                      </AgentProvider>
                    ) : null}
                    {page === 'machines' ? (
                      <MachinesPage
                        machines={machines}
                        onMachines={setMachines}
                        onSettings={() => setPrefs((current) => ({ ...current, page: 'settings', settingsTab: 'machines' }))}
                      />
                    ) : null}
                    {page === 'releases' ? (
                      <ReleasesPage
                        trains={trains}
                        viewer={viewer}
                        now={now}
                        onSettings={() => setPrefs((current) => ({ ...current, page: 'settings', settingsTab: 'releases' }))}
                        onTrains={setTrains}
                      />
                    ) : null}
                    {page === 'queue' ? (
                      <MergeQueuePage
                        queue={queue}
                        onCancel={(id) => changeQueue(() => api.cancelMerge(id), true)}
                        onRetry={(id) => changeQueue(() => api.retryMerge(id))}
                        onMove={(id, direction) => changeQueue(() => api.moveMerge(id, direction))}
                      />
                    ) : null}
                    {listPage && booting && prs.length === 0 ? <SkeletonTable mode={list} note="Loading saved pull requests…" /> : null}
                    {listPage && !booting && prs.length === 0 && refreshing ? (
                      <>
                        <SkeletonTable mode={list} note={status} />
                        <p className="skeleton-note" aria-hidden="true">
                          {status}
                        </p>
                      </>
                    ) : null}
                    {listPage && !booting && data && data.repos.length === 0 && !refreshing ? (
                      <div className="empty">
                        <h2>No repositories selected</h2>
                        <p>Choose which repositories to sync. Until you do, this dashboard does not ask GitHub for pull requests.</p>
                        <button type="button" className="primary" onClick={() => setPrefs((current) => ({ ...current, page: 'settings' }))}>
                          Choose repositories
                        </button>
                      </div>
                    ) : null}
                    {page === 'mine' && !booting && data && data.repos.length > 0 && prs.length === 0 && !refreshing ? (
                      <div className="empty">
                        <h2>No open pull requests</h2>
                        <p>This view is pull requests you authored. Refresh again after the next one is open.</p>
                      </div>
                    ) : null}
                    {page === 'review' && !booting && data && data.repos.length > 0 && prs.length === 0 && !refreshing ? (
                      <div className="empty">
                        <h2>No pull requests to review</h2>
                        <p>This view is every open pull request someone else wrote in your repositories. Refresh again after the next one is open.</p>
                      </div>
                    ) : null}
                    {listPage && prs.length > 0 && !visible ? (
                      <div className="empty">
                        <h2>Nothing matches</h2>
                        {filtersOn ? (
                          <>
                            <p>No pull request here matches {activeFilterLabels(viewPrefs.filters, list, initiatives).join(', ')}.</p>
                            <button type="button" className="primary" onClick={() => patchFilters(DEFAULT_FILTERS)}>
                              Clear filters
                            </button>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                    {listPage && prs.length > 0 && visible ? (
                      <PrTable
                        mode={list}
                        outline={outline}
                        sort={prefs.sort}
                        initiatives={initiatives}
                        prByKey={prByKey}
                        showRepo={showRepo}
                        expanded={new Set(prefs.expanded)}
                        collapsed={new Set(prefs.collapsed)}
                        queueByKey={rowMarks(queue?.entries ?? [])}
                        onSort={chooseSort}
                        onToggle={(id) => {
                          fold(!prefs.expanded.includes(id))
                          setPrefs((current) => ({
                            ...current,
                            expanded: current.expanded.includes(id) ? current.expanded.filter((item) => item !== id) : [...current.expanded, id],
                          }))
                        }}
                        onToggleSection={(id) => {
                          fold(prefs.collapsed.includes(id))
                          setPrefs((current) => ({
                            ...current,
                            collapsed: current.collapsed.includes(id) ? current.collapsed.filter((item) => item !== id) : [...current.collapsed, id],
                          }))
                        }}
                        onAssign={(initiativeId, keys, action) => mutate(() => api.assign(initiativeId, keys, action))}
                        onCreateAssigned={async (name, keys) => {
                          const before = new Set(initiatives.map((initiative) => initiative.id))
                          await mutate(async () => {
                            const snap = await api.createInitiative(name)
                            const created = snap.initiatives.find((initiative) => !before.has(initiative.id))
                            if (!created) return snap
                            return api.assign(created.id, keys, 'add')
                          })
                        }}
                        flat={flat}
                        onToggleFlat={(id) =>
                          setPrefs((current) => {
                            const target = isListName(current.page) ? current.page : 'mine'
                            const view = current.views[target]
                            const flat = view.flat.includes(id) ? view.flat.filter((item) => item !== id) : [...view.flat, id]
                            return { ...current, views: { ...current.views, [target]: { ...view, flat } } }
                          })
                        }
                        linearConfigured={Boolean(data?.linearConfigured)}
                        viewer={viewer}
                        onFeedback={applyFeedback}
                        leaving={leaving}
                        onUpdateIssue={(identifier, patch) => mutate(() => api.updateLinearIssue(identifier, patch))}
                        onLinkIssue={(key, identifier) => mutate(() => api.linkLinearIssue(key, identifier))}
                        onMerge={(key, method) => queueMerge(key, 'pr', method ?? pullMethodFor(prefs.stackMethod))}
                        onMergeUnapproved={prefs.mergeUnapproved ? (key) => queueMerge(key, 'unapproved', pullMethodFor(prefs.stackMethod)) : undefined}
                        onRetry={async (entryId) => {
                          setQueue(await api.retryMerge(entryId))
                        }}
                        onStackMerge={(key, method) => queueMerge(key, 'downstack', method)}
                        stackMethod={prefs.stackMethod}
                        onMarkReady={async (key) => {
                          snapshot.replace(await api.markReady(key))
                        }}
                        holds={holds}
                        onRerun={async function rerun(keys, mode): Promise<string> {
                          const keySet = new Set(keys)
                          const targeted = prs.filter((pr) => keySet.has(pr.key))
                          const optimistic = collectHolds(targeted, mode, null)
                          setHolds((current) => mergeHolds(current, optimistic))
                          try {
                            const result = await api.rerun(keys, mode)
                            const restarted = new Set(result.runs.map((run) => `${run.repo}#${run.runId}`))
                            const confirmed = collectHolds(targeted, mode, restarted)
                            setHolds((current) => mergeHolds(withoutHolds(current, optimistic), confirmed))
                            const text = result.errors.length
                              ? `Reran ${result.reran}. ${result.errors[0]}`
                              : `Reran ${result.reran} workflow${result.reran === 1 ? '' : 's'}.`
                            toastRerun(result, () => void rerun(keys, 'failed').catch(() => undefined))
                            void refresh({ force: true })
                            return text
                          } catch (caught) {
                            setHolds((current) => withoutHolds(current, optimistic))
                            throw caught
                          }
                        }}
                        onRebase={async (key) => {
                          try {
                            snapshot.replace(await api.rebase(key))
                          } finally {
                            void refresh({ force: true })
                          }
                        }}
                        onRefreshPr={refreshPr}
                        agentRouting={data?.agents}
                        t3Origin={prefs.t3Origin}
                        onStartAgent={startAgent}
                      />
                    ) : null}
                  </div>
                  <StatusBar
                    agents={statuses}
                    trains={trains}
                    queue={queue?.entries ?? []}
                    machines={machines}
                    page={page}
                    onPage={openPage}
                    refreshing={refreshing}
                    status={status}
                    progress={progress}
                    syncedAt={syncedAt}
                    live={data?.live?.includes(snapshot.focus()) === true}
                    now={now}
                    onRefresh={() => void refresh({ force: true })}
                  />
                </div>
              </ReviewPageProvider>
            </ChristmasProvider>
          </RepoMarksProvider>
        </MenuProvider>
      </MarkdownCommentsContext.Provider>
    </PrLinksProvider>
  )
}
