import type { ShownStatus } from '../shared/agent-threads.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { MergeEntry } from '../shared/queue.ts'
import type { TrainsSnapshot } from '../shared/trains.ts'
import { formatAgo, formatExact } from './format.ts'
import { Icon, type IconName } from './icons.tsx'
import { useMachineFeed } from './machine-feed.ts'
import { wantsMachinesButton } from './machines.tsx'
import type { DashboardPage } from './prefs.ts'
import { agentsStatus, machinesStatus, queueStatus, releasesStatus, type SlotStatus } from './status-slots.ts'
import type { RefreshProgress } from './use-snapshot.ts'

export type SlotPage = Extract<DashboardPage, 'agents' | 'releases' | 'queue' | 'machines'>

type RefreshProps = {
  refreshing: boolean
  status: string
  progress: RefreshProgress | null
  syncedAt: string | null
  /** The server is following this list on GitHub, so it is current however long ago it was read in full. */
  live: boolean
  now: number
  onRefresh: () => void
}

/** The line along the bottom of every page. Each slot keeps its place whether or not anything is going on, and opens its page. */
export function StatusBar({
  agents,
  trains,
  queue,
  machines,
  page,
  onPage,
  ...refresh
}: RefreshProps & {
  agents: ShownStatus[]
  trains: TrainsSnapshot | null
  queue: Pick<MergeEntry, 'status'>[]
  machines: MachineListing[] | null
  page: DashboardPage
  onPage: (page: SlotPage) => void
}) {
  const slot = (name: SlotPage) => ({ pressed: page === name, onClick: () => onPage(name) })
  return (
    <footer className="status-bar" aria-label="Status">
      <Slot name="Agents" icon="agents" status={agentsStatus(agents)} {...slot('agents')} />
      {trains?.source ? <Slot name="Releases" icon="train" status={releasesStatus(trains, refresh.now)} {...slot('releases')} /> : null}
      <Slot name="Merge queue" icon="queue" status={queueStatus(queue)} {...slot('queue')} />
      {machines && wantsMachinesButton(machines) ? <MachinesSlot machines={machines} {...slot('machines')} /> : null}
      <RefreshControl {...refresh} />
    </footer>
  )
}

type SlotProps = { pressed: boolean; onClick: () => void }

function Slot({ name, icon, status, pressed, onClick }: SlotProps & { name: string; icon: IconName; status: SlotStatus }) {
  const label = status.words.startsWith(name) ? status.words : `${name}: ${status.words}`
  return (
    <button type="button" className="status-slot" data-tone={status.tone} aria-pressed={pressed} aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} />
      <span className="status-words">{status.words}</span>
      <span className="status-short">{status.short}</span>
    </button>
  )
}

/** On its own, so a reading every second draws this and not the whole page. */
function MachinesSlot({ machines, ...slot }: SlotProps & { machines: MachineListing[] }) {
  const { ticks } = useMachineFeed(true)
  const states = machines.flatMap((machine) => {
    const state = machine.shown ? ticks.get(machine.id)?.state : undefined
    return state ? [{ name: machine.name, state }] : []
  })
  return <Slot name="Machines" icon="machines" status={machinesStatus(states)} {...slot} />
}

const FRESH_MS = 10 * 60 * 1000
const STALE_MS = 30 * 60 * 1000

function freshness(iso: string | null, now: number): 'fresh' | 'aging' | 'stale' {
  if (!iso) return 'stale'
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return 'stale'
  const age = now - then
  if (age > STALE_MS) return 'stale'
  if (age > FRESH_MS) return 'aging'
  return 'fresh'
}

function RefreshControl({ refreshing, status, progress, syncedAt, live, now, onRefresh }: RefreshProps) {
  const text = status && status !== 'Idle' ? status : 'Refreshing'
  const known = progress != null && progress.total > 0
  const label = refreshing
    ? text
    : live
      ? 'Refresh. Up to date with GitHub'
      : syncedAt
        ? `Refresh. Last updated ${formatExact(syncedAt)}`
        : 'Refresh. Not updated yet'
  return (
    <div className="refresh-cluster">
      {refreshing ? (
        <div className="refresh-activity" aria-live="polite">
          <span className="refresh-text" title={text}>
            {text}
          </span>
          {known ? (
            <span
              className="refresh-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.completed}
              aria-label="Refresh progress"
            >
              <span style={{ width: `${Math.min(100, (progress.completed / progress.total) * 100)}%` }} />
            </span>
          ) : null}
        </div>
      ) : null}
      <button type="button" className="refresh-tool" disabled={refreshing} aria-busy={refreshing} aria-label={label} title={label} onClick={onRefresh}>
        {refreshing ? null : (
          <>
            <span className={`pip ${live ? 'fresh' : freshness(syncedAt, now)}`} />
            <span className="status-words">{live ? 'Up to date' : syncedAt ? `Updated ${formatAgo(syncedAt, now)}` : 'Not updated yet'}</span>
          </>
        )}
        <Icon name="sync" className={refreshing ? 'refresh-spin' : undefined} />
      </button>
    </div>
  )
}
