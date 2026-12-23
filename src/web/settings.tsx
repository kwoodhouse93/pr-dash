import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { type AgentChecks, strandedRepos } from '../shared/agents.ts'
import { STACK_METHOD_NOTES, STACK_METHODS, stackMethodLabel, type StackMethod } from '../shared/queue.ts'
import { parseRepoName, removalWarning, type RepoCatalog, type RepoChoice } from '../shared/repos.ts'
import { type GraphqlSpend, heaviestSpends, spendByPurpose, spendSplit } from '../shared/budget.ts'
import { nextSeason } from '../shared/christmas.ts'
import { DEFAULT_THEME, THEMES, type ThemeId } from '../shared/themes.ts'
import { type AgentSetup, AgentSetupScope, AgentSettingsPanel, agentsNeedAttention } from './agent-settings.tsx'
import { api, type SyncKind, type SyncStatus } from './api.ts'
import { formatAgo, formatExact, formatTime } from './format.ts'
import { Icon } from './icons.tsx'
import { InfoTip } from './info-tip.tsx'
import { MachineSettingsPanel } from './machine-settings.tsx'
import { BotCatalog } from './bot-settings.tsx'
import { CloseButton } from './menus.tsx'
import type { Animations } from './animations.ts'
import { Fold } from './motion.tsx'
import { NotificationSettingsPanel } from './notification-settings.tsx'
import type { NotificationKind, Notifications } from './notifications.ts'
import type { PrLinkHost } from './pr-links.tsx'
import { RepoSettingsList } from './repo-settings.tsx'
import { revealSetting, type SettingEntry, searchSettings } from './settings-search.ts'
import { Switch } from './switch.tsx'
import { dismiss } from './sounds.ts'
import type { AgentRouting, BotSettings, RepoBots, RepoMark, Snapshot } from '../shared/types.ts'
import type { MachineListing } from '../shared/machine-list.ts'

/** How many search matches the add box lists before asking for a narrower search. */
const MATCH_LIMIT = 8
/** List refreshes pause below this many points, so the meter turns red there. */
const BUDGET_FLOOR = 200

/** The pages Settings is split into. One is on screen at a time. */
export type SettingsTab = 'repositories' | 'pulls' | 'agents' | 'machines' | 'initiatives' | 'releases' | 'appearance' | 'notifications' | 'sync'

/** The rail, in order: how you work first, then how the dashboard itself behaves. */
const SETTINGS_GROUPS: readonly { name: string; tabs: readonly SettingsTab[] }[] = [
  { name: 'Workspace', tabs: ['repositories', 'pulls', 'agents', 'machines', 'initiatives', 'releases'] },
  { name: 'PR Dash', tabs: ['appearance', 'notifications'] },
  { name: 'Status', tabs: ['sync'] },
]
export const SETTINGS_TABS: readonly SettingsTab[] = SETTINGS_GROUPS.flatMap((group) => group.tabs)

export const TAB_NAMES: Record<SettingsTab, string> = {
  repositories: 'Repositories',
  pulls: 'Pull requests',
  agents: 'Agents',
  machines: 'Machines',
  initiatives: 'Initiatives',
  releases: 'Releases',
  appearance: 'Appearance',
  notifications: 'Notifications',
  sync: 'Sync',
}

/**
 * Which groups have something that wants putting right, and what: an agent provider in use that is not
 * ready or wants pairing, and list refreshes paused for lack of GitHub budget. Work going on as usual is not one.
 */
export function settingsAttention(about: {
  repos: string[]
  agentRouting: AgentRouting | undefined
  agentChecks: AgentChecks | null
  t3Origin: string | null
  t3PairPrompt: boolean
  status: SyncStatus | null
}): Partial<Record<SettingsTab, string>> {
  const wants: Partial<Record<SettingsTab, string>> = {}
  if (agentsNeedAttention(about.repos, about.agentRouting, about.agentChecks, about.t3Origin, about.t3PairPrompt))
    wants.agents = 'An agent provider needs a look'
  // Only a change here puts it right: another provider for the repository, or the one it names switched back on.
  if (strandedRepos(about.agentRouting).some((repo) => about.repos.includes(repo)))
    wants.repositories = 'A repository is set to an agent provider that is switched off'
  if (about.status?.graphql.paused) wants.sync = 'List refreshes are paused'
  return wants
}

export function SettingsPage({
  tab = 'repositories',
  onTab = () => {},
  status,
  repos,
  mineSyncedAt,
  reviewSyncedAt,
  live = false,
  onEnqueue,
  onCancelSync,
  onAddRepo,
  onRemoveRepo,
  onRepoMark,
  onAgents,
  agentRouting,
  agentChecks = null,
  onAgentChecks = () => {},
  t3Origin = null,
  onT3Origin = () => {},
  t3PairPrompt = true,
  initiatives,
  releases,
  prLinks = 'dash',
  onPrLinks = () => {},
  theme = DEFAULT_THEME,
  onTheme = () => {},
  railNames = false,
  onRailNames = () => {},
  sounds = true,
  onSounds = () => {},
  notifications,
  onNotification = () => {},
  animations = 'system',
  onAnimations = () => {},
  seasonal = true,
  onSeasonal = () => {},
  christmas = null,
  seek = null,
  onSeek,
  onShortcuts,
  mergeUnapproved = false,
  stackMethod = 'one-at-a-time',
  onStackMethod,
  markdownComments = false,
  onMarkdownComments = () => {},
  approvalChecks = {},
  onApprovalChecks,
  botsSeen = [],
  botSettings = {},
  onBotReviewer,
  onMergeUnapproved = () => {},
}: {
  /** The group on screen, kept by the caller so Settings comes back to it. */
  tab?: SettingsTab
  onTab?: (tab: SettingsTab) => void
  status: SyncStatus | null
  repos: string[]
  mineSyncedAt: string | null
  reviewSyncedAt: string | null
  live?: boolean
  onEnqueue: (kind: 'full' | 'rules') => void
  onCancelSync: (id: string) => void
  onAddRepo: (repo: string) => Promise<void>
  onRemoveRepo: (repo: string) => Promise<void>
  /** Saves the icon and colour shown for a repository. Left out, the icon is shown and cannot be changed. */
  onRepoMark?: (repo: string, mark: RepoMark) => Promise<void>
  /** Takes the snapshot after an agent setting changes. Left out, the Agents section is not shown. */
  onAgents?: (snapshot: Snapshot) => void
  /** Which provider and folder each repository uses, from the snapshot. */
  agentRouting?: AgentRouting
  /** The last answer about the providers' health and T3 Code's folders, kept by the caller between visits. */
  agentChecks?: AgentChecks | null
  onAgentChecks?: (checks: AgentChecks) => void
  /** The T3 Code this browser is paired with, or null. */
  t3Origin?: string | null
  onT3Origin?: (origin: string | null) => void
  /** False once the user chose not to be asked to pair with T3 Code. */
  t3PairPrompt?: boolean
  /** The initiatives editor. Left out, the section is not shown. */
  initiatives?: ReactNode
  /** Where the release train config is kept. Left out, the section is not shown. */
  releases?: ReactNode
  prLinks?: PrLinkHost
  onPrLinks?: (host: PrLinkHost) => void
  /** The colour theme in use. */
  theme?: ThemeId
  onTheme?: (theme: ThemeId) => void
  /** Whether the rail names each page beside its icon. */
  railNames?: boolean
  onRailNames?: (on: boolean) => void
  /** Whether buttons click when pressed. */
  sounds?: boolean
  onSounds?: (on: boolean) => void
  /** Which notices are shown. Left out, the group is not shown. */
  notifications?: Notifications
  onNotification?: (kind: NotificationKind, on: boolean) => void
  animations?: Animations
  onAnimations?: (choice: Animations) => void
  /** A setting the command box led to, to mark as a search result is. `onSeek` says it was taken. */
  seek?: SettingEntry | null
  onSeek?: () => void
  onShortcuts?: () => void
  /** Whether decorations are offered for the time of year. */
  seasonal?: boolean
  onSeasonal?: (on: boolean) => void
  /** The Christmas choices, shown once the decorations have been put up this year. */
  christmas?: ReactNode
  /** Whether a pull request's menu offers to merge it without its required approval. */
  mergeUnapproved?: boolean
  /** How Merge lands a stack, unless that merge picks another way. */
  stackMethod?: StackMethod
  onStackMethod?: (method: StackMethod) => void
  onMergeUnapproved?: (on: boolean) => void
  /** Whether HTML comments in descriptions and comments are shown. */
  markdownComments?: boolean
  onMarkdownComments?: (on: boolean) => void
  /** The required checks each repository treats as an approval, from the snapshot. */
  approvalChecks?: Record<string, string[]>
  /** Saves a repository's approval checks. Left out, the section is not shown. */
  onApprovalChecks?: (repo: string, checks: string[]) => Promise<void>
  /** The bots that posted in each repository, from the snapshot. */
  botsSeen?: RepoBots[]
  /** Review bots turned on or off by hand, from the snapshot. */
  botSettings?: BotSettings
  /** Turns a review bot on or off in a repository, or back to its default with null. Left out, the section is not shown. */
  onBotReviewer?: (repo: string, bot: string, enabled: boolean | null) => Promise<void>
}) {
  const [catalog, setCatalog] = useState<RepoCatalog | null>(null)
  const [draft, setDraft] = useState('')
  const [open, setOpen] = useState(false)
  const [showStored, setShowStored] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyName, setBusyName] = useState<string | null>(null)
  const [pending, setPending] = useState<RepoChoice | null>(null)
  const [removing, setRemoving] = useState(false)
  // Read with the page, not on opening Machines, so search finds each machine by name.
  const [machines, setMachines] = useState<MachineListing[] | null>(null)
  const windows = status?.graphql.windows ?? []
  const selectionKey = repos.join('|')
  // A page with nothing to show is left out, and a tab left on it falls back to the first.
  const offered: Partial<Record<SettingsTab, boolean>> = {
    agents: onAgents != null,
    initiatives: initiatives != null,
    releases: releases != null,
    notifications: notifications != null,
  }
  const groups = SETTINGS_GROUPS.map((group) => ({ ...group, tabs: group.tabs.filter((id) => offered[id] !== false) }))
  const shown = groups.some((group) => group.tabs.includes(tab)) ? tab : 'repositories'
  const shownGroup = groups.find((group) => group.tabs.includes(shown))
  const season = nextSeason(new Date())
  const wants = settingsAttention({ repos, agentRouting, agentChecks, t3Origin, t3PairPrompt, status })
  const [seeking, setSeeking] = useState('')
  const [picked, setPicked] = useState(0)
  // The setting a search result led to, brought into view once its page is on show.
  const [sought, setSought] = useState<SettingEntry | null>(null)
  const main = useRef<HTMLDivElement>(null)
  const found = searchSettings(seeking, {
    offered: (id) => offered[id] !== false,
    pageName: (id) => TAB_NAMES[id],
    repos,
    machines: machines?.filter((machine) => !machine.host).map((machine) => machine.name),
    christmas: christmas != null,
  })
  const searching = seeking.trim() !== ''
  const pathOf = (id: SettingsTab) => `${groups.find((group) => group.tabs.includes(id))?.name} / ${TAB_NAMES[id]}`

  function go(entry: SettingEntry) {
    setSeeking('')
    setPicked(0)
    setSought(entry)
    onTab(entry.tab)
  }

  useEffect(() => {
    if (!sought || sought.tab !== shown) return
    const revealed = !sought.find || (main.current && revealSetting(main.current, sought.find))
    // A machine is listed a moment after the page is, so its name is looked for again then.
    if (revealed || machines) setSought(null)
  }, [sought, shown, machines])

  useEffect(() => {
    if (!seek) return
    go(seek)
    onSeek?.()
  }, [seek])

  useEffect(() => {
    let cancel = false
    void api
      .repos()
      .then((next) => {
        if (!cancel) setCatalog(next)
      })
      .catch((caught) => {
        if (!cancel) setError(caught instanceof Error ? caught.message : 'Could not list repositories')
      })
    return () => {
      cancel = true
    }
  }, [selectionKey])

  useEffect(() => {
    let cancel = false
    void api
      .machines()
      .then((answer) => {
        if (!cancel && Array.isArray(answer.machines)) setMachines(answer.machines)
      })
      .catch(() => undefined)
    return () => {
      cancel = true
    }
  }, [])

  useEffect(() => {
    if (!pending) return
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || removing) return
      dismiss()
      setPending(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pending, removing])

  const known = useMemo(() => new Map((catalog?.repos ?? []).map((row) => [row.name, row])), [catalog])
  const selected = useMemo(
    () => [...repos].sort((a, b) => a.localeCompare(b)).map((name) => known.get(name) ?? { name, selected: true, stored: false, busy: false }),
    [repos, known],
  )
  const stored = useMemo(() => {
    const chosen = new Set(repos)
    return (catalog?.repos ?? []).filter((row) => row.stored && !chosen.has(row.name)).sort((a, b) => a.name.localeCompare(b.name))
  }, [catalog, repos])
  const query = draft.trim().toLowerCase()
  const matches = useMemo(() => {
    const chosen = new Set(repos)
    return (catalog?.repos ?? []).filter((row) => !chosen.has(row.name) && row.name.toLowerCase().includes(query)).sort((a, b) => a.name.localeCompare(b.name))
  }, [catalog, repos, query])
  const warning = pending ? removalWarning(pending.name, pending.stored, pending.busy) : null
  const activity = status?.activity ?? null
  const upcoming = status?.queue ?? []
  const history = status?.history ?? []
  // What is running, cut at its first comma so it stays on one line. Hovering shows it whole.
  const said = status && status.message !== 'Idle' ? status.message.split(',')[0] : ''
  const running = activity ? `${syncKindLabel(activity.kind)}${said ? ` · ${said}` : ''}` : ''

  function submitDraft() {
    const name = draft.trim()
    if (!name) return
    if (name.includes('/')) void add(name)
    else if (matches.length === 1) void add(matches[0]!.name)
    else setError('Pick a repository from the list, or enter one as owner/name.')
  }

  async function add(name: string) {
    setError(null)
    let repo = name
    try {
      repo = parseRepoName(name)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Enter a repository as owner/name.')
      return
    }
    setBusyName(repo)
    try {
      await onAddRepo(repo)
      setDraft('')
      setCatalog(await api.repos())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not add that repository')
    } finally {
      setBusyName(null)
    }
  }

  async function confirmRemove() {
    if (!pending || !warning?.confirm) return
    setRemoving(true)
    setError(null)
    try {
      await onRemoveRepo(pending.name)
      setPending(null)
      setCatalog(await api.repos())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove that repository')
    } finally {
      setRemoving(false)
    }
  }

  const repoList = (agents: AgentSetup | null) => (
    <RepoSettingsList
      repos={selected}
      rules={status?.rules ?? []}
      approvalChecks={approvalChecks}
      onApprovalChecks={onApprovalChecks}
      botsSeen={botsSeen}
      botSettings={botSettings}
      onBotReviewer={onBotReviewer}
      agents={agents}
      onRepoMark={onRepoMark}
      busy={(repo) => removing || busyName === repo}
      onRemove={setPending}
    />
  )

  return (
    <div className="settings">
      <nav className="settings-rail" aria-label="Settings">
        <input
          type="search"
          className="search settings-search"
          aria-label="Search settings"
          placeholder="Search settings"
          value={seeking}
          onChange={(event) => {
            setSeeking(event.target.value)
            setPicked(0)
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (found.length > 0) setPicked((picked + (event.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
            } else if (event.key === 'Enter' && found[picked]) go(found[picked])
            else if (event.key === 'Escape' && searching) {
              event.stopPropagation()
              setSeeking('')
            }
          }}
        />
        {groups.map((group) => (
          <div key={group.name} className="rail-group" role="group" aria-label={group.name}>
            <span className="rail-group-name" aria-hidden="true">
              {group.name}
            </span>
            {group.tabs.map((id) => (
              <button key={id} type="button" aria-pressed={shown === id} onClick={() => onTab(id)}>
                <span className="rail-name">{TAB_NAMES[id]}</span>
                {wants[id] ? <i className="rail-dot" role="img" aria-label={wants[id]} title={wants[id]} /> : null}
              </button>
            ))}
          </div>
        ))}
        {onShortcuts ? (
          <div className="rail-group">
            <button type="button" aria-keyshortcuts="?" title="Keyboard shortcuts (?)" onClick={onShortcuts}>
              <span className="rail-name">Keyboard shortcuts</span>
            </button>
          </div>
        ) : null}
      </nav>
      {searching ? (
        <div className="settings-main">
          <p className="settings-crumbs">
            Settings <span aria-hidden="true">/</span> <b>Search</b>
          </p>
          <section className="panel" aria-label="Search results">
            {found.length === 0 ? (
              <p className="panel-row panel-note">No setting matches “{seeking.trim()}”.</p>
            ) : (
              <ul className="settings-results">
                {found.map((entry, at) => (
                  <li key={`${entry.tab} ${entry.title}`}>
                    <button type="button" className="panel-row" data-picked={at === picked ? '' : undefined} onClick={() => go(entry)}>
                      <span className="result-name">{entry.title}</span>
                      <span className="result-path">{pathOf(entry.tab)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
      <div className="settings-main" ref={main} hidden={searching}>
        <p className="settings-crumbs">
          Settings <span aria-hidden="true">/</span> {shownGroup?.name} <span aria-hidden="true">/</span> <b>{TAB_NAMES[shown]}</b>
        </p>
        {shown === 'repositories' ? (
          <section className="panel">
            <header className="panel-head">
              <h2>Repositories</h2>
              <span className="panel-note">{repos.length === 0 ? 'None selected yet' : `${repos.length} syncing`}</span>
            </header>
            <form
              className="panel-row repo-add"
              onSubmit={(event) => {
                event.preventDefault()
                submitDraft()
              }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setOpen(false)
              }}
            >
              <input
                className="search"
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value)
                  setOpen(true)
                  setError(null)
                }}
                onFocus={() => setOpen(true)}
                placeholder="Add a repository: search, or type owner/name"
                aria-label="Add a repository"
                disabled={busyName != null}
              />
              {open && catalog ? (
                // Keeps focus in the search box so a click lands before the list closes.
                <ul className="repo-matches" aria-label="Repositories to add" onMouseDown={(event) => event.preventDefault()}>
                  {matches.slice(0, MATCH_LIMIT).map((row) => (
                    <li key={row.name}>
                      <button type="button" onClick={() => void add(row.name)}>
                        <span className="repo-name">{row.name}</span>
                        {row.stored ? <span className="repo-meta">Saved data</span> : null}
                      </button>
                    </li>
                  ))}
                  {matches.length > MATCH_LIMIT ? <li className="repo-note">{matches.length - MATCH_LIMIT} more. Keep typing to narrow the list.</li> : null}
                  {matches.length === 0 ? (
                    <li className="repo-note">
                      {query.includes('/') ? 'Not in the list GitHub returned. Press Enter to add it anyway.' : 'No repositories match.'}
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </form>
            {error && !pending ? <p className="panel-row repo-error">{error}</p> : null}
            {catalog?.warning ? <p className="panel-row panel-note">{catalog.warning}</p> : null}
            {catalog?.truncated ? <p className="panel-row panel-note">GitHub returned the first 1000 repositories. Add any other as owner/name.</p> : null}
            {onAgents ? (
              <AgentSetupScope repos={repos} routing={agentRouting} checks={agentChecks} onChecks={onAgentChecks} onSnapshot={onAgents}>
                {repoList}
              </AgentSetupScope>
            ) : (
              repoList(null)
            )}
            {stored.length > 0 ? (
              <div className="panel-row panel-note">
                <span className="repo-name">
                  {stored.length === 1 ? '1 unselected repository still has saved data' : `${stored.length} unselected repositories still have saved data`}
                </span>
                <button type="button" className="text-btn" aria-expanded={showStored} onClick={() => setShowStored((current) => !current)}>
                  {showStored ? 'Hide' : 'Review'}
                </button>
              </div>
            ) : null}
            <Fold open={showStored && stored.length > 0}>
              <ul aria-label="Unselected repositories with saved data">
                {stored.map((row) => (
                  <li key={row.name} className="panel-row">
                    <span className="repo-name">{row.name}</span>
                    <button type="button" className="text-btn" disabled={busyName != null} onClick={() => void add(row.name)}>
                      Sync again
                    </button>
                    <button type="button" className="text-btn" onClick={() => setPending(row)}>
                      Delete data
                    </button>
                  </li>
                ))}
              </ul>
            </Fold>
          </section>
        ) : null}
        {shown === 'repositories' && onBotReviewer && botsSeen.length > 0 ? <BotCatalog botsSeen={botsSeen} /> : null}
        {shown === 'machines' ? <MachineSettingsPanel machines={machines} onMachines={setMachines} /> : null}
        {shown === 'initiatives' && initiatives ? <section className="panel initiatives">{initiatives}</section> : null}
        {shown === 'releases' ? releases : null}
        {shown === 'pulls' ? (
          <section className="panel">
            <header className="panel-head">
              <h2>Pull requests</h2>
            </header>
            <div className="panel-row setting">
              <h3>Open pull requests in</h3>
              <div className="segmented" role="group" aria-label="Default pull request links">
                <button type="button" aria-pressed={prLinks === 'dash'} onClick={() => onPrLinks('dash')}>
                  PR Dash
                </button>
                <button type="button" aria-pressed={prLinks === 'github'} onClick={() => onPrLinks('github')}>
                  GitHub
                </button>
                <button type="button" aria-pressed={prLinks === 'graphite'} onClick={() => onPrLinks('graphite')}>
                  Graphite
                </button>
              </div>
            </div>
            {onStackMethod ? (
              <div className="panel-row setting choices">
                <h3>Merge method</h3>
                <div className="choice-list" role="radiogroup" aria-label="Merge method">
                  {STACK_METHODS.map((method) => (
                    <button key={method} type="button" role="radio" aria-checked={stackMethod === method} onClick={() => onStackMethod(method)}>
                      <span className="choice-name">{stackMethodLabel(method)}</span>
                      <span className="choice-note">{STACK_METHOD_NOTES[method]}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="panel-row setting">
              <h3>
                Allow merge without approval
                <InfoTip about="merging without approval">
                  Adds a menu option to merge a pull request that has not been approved. Merge itself does not change.
                </InfoTip>
              </h3>
              <Switch label="Allow merge without approval" on={mergeUnapproved} onChange={onMergeUnapproved} />
            </div>
            <div className="panel-row setting">
              <h3>
                Show hidden comments
                <InfoTip about="hidden comments">
                  Shows <code>&lt;!-- comments --&gt;</code> in descriptions and replies, faded. GitHub hides them, such as the notes a pull request template
                  leaves.
                </InfoTip>
              </h3>
              <Switch label="Show hidden comments" on={markdownComments} onChange={onMarkdownComments} />
            </div>
          </section>
        ) : null}
        {shown === 'agents' && onAgents ? (
          <AgentSetupScope repos={repos} routing={agentRouting} checks={agentChecks} onChecks={onAgentChecks} onSnapshot={onAgents}>
            {(setup) => (
              <AgentSettingsPanel
                setup={setup}
                t3Origin={t3Origin}
                onT3Origin={onT3Origin}
                pairPrompt={t3PairPrompt}
                onRepositories={() => onTab('repositories')}
              />
            )}
          </AgentSetupScope>
        ) : null}
        {shown === 'appearance' ? (
          <>
            <section className="panel">
              <header className="panel-head">
                <h2>Theme</h2>
              </header>
              <div className="themes" role="group" aria-label="Theme">
                {THEMES.map((option) => (
                  <button key={option.id} type="button" className="theme-card" aria-pressed={option.id === theme} onClick={() => onTheme(option.id)}>
                    {/* Naming the theme here draws the sample in that theme's own colours. */}
                    <span className="theme-sample" data-theme={option.id} aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="panel-row setting">
                <div>
                  <h3>Seasonal themes</h3>
                  {seasonal && season ? (
                    <p className="panel-note season-note">
                      No seasonal theme is available right now. {season.name} starts on{' '}
                      {season.starts.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}.
                    </p>
                  ) : null}
                </div>
                <Switch label="Seasonal themes" on={seasonal} onChange={onSeasonal} />
              </div>
            </section>
            <section className="panel">
              <header className="panel-head">
                <h2>Layout</h2>
              </header>
              <div className="panel-row setting">
                <h3>
                  Show page names
                  <InfoTip about="page names">
                    Names each page beside its icon, down the left edge. Dragging or double-clicking the line beside the icons does the same. A narrow window
                    shows only the icons.
                  </InfoTip>
                </h3>
                <Switch label="Show page names" on={railNames} onChange={onRailNames} />
              </div>
            </section>
            <section className="panel">
              <header className="panel-head">
                <h2>Motion and sound</h2>
              </header>
              <div className="panel-row setting">
                <h3>Animations</h3>
                <div className="segmented" role="group" aria-label="Animations">
                  {(['system', 'on', 'off'] as const).map((choice) => (
                    <button key={choice} type="button" aria-pressed={animations === choice} onClick={() => onAnimations(choice)}>
                      {choice === 'system' ? 'System' : choice === 'on' ? 'On' : 'Off'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="panel-row setting">
                <h3>Button sounds</h3>
                <Switch label="Button sounds" on={sounds} onChange={onSounds} />
              </div>
            </section>
            {/* A season's own card, with its lights, only while that season's theme is up or was this year. */}
            {christmas ? <section className="panel xmas-panel">{christmas}</section> : null}
          </>
        ) : null}
        {shown === 'notifications' && notifications ? <NotificationSettingsPanel notifications={notifications} onChange={onNotification} /> : null}
        {shown === 'sync' ? (
          <section className="panel sync">
            <header className="panel-head">
              <h2>
                Sync
                <InfoTip about="how syncing works">
                  <p>The lists refresh by themselves, even when this tab is in the background.</p>
                  <ul>
                    <li>
                      A refresh rereads checks that are still running, and a few of the oldest. Finished checks are left until their pull request changes.
                    </li>
                    <li>Review replies load after the checks, and again only when the pull request changes.</li>
                    <li>If GitHub's allowance drops below {BUDGET_FLOOR} points, refreshes pause until it tops up.</li>
                    <li>
                      That allowance is shared by everything signed in to GitHub as you, such as agents, other apps and other machines. PR Dash counts what it
                      spends itself, so the rest is theirs.
                    </li>
                    <li>Refresh on a row reloads just that pull request.</li>
                  </ul>
                </InfoTip>
              </h2>
              <SyncButton
                className="primary"
                label="Full sync"
                title="Reload both lists and read rulesets again"
                queued={upcoming.find((job) => job.kind === 'full')}
                disabled={repos.length === 0}
                onQueue={() => onEnqueue('full')}
                onCancel={onCancelSync}
              />
              <SyncButton
                className="ghost"
                label="Sync rulesets"
                title="Read required checks again. They are otherwise read at most once a day."
                queued={upcoming.find((job) => job.kind === 'rules')}
                disabled={repos.length === 0}
                onQueue={() => onEnqueue('rules')}
                onCancel={onCancelSync}
              />
            </header>
            {/* Always one line and its bar, so the card is the same height whether or not something is running. */}
            <div className="sync-now">
              {activity ? (
                <>
                  <span className="sync-what" title={status && status.message !== 'Idle' ? status.message : undefined}>
                    {running}
                  </span>
                  <span className="repo-meta">{status && status.total > 0 ? `step ${status.completed} of ${status.total}` : ''}</span>
                  <button type="button" className="text-btn" aria-label={`Cancel ${syncKindLabel(activity.kind)}`} onClick={() => onCancelSync(activity.id)}>
                    Cancel
                  </button>
                </>
              ) : (
                <span className="sync-what panel-note">
                  {live ? 'Idle. Changes on GitHub show within seconds.' : 'Idle. The open list refreshes about every minute.'}
                </span>
              )}
              <div className="meter" data-tone="running">
                <i style={{ width: `${activity && status ? percent(status.completed, status.total) : 0}%` }} />
              </div>
            </div>
            <dl className="sync-facts">
              <dt>Last full read</dt>
              <dd>
                <div className="sync-fact">
                  <span>My PRs</span>
                  <Stamp iso={mineSyncedAt} />
                </div>
                <div className="sync-fact">
                  <span>Review</span>
                  <Stamp iso={reviewSyncedAt} />
                </div>
              </dd>
              <dt>GitHub budget</dt>
              <dd>
                {windows.length === 0 ? <p className="panel-note">Waiting for the next GitHub response</p> : null}
                {windows.map((window) => (
                  <div key={window.resetAt} className="sync-fact">
                    <span className="sync-budget">
                      {window.remaining.toLocaleString('en-GB')} of {window.limit.toLocaleString('en-GB')}
                    </span>
                    <div className="meter" data-tone={budgetTone(window.remaining, window.limit)}>
                      <i style={{ width: `${percent(window.remaining, window.limit)}%` }} />
                    </div>
                    <span className="repo-meta" title={formatExact(window.resetAt)}>
                      resets {formatTime(window.resetAt)}
                    </span>
                  </div>
                ))}
                {status?.graphql.paused && status.graphql.message ? <p className="sync-warn">{status.graphql.message}</p> : null}
              </dd>
              <SpendFacts spends={status?.spending ?? []} />
              <dt>Recent</dt>
              <dd>
                {history.length === 0 ? <p className="panel-note">No full or ruleset syncs yet.</p> : null}
                {history.map((entry) => (
                  <div key={entry.id} className="sync-fact">
                    <span className="dotted" data-tone={entry.outcome}>
                      <span>
                        {syncKindLabel(entry.kind)} · {historyLabel(entry)}
                      </span>
                    </span>
                    <Stamp iso={entry.finishedAt} />
                  </div>
                ))}
              </dd>
            </dl>
          </section>
        ) : null}
      </div>
      {pending && warning ? (
        <div
          className="modal-back"
          onMouseDown={() => {
            if (removing) return
            dismiss()
            setPending(null)
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-repo-title"
            aria-describedby="remove-repo-body"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="modal-head">
              <h3 id="remove-repo-title">{warning.title}</h3>
              {removing ? null : <CloseButton onClose={() => setPending(null)} />}
            </header>
            <p id="remove-repo-body">{warning.body}</p>
            {error ? <p className="repo-error">{error}</p> : null}
            <div className="modal-actions">
              <button type="button" className="ghost" autoFocus disabled={removing} onClick={() => setPending(null)}>
                {warning.confirm ? 'Cancel' : 'Close'}
              </button>
              {warning.confirm ? (
                <button type="button" className="danger" disabled={removing} onClick={() => void confirmRemove()}>
                  {removing ? 'Removing' : warning.confirm}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** Starts a sync, or while one of its kind is waiting its turn, says so and takes it back out of the queue. */
function SyncButton({
  className,
  label,
  title,
  queued,
  disabled,
  onQueue,
  onCancel,
}: {
  className: string
  label: string
  title: string
  queued: { id: string } | undefined
  disabled: boolean
  onQueue: () => void
  onCancel: (id: string) => void
}) {
  if (queued) {
    return (
      <button
        type="button"
        className="ghost sync-queued"
        aria-label={`${label} queued. Take it out of the queue`}
        title={`${label} is waiting its turn. Press to take it out of the queue.`}
        onClick={() => onCancel(queued.id)}
      >
        {label} queued
        <Icon name="x" />
      </button>
    )
  }
  return (
    <button type="button" className={className} title={title} disabled={disabled} onClick={onQueue}>
      {label}
    </button>
  )
}

const points = (count: number) => count.toLocaleString('en-GB')

/** Where the hours that are open have gone, and the hours that are over in which the most was spent. */
function SpendFacts({ spends }: { spends: GraphqlSpend[] }) {
  const now = Date.now()
  const open = spends.filter((spend) => Date.parse(spend.resetAt) > now)
  const heaviest = heaviestSpends(spends, now)
  const others = open.reduce((sum, spend) => sum + spendSplit(spend).others, 0)
  const ours = open.reduce((sum, spend) => sum + spendSplit(spend).ours, 0)
  return (
    <>
      {open.length > 0 ? (
        <>
          <dt>Spent on</dt>
          <dd className="sync-spend">
            <div className="sync-fact">
              <span>PR Dash</span>
              <span className="sync-points">{points(ours)}</span>
            </div>
            {spendByPurpose(open).map((purpose) => (
              <div key={purpose.label} className="sync-fact sync-purpose">
                <span>{purpose.label}</span>
                <span className="sync-points">{points(purpose.points)}</span>
              </div>
            ))}
            <div className="sync-fact">
              <span>Everything else signed in as you</span>
              <span className="sync-points">{points(others)}</span>
            </div>
          </dd>
        </>
      ) : null}
      {heaviest.length > 0 ? (
        <>
          <dt>Busiest hours</dt>
          <dd>
            {heaviest.map((spend) => {
              const split = spendSplit(spend)
              return (
                <div key={spend.resetAt} className="sync-fact">
                  <span title={`Ended ${formatExact(spend.resetAt)}`}>
                    {formatTime(new Date(Date.parse(spend.resetAt) - 60 * 60 * 1000).toISOString())} to {formatTime(spend.resetAt)}
                  </span>
                  <span className="repo-meta">
                    {points(split.ours)} PR Dash · {points(split.others)} everything else
                  </span>
                  <span className="sync-points">
                    {points(spend.used)} of {points(spend.limit)}
                  </span>
                </div>
              )
            })}
          </dd>
        </>
      ) : null}
    </>
  )
}

function Stamp({ iso }: { iso: string | null }) {
  if (!iso) return <span className="repo-meta">Not yet</span>
  return (
    <span className="repo-meta" title={formatExact(iso)}>
      {formatAgo(iso)}
    </span>
  )
}

function percent(part: number, whole: number): number {
  if (whole <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((part / whole) * 100)))
}

function budgetTone(remaining: number, limit: number): 'ok' | 'low' | 'out' {
  if (remaining < BUDGET_FLOOR) return 'out'
  return remaining / limit < 0.4 ? 'low' : 'ok'
}

function syncKindLabel(kind: SyncKind): string {
  switch (kind) {
    case 'full':
      return 'Full sync'
    case 'rules':
      return 'Rulesets'
    case 'list':
      return 'List refresh'
    case 'pull':
      return 'Pull request'
    case 'threads':
      return 'Thread replies'
  }
}

function historyLabel(entry: { outcome: 'done' | 'failed' | 'cancelled'; message: string }): string {
  if (entry.outcome === 'failed') return `Failed · ${entry.message}`
  if (entry.outcome === 'cancelled') return entry.message === 'Cancelled' ? 'Cancelled' : entry.message
  return entry.message === 'Finished' ? 'Done' : entry.message
}
