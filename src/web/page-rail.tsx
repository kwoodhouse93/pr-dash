import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { ShownStatus } from '../shared/agent-threads.ts'
import { onDesktopEvent } from '../shared/desktop-events.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { MergeEntry } from '../shared/queue.ts'
import type { TrainsSnapshot } from '../shared/trains.ts'
import { Icon, type IconName } from './icons.tsx'
import { setAlerting, useMachineFeed } from './machine-feed.ts'
import { shownStates, wantsMachines, worthALook } from './machines.tsx'
import { useOpenFromFrame } from './pr-links.tsx'
import type { DashboardPage } from './prefs.ts'
import { agentsStatus, machinesStatus, queueStatus, releasesStatus, type SlotStatus } from './status-slots.ts'

export const PAGE_NAMES: Record<DashboardPage, string> = {
  mine: 'My PRs',
  review: 'Review',
  activity: 'Activity',
  agents: 'Agents',
  releases: 'Releases',
  queue: 'Merge queue',
  machines: 'Machines',
  usage: 'Usage',
  settings: 'Settings',
}

export const PAGE_ICONS: Record<DashboardPage, IconName> = {
  mine: 'pull',
  review: 'review',
  activity: 'activity',
  agents: 'agents',
  releases: 'train',
  queue: 'queue',
  machines: 'machines',
  usage: 'usage',
  settings: 'settings',
}

/** How wide the rail is as icons alone and with names, as in styles.css. */
const ICONS_WIDTH = 48
const NAMES_WIDTH = 164

/** The pages down the left edge. A dot is only ever something that waits on you, or has failed; the status bar has the rest in words. */
export function PageRail({
  page,
  onPage,
  reviews,
  agents,
  trains,
  queue,
  machines,
  settingsWants,
  now,
  names,
  onNames,
}: {
  page: DashboardPage
  onPage: (page: DashboardPage) => void
  /** How many pull requests on the Review list wait on you. */
  reviews: number
  agents: ShownStatus[]
  trains: TrainsSnapshot | null
  queue: Pick<MergeEntry, 'status'>[]
  machines: MachineListing[] | null
  /** What Settings has to put right, or null. */
  settingsWants: string | null
  now: number
  /** Whether each page is named beside its icon. A narrow window shows the icons alone either way. */
  names: boolean
  onNames: (names: boolean) => void
}) {
  const open = useOpenFromFrame(onPage)
  const { width, handlers } = useEdgeDrag(names, onNames)
  const at = (name: DashboardPage) => ({ page: name, current: page === name, onPage: open })
  return (
    <>
      <nav className="page-rail" aria-label="Pages" data-names={names || width !== null ? '' : undefined} style={width === null ? undefined : { width }}>
        <PageButton {...at('mine')} />
        <PageButton {...at('review')} dot={reviews > 0 ? 'waiting' : null} says={reviews > 0 ? `${reviews} waiting for you` : null} />
        <PageButton {...at('activity')} />
        <hr />
        <PageButton {...at('agents')} className="agents-tool" {...dotFor(agentsStatus(agents))} />
        {trains?.source || page === 'releases' ? <PageButton {...at('releases')} {...dotFor(releasesStatus(trains, now))} /> : null}
        <PageButton {...at('queue')} className="queue-tool" {...dotFor(queueStatus(queue))} />
        {machines && wantsMachines(machines) ? <MachinesPageButton machines={machines} {...at('machines')} /> : null}
        <PageButton {...at('usage')} />
        <PageButton {...at('settings')} className="page-last" dot={settingsWants ? 'waiting' : null} says={settingsWants} />
      </nav>
      {/* Settings has a switch for the same thing, for the keyboard and for screen readers. */}
      <div
        className="rail-edge"
        aria-hidden="true"
        title={names ? 'Drag or double-click to hide page names' : 'Drag or double-click to show page names'}
        data-dragging={width === null ? undefined : ''}
        {...handlers}
        onDoubleClick={() => onNames(!names)}
      />
    </>
  )
}

/** Dragging the rail's edge: it follows the pointer between its two widths, and settles at the nearer one when let go. */
function useEdgeDrag(names: boolean, onNames: (names: boolean) => void) {
  const [width, setWidth] = useState<number | null>(null)
  const drag = useRef<{ from: number; width: number | null } | null>(null)
  const start = names ? NAMES_WIDTH : ICONS_WIDTH
  const handlers = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { from: event.clientX, width: null }
    },
    onPointerMove: (event: PointerEvent) => {
      const held = drag.current
      if (!held) return
      const moved = event.clientX - held.from
      // A hand that shakes during a double-click is not dragging.
      if (held.width === null && Math.abs(moved) < 4) return
      held.width = Math.min(NAMES_WIDTH, Math.max(ICONS_WIDTH, start + moved))
      setWidth(held.width)
    },
    // Letting go ends the capture, and so does anything that interrupts the drag.
    onLostPointerCapture: () => {
      const end = drag.current?.width ?? null
      drag.current = null
      setWidth(null)
      if (end !== null) onNames(end > (ICONS_WIDTH + NAMES_WIDTH) / 2)
    },
  }
  return { width, handlers }
}

type PageButtonProps = {
  page: DashboardPage
  current: boolean
  onPage: (page: DashboardPage) => void
  className?: string
  dot?: 'waiting' | 'bad' | null
  /** What the dot is about. */
  says?: string | null
}

function PageButton({ page, current, onPage, className = '', dot = null, says = null }: PageButtonProps) {
  const label = says ? `${PAGE_NAMES[page]} · ${says}` : PAGE_NAMES[page]
  return (
    <button
      type="button"
      className={`page-btn ${className}`.trim()}
      aria-current={current ? 'page' : undefined}
      aria-label={label}
      title={label}
      onClick={() => onPage(page)}
    >
      <Icon name={PAGE_ICONS[page]} />
      <span className="page-name">{PAGE_NAMES[page]}</span>
      {dot ? <i className="page-dot" data-tone={dot} /> : null}
    </button>
  )
}

function dotFor({ tone, words }: SlotStatus): Pick<PageButtonProps, 'dot' | 'says'> {
  return tone === 'waiting' || tone === 'bad' ? { dot: tone, says: words } : {}
}

/** On its own, so a reading every second draws this and not the whole page. */
export function MachinesPageButton({ machines, ...button }: PageButtonProps & { machines: MachineListing[] }) {
  const { ticks } = useMachineFeed(true)
  const { onPage } = button
  const states = shownStates(machines, ticks)
  const worst = worthALook(states.map((machine) => machine.state))
  useEffect(() => setAlerting(machines), [machines])
  // The desktop app's sidebar reads this off the page, to link to the machines while this button is here and to show how they are.
  useEffect(() => {
    document.documentElement.dataset.machines = worst ?? 'fine'
  }, [worst])
  useEffect(
    () => () => {
      delete document.documentElement.dataset.machines
    },
    [],
  )
  useEffect(() => onDesktopEvent(window, 'pr-dash:machines', () => onPage('machines')), [onPage])
  return <PageButton {...button} {...dotFor(machinesStatus(states))} />
}
