import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { AgentThreads } from '../shared/agent-threads.ts'
import { chosenThisYear } from '../shared/christmas.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { PullRequest } from '../shared/types.ts'
import { needsAttention } from '../shared/view.ts'
import { type AgentItem, agentLines } from './agent-lines.ts'
import { type CommandItem, rankItems } from './command-items.ts'
import { Icon } from './icons.tsx'
import { wantsMachinesButton } from './machines.tsx'
import { askDesktopPermission } from './notifications.ts'
import { OpenReviewContext, prHref } from './pr-links.tsx'
import type { Preferences } from './prefs.ts'
import { type SettingEntry, searchSettings } from './settings-search.ts'
import { type SettingsTab, TAB_NAMES } from './settings.tsx'
import { dismiss } from './sounds.ts'
import { ON_A_MAC } from './typing.ts'

/** How many of each are listed as waiting on you before anything is typed. */
const PULLS_WAITING = 4
const AGENTS_WAITING = 2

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
}

/** ⌘K, or Ctrl+K off a Mac: a box that goes to a page, a pull request or a setting by name. */
export function CommandBox(props: CommandBoxProps) {
  const [open, setOpen] = useState(false)
  const openRef = useRef(open)
  openRef.current = open
  const cameFrom = useRef<Element | null>(null)
  const boxKey = useRef<(event: KeyboardEvent) => void>(() => {})

  function close() {
    setOpen(false)
    if (cameFrom.current instanceof HTMLElement) cameFrom.current.focus({ preventScroll: true })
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

  return open ? <Box {...props} onKey={boxKey} onClose={close} /> : null
}

function Box({ onKey, onClose, ...props }: CommandBoxProps & { onKey: { current: (event: KeyboardEvent) => void }; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  // By its id, so a list that changes underneath keeps the same one in hand. Null is the first.
  const [picked, setPicked] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const find = useCommandItems(props)
  const items = rankItems(find(typed), typed)
  const at = Math.max(
    0,
    items.findIndex((item) => item.id === picked),
  )
  const groups = [...new Set(items.map((item) => item.group))]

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
    } else if (event.key !== 'Tab') return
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
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label="Go to, find"
            aria-expanded={items.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={items.length > 0 ? `${id}-${at}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder="Go to, find…"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value)
              setPicked(null)
            }}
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

/** What the box offers for what is typed, before it is ranked. */
function useCommandItems(props: CommandBoxProps): (typed: string) => CommandItem[] {
  const { prefs, mine, review, agents, threads, repos, machines, releases, wantedTab, onGo, onSetting, onShortcuts } = props
  const reviewPage = useContext(OpenReviewContext)

  const go = (patch: Partial<Preferences>) => () => {
    reviewPage.close()
    onGo(patch)
  }
  const page = (label: string, icon: CommandItem['icon'], patch: Partial<Preferences>, ...keywords: string[]): CommandItem => ({
    id: `page:${patch.page}`,
    group: 'Go to',
    icon,
    label,
    keywords,
    run: go(patch),
  })
  /** Opened the way its title in the list is. */
  const pull = (pr: PullRequest, group: string, why?: string): CommandItem => ({
    id: `pull:${pr.key}`,
    group,
    icon: 'merge',
    label: pr.title,
    detail: `${why ? `${why} · ` : ''}${pr.repoName} #${pr.number}`,
    keywords: [`#${pr.number}`, String(pr.number), pr.key, ...pr.linearIssues.map((issue) => issue.identifier)],
    run: () => {
      if (prefs.prLinks === 'dash') reviewPage.open(pr.key)
      else window.open(prHref(pr.url, prefs.prLinks), '_blank', 'noreferrer')
    },
  })
  const pages = (): CommandItem[] => [
    page('My PRs', 'merge', { page: 'mine' }, 'my pull requests'),
    page('Review', 'tick', { page: 'review' }, 'pull requests to review'),
    page('Activity', 'activity', { page: 'activity' }),
    page('Agents', 'agents', { page: 'agents', agentsView: 'now', agentsSession: null }, 'sessions threads'),
    ...(releases ? [releasesPage()] : []),
    page('Merge queue', 'queue', { page: 'queue' }),
    ...(machines && wantsMachinesButton(machines) ? [page('Machines', 'machines', { page: 'machines' }, 'devbox devboxes')] : []),
    page('Settings', 'settings', { page: 'settings', ...(wantedTab ? { settingsTab: wantedTab } : {}) }, 'preferences'),
    { id: 'shortcuts', group: 'Go to', icon: 'keyboard', label: 'Keyboard shortcuts', keywords: ['keys help'], run: onShortcuts },
  ]
  const releasesPage = (): CommandItem => {
    const item = page('Releases', 'train', { page: 'releases' }, 'release trains deploys')
    return {
      ...item,
      run: () => {
        // As its button in the top bar does: browsers want to be asked on a press.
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

  return (typed) =>
    typed.trim() === '' ? [...waiting(), ...pages()] : [...pages(), ...[...mine, ...review].map((pr) => pull(pr, 'Pull requests')), ...settings(typed)]
}
