import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { AgentThreads } from '../shared/agent-threads.ts'
import { chosenThisYear } from '../shared/christmas.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { MergeEntry } from '../shared/queue.ts'
import type { TrainsSnapshot } from '../shared/trains.ts'
import type { PullRequest } from '../shared/types.ts'
import { needsAttention } from '../shared/view.ts'
import { type AgentItem, agentLines } from './agent-lines.ts'
import { useAgentLaunch, useAgentName } from './agent-launch.tsx'
import { type Asking, AskDialog, machineItems, mergeItem, mergesReady, promptItem, pullItems, trainItems } from './command-actions.tsx'
import { type CommandItem, rankItems } from './command-items.ts'
import { Icon } from './icons.tsx'
import { useMachineFeed } from './machine-feed.ts'
import { changePower, wantsMachines } from './machines.tsx'
import { askDesktopPermission } from './notifications.ts'
import { OpenReviewContext, prHref } from './pr-links.tsx'
import { PAGE_ICONS, PAGE_NAMES } from './page-rail.tsx'
import type { DashboardPage, Preferences } from './prefs.ts'
import { type SettingEntry, searchSettings } from './settings-search.ts'
import { type SettingsTab, TAB_NAMES } from './settings.tsx'
import { dismiss } from './sounds.ts'
import { toastSuccess } from './toasts.tsx'
import { ON_A_MAC } from './typing.ts'

/** How many of each are listed as waiting on you before anything is typed. */
const PULLS_WAITING = 4
const AGENTS_WAITING = 2
const MERGES_WAITING = 2

type CommandBoxProps = {
  prefs: Preferences
  mine: PullRequest[]
  review: PullRequest[]
  agents: AgentItem[]
  threads: AgentThreads
  repos: string[]
  machines: MachineListing[] | null
  /** Whether release trains are set up. */
  releases: boolean
  /** The page of Settings with something to put right, which is where Settings opens. */
  wantedTab: SettingsTab | null
  /** Changes what is on show. */
  onGo: (patch: Partial<Preferences>) => void
  /** Marks a setting once its page is on show. */
  onSetting: (entry: SettingEntry) => void
  onShortcuts: () => void
  queue: MergeEntry[]
  trains: TrainsSnapshot | null
  now: number
  /** Queues a pull request to merge the usual way, with those below it when `count` is more than one. */
  onMerge: (key: string, count: number) => Promise<void>
  onMachines: (machines: MachineListing[]) => void
  onTrains: (trains: TrainsSnapshot) => void
}

type Launch = ReturnType<typeof useAgentLaunch>['launch']

/**
 * ⌘K, or Ctrl+K off a Mac: a box that goes to a page, a pull request or a setting by name, and starts things:
 * a machine, an agent, a merge or a release train. What is asked about before it is done is asked in a dialog of its own.
 */
export function CommandBox(props: CommandBoxProps) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState<Asking | null>(null)
  // Kept here, since an agent is still starting once the box has closed.
  const { launch } = useAgentLaunch()
  const openRef = useRef(open)
  openRef.current = open
  const cameFrom = useRef<Element | null>(null)
  const boxKey = useRef<(event: KeyboardEvent) => void>(() => {})

  function goBack() {
    if (cameFrom.current instanceof HTMLElement) cameFrom.current.focus({ preventScroll: true })
  }
  function close() {
    setOpen(false)
    goBack()
  }
  const closeRef = useRef(close)
  closeRef.current = close

  useEffect(() => {
    // Heard on the way down and before the review page, which has keys of its own. While the box is open nothing else hears a key.
    function onKey(event: KeyboardEvent) {
      const mod = ON_A_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      const asked = mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k'
      if (openRef.current) event.stopImmediatePropagation()
      if (asked) {
        // The review page is a dialog too, but a whole page to go somewhere from.
        if (!openRef.current && document.querySelector('[aria-modal="true"]:not(.dv-page)')) return
        event.preventDefault()
        if (event.repeat) return
        if (openRef.current) {
          dismiss()
          closeRef.current()
        } else {
          cameFrom.current = document.activeElement
          setOpen(true)
        }
      } else if (openRef.current) boxKey.current(event)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  if (open) return <Box {...props} onKey={boxKey} onClose={close} onAsk={setAsking} launch={launch} />
  if (!asking) return null
  return (
    <AskDialog
      asking={asking}
      {...props}
      onClose={() => {
        setAsking(null)
        goBack()
      }}
    />
  )
}

type BoxProps = CommandBoxProps & {
  onKey: { current: (event: KeyboardEvent) => void }
  onClose: () => void
  onAsk: (asking: Asking) => void
  launch: Launch
}

/** A pull request's number typed first, then a space: the rest is about it. */
const NUMBER_FIRST = /^#?(\d+)\s+(.*)$/

function Box({ onKey, onClose, ...props }: BoxProps) {
  const [typed, setTyped] = useState('')
  // The pull request the box is narrowed to, by key.
  const [about, setAbout] = useState<string | null>(null)
  // By its id, so a list that changes underneath keeps the same one in hand. Null is the first.
  const [picked, setPicked] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const pulls = [...props.mine, ...props.review]
  const pull = pulls.find((pr) => pr.key === about) ?? null
  const { find, findFor } = useCommandItems(props, pull)
  const prompt = pull ? promptItem(pull, typed, props.launch) : null
  // The prompt stays last whatever is typed, so what is named comes before it.
  const items = [...rankItems(pull ? findFor(pull) : find(typed), typed), ...(prompt ? [prompt] : [])]
  const at = Math.max(
    0,
    items.findIndex((item) => item.id === picked),
  )
  const groups = [...new Set(items.map((item) => item.group))]

  function type(text: string) {
    setPicked(null)
    const [, number, rest] = pull ? [] : (NUMBER_FIRST.exec(text) ?? [])
    const named = number ? pulls.filter((pr) => String(pr.number) === number) : []
    // The same number in two repositories names neither.
    if (new Set(named.map((pr) => pr.key)).size !== 1) return setTyped(text)
    setAbout(named[0]!.key)
    setTyped(rest ?? '')
  }

  function narrow(key: string) {
    setAbout(key)
    setTyped('')
    setPicked(null)
  }

  function run(item: CommandItem) {
    // Closed first, so focus is back where it was before the item moves it on.
    onClose()
    item.run()
  }

  onKey.current = (event) => {
    if (event.isComposing) return
    if (event.key === 'Escape') {
      dismiss()
      onClose()
    } else if (event.key === 'Enter') {
      if (items[at] && !event.repeat) run(items[at])
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : items.length - 1
      setPicked(items[(at + step) % items.length]?.id ?? null)
    } else if (event.key === 'Tab') {
      if (items[at]?.pull && !event.shiftKey) narrow(items[at].pull)
    } else if (event.key === 'Backspace' && pull && typed === '') {
      setAbout(null)
      setTyped(`#${pull.number}`)
      setPicked(null)
    } else return
    event.preventDefault()
  }

  useLayoutEffect(() => {
    if (!list.current) return
    // The first one is shown with its heading.
    if (at === 0) list.current.scrollTop = 0
    else list.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, typed])

  return (
    <div
      className="modal-back command-back"
      onMouseDown={(event) => {
        // Focus stays in the field, whatever is pressed.
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
        if (event.target !== event.currentTarget) return
        dismiss()
        onClose()
      }}
    >
      <div className="modal command-box" role="dialog" aria-modal="true" aria-label="Go to">
        <div className="command-field">
          <Icon name="search" />
          {pull ? (
            <span className="command-about">
              #{pull.number} {pull.title}
            </span>
          ) : null}
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label={pull ? `What to do on #${pull.number}` : 'Go to, start, find'}
            aria-expanded={items.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={items.length > 0 ? `${id}-${at}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder={pull ? 'What to do, or a prompt…' : 'Go to, start, find…'}
            value={typed}
            onChange={(event) => type(event.target.value)}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="command-list" id={`${id}-list`} role="listbox" aria-label="Results" ref={list}>
          {groups.map((group, index) => (
            <div key={group} role="group" aria-labelledby={`${id}-group-${index}`}>
              <div className="command-group" id={`${id}-group-${index}`}>
                {group}
              </div>
              {items.map((item, place) =>
                item.group === group ? (
                  <div
                    key={item.id}
                    id={`${id}-${place}`}
                    className="command-item"
                    role="option"
                    aria-selected={place === at}
                    tabIndex={-1}
                    data-sound="halo-shift"
                    // Not on entering, which a list moving under a still pointer does too.
                    onMouseMove={() => setPicked(item.id)}
                    onClick={() => run(item)}
                  >
                    <Icon name={item.icon} />
                    <span className="command-label">{item.label}</span>
                    {item.detail ? <span className="command-detail">{item.detail}</span> : null}
                    {item.pull && place === at ? (
                      <span
                        className="command-more"
                        title={`What can be done on ${item.label}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          narrow(item.pull!)
                        }}
                      >
                        <kbd>Tab</kbd> actions
                      </span>
                    ) : null}
                  </div>
                ) : null,
              )}
            </div>
          ))}
        </div>
        <p className="command-none" role="status">
          {items.length === 0 ? `Nothing matches “${typed.trim()}”.` : ''}
        </p>
      </div>
    </div>
  )
}

/** What the box offers before it is ranked: `find` for what is typed, and `findFor` on the pull request it is narrowed to. */
function useCommandItems(
  props: Omit<BoxProps, 'onKey' | 'onClose'>,
  about: PullRequest | null,
): { find: (typed: string) => CommandItem[]; findFor: (pr: PullRequest) => CommandItem[] } {
  const { queue, trains, onMachines, onAsk, launch } = props
  const feed = useMachineFeed(props.machines !== null && wantsMachines(props.machines))
  const agentName = useAgentName(about?.repo ?? null)
  const { prefs, mine, review, agents, threads, repos, machines, releases, wantedTab, onGo, onSetting, onShortcuts } = props
  const reviewPage = useContext(OpenReviewContext)

  const go = (patch: Partial<Preferences>) => () => {
    reviewPage.close()
    onGo(patch)
  }
  const page = (name: DashboardPage, patch: Partial<Preferences> = {}, ...keywords: string[]): CommandItem => ({
    id: `page:${name}`,
    group: 'Go to',
    icon: PAGE_ICONS[name],
    label: PAGE_NAMES[name],
    keywords,
    run: go({ page: name, ...patch }),
  })
  /** Opened the way its title in the list is. */
  const pull = (pr: PullRequest, group: string, why?: string): CommandItem => ({
    id: `pull:${pr.key}`,
    group,
    icon: 'pull',
    label: pr.title,
    detail: `${why ? `${why} · ` : ''}${pr.repoName} #${pr.number}`,
    keywords: [`#${pr.number}`, String(pr.number), pr.key, ...pr.linearIssues.map((issue) => issue.identifier)],
    pull: pr.key,
    run: () => {
      if (prefs.prLinks === 'dash') reviewPage.open(pr.key)
      else window.open(prHref(pr.url, prefs.prLinks), '_blank', 'noreferrer')
    },
  })
  const pages = (): CommandItem[] => [
    page('mine', {}, 'my pull requests'),
    page('review', {}, 'pull requests to review'),
    page('activity'),
    page('agents', { agentsView: 'now', agentsSession: null }, 'sessions threads'),
    ...(releases ? [releasesPage()] : []),
    page('queue'),
    ...(machines && wantsMachines(machines) ? [page('machines', { machinesView: 'now' }, 'devbox devboxes')] : []),
    page('usage', {}, 'cost spend tokens limits subscription plan'),
    page('settings', wantedTab ? { settingsTab: wantedTab } : {}, 'preferences'),
    { id: 'shortcuts', group: 'Go to', icon: 'keyboard', label: 'Keyboard shortcuts', keywords: ['keys help'], run: onShortcuts },
  ]
  const releasesPage = (): CommandItem => {
    const item = page('releases', {}, 'release trains deploys')
    return {
      ...item,
      run: () => {
        // As its button on the rail does: browsers want to be asked on a press.
        if (prefs.notifications.liveDesktop) void askDesktopPermission()
        item.run()
      },
    }
  }
  const waiting = (): CommandItem[] => [
    ...[
      ...mine.filter((pr) => needsAttention(pr, 'author')).map((pr) => pull(pr, 'Waiting on you', 'Comments')),
      ...review
        .filter((pr) => pr.reviewPending || needsAttention(pr, 'reviewer'))
        .map((pr) => pull(pr, 'Waiting on you', pr.reviewPending ? 'Review' : 'Comments')),
    ].slice(0, PULLS_WAITING),
    ...mergesReady(mine, queue)
      .filter((ready) => !ready.covered)
      .slice(0, MERGES_WAITING)
      .map((ready) => mergeItem(ready, 'Waiting on you', onAsk)),
    ...agentLines(agents, threads, Date.now())
      .filter((line) => line.status === 'waiting')
      .slice(0, AGENTS_WAITING)
      .map(
        (line): CommandItem => ({
          id: `agent:${line.id}`,
          group: 'Waiting on you',
          icon: 'agents',
          label: line.title,
          detail: line.says.replaceAll('`', ''),
          run: go({ page: 'agents', agentsView: 'now', agentsSession: line.key }),
        }),
      ),
  ]
  const settings = (typed: string): CommandItem[] =>
    searchSettings(typed, {
      offered: () => true,
      pageName: (tab) => TAB_NAMES[tab],
      repos,
      machines: machines?.filter((machine) => !machine.host).map((machine) => machine.name),
      christmas: prefs.seasonal && chosenThisYear(prefs.christmas, new Date()),
    }).map((entry) => ({
      id: `setting:${entry.tab}:${entry.title}`,
      group: 'Settings',
      icon: 'settings',
      label: entry.title,
      detail: TAB_NAMES[entry.tab],
      keywords: entry.words ? [entry.words] : [],
      run: () => {
        go({ page: 'settings', settingsTab: entry.tab })()
        onSetting(entry)
      },
    }))

  const actions = (): CommandItem[] => [
    ...machineItems(machines ?? [], feed, onAsk, (machine) => {
      void changePower(machine, 'start', onMachines).then((asked) => {
        if (asked) toastSuccess(`${machine.name} is starting`)
      })
    }),
    ...trainItems(trains, onAsk),
    ...mergesReady(mine, queue).map((ready) => mergeItem(ready, 'Do', onAsk)),
  ]

  return {
    find: (typed) =>
      typed.trim() === ''
        ? [...waiting(), ...pages()]
        : [...pages(), ...[...mine, ...review].map((pr) => pull(pr, 'Pull requests')), ...actions(), ...settings(typed)],
    findFor: (pr) => {
      const ready = mergesReady(mine, queue).find((item) => item.pr.key === pr.key)
      return pullItems(pr, { open: pull(pr, '').run, ready: ready ?? null, agentName, onAsk, launch })
    },
  }
}
