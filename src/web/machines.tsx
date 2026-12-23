import { type ReactNode, useState } from 'react'
import type { MachineListing, MachinePowerAction, MachineReading, MachineSession, MachineTick } from '../shared/machine-list.ts'
import { type Level, type MachineState, memoryLines, worstState } from '../shared/machines.ts'
import { api } from './api.ts'
import { Icon } from './icons.tsx'
import { type MachineFeed, TRACE_MS, useMachineFeed } from './machine-feed.ts'
import { Fold } from './motion.tsx'
import { fold } from './sounds.ts'
import { toastError } from './toasts.tsx'

const GB = 1024 ** 3

const STATE_WORDS: Partial<Record<MachineState, string>> = {
  busy: 'Busy',
  struggling: 'Struggling',
  starting: 'Starting',
  stopping: 'Stopping',
  stopped: 'Stopped',
  unreachable: 'Unreachable',
}

/** The word by a machine's name. A machine that is fine says nothing. */
export function stateWord(state: MachineState): string | null {
  return STATE_WORDS[state] ?? null
}

/** The state most in need of a look, or none while every machine is fine or stopped. */
export function worthALook(states: MachineState[]): MachineState | null {
  const worst = worstState(states)
  return worst === 'fine' || worst === 'stopped' ? null : worst
}

/** Machines are on the rail and in the status bar only once one is added, so nobody has a new icon until they set one up. */
export function wantsMachines(machines: MachineListing[] | null): boolean {
  return machines?.some((machine) => !machine.host) ?? false
}

/** The state of each machine that is shown and has been heard from. */
export function shownStates(machines: MachineListing[], ticks: MachineFeed['ticks']): { name: string; state: MachineState }[] {
  return machines.flatMap((machine) => {
    const state = machine.shown ? ticks.get(machine.id)?.state : undefined
    return state ? [{ name: machine.name, state }] : []
  })
}

/** What the machines have cost today between them, or null when none says, or they are not all in one currency. */
export function costToday(ticks: MachineTick[]): string | null {
  const costs = ticks.flatMap((tick) => tick.cost ?? [])
  const currency = costs[0]?.currency
  if (!currency || costs.some((cost) => cost.currency !== currency)) return null
  return money(
    costs.reduce((total, cost) => total + cost.today, 0),
    currency,
  )
}

/** Machines shows one of two things: how each is right now, or how it has coped. */
export type MachinesView = 'now' | 'health'

export function MachinesTabs({ view, onView }: { view: MachinesView; onView: (view: MachinesView) => void }) {
  return (
    <div className="agents-tabs">
      <div className="segmented" role="group" aria-label="Machines">
        <button type="button" aria-pressed={view === 'now'} onClick={() => onView('now')}>
          Now
        </button>
        <button type="button" aria-pressed={view === 'health'} onClick={() => onView('health')}>
          Health
        </button>
      </div>
    </div>
  )
}

/** The Now side of the Machines page: every machine shown, with what runs on each already open. */
export function MachinesPage({
  machines,
  onMachines,
  onSettings,
  onSession,
}: {
  /** Null until they have been read. */
  machines: MachineListing[] | null
  onMachines: (machines: MachineListing[]) => void
  onSettings: () => void
  /** Opens an agent session on the Agents page, by its key. */
  onSession: (key: string) => void
}) {
  const feed = useMachineFeed(true)
  if (!machines) {
    return (
      <div className="queue-page machines-page">
        <div className="empty">
          <h2>Loading the machines</h2>
        </div>
      </div>
    )
  }
  const shown = machines.filter((machine) => machine.shown)
  if (shown.length === 0) {
    return (
      <div className="queue-page machines-page">
        <div className="empty">
          <h2>No machines to show</h2>
          <p>Add a devbox in Settings to see how busy it is and what runs on it, and to start and stop it from here.</p>
          <button type="button" className="primary" onClick={onSettings}>
            Machine settings
          </button>
        </div>
      </div>
    )
  }
  const cost = costToday(shown.flatMap((machine) => feed.ticks.get(machine.id) ?? []))
  return (
    <div className="queue-page machines-page">
      <div className="machines-bar">
        {cost ? <span>{cost} today</span> : null}
        <button type="button" className="text-btn" onClick={onSettings}>
          Machine settings
        </button>
      </div>
      {shown.map((machine) => (
        <MachineRow
          key={machine.id}
          machine={machine}
          tick={feed.ticks.get(machine.id) ?? null}
          readings={feed.readings.get(machine.id) ?? []}
          sessions={feed.sessions.get(machine.id) ?? []}
          onMachines={onMachines}
          onSession={onSession}
        />
      ))}
    </div>
  )
}

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}

/** A machine's state now. Until the first tick, only what its power last said is known. */
export function machineState(machine: MachineListing, tick: MachineTick | null | undefined): MachineState {
  return tick?.state ?? (machine.power === 'stopped' ? 'stopped' : 'fine')
}

/** Starts or stops a machine, and says so if it could not. Stopping is confirmed before this is called. Resolves true once it was asked. */
export async function changePower(machine: MachineListing, action: MachinePowerAction, onMachines: (machines: MachineListing[]) => void): Promise<boolean> {
  try {
    onMachines((await api.machinePower(machine.id, action, action === 'stop')).machines)
    return true
  } catch (caught) {
    toastError(caught instanceof Error ? caught.message : 'The wake URL did not answer', {
      heading: `Could not ${action} ${machine.name}`,
    })
    return false
  }
}

/** The sessions that stop with a machine, or null when none are known. */
export function stopsWithIt(sessions: MachineSession[]): string | null {
  return sessions.length > 0 ? `${sessions.map(sessionName).join(', ')} stop with it.` : null
}

export function MachineRow({
  machine,
  tick,
  readings,
  sessions = [],
  onMachines,
  onSession,
}: {
  machine: MachineListing
  tick: MachineTick | null
  readings: MachineReading[]
  sessions?: MachineSession[]
  onMachines: (machines: MachineListing[]) => void
  onSession: (key: string) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState<MachinePowerAction | null>(null)
  const known = tick?.state ?? null
  const state = machineState(machine, tick)
  const word = known ? stateWord(known) : null
  const reading = tick?.reading ?? null
  const quiet = state === 'stopped' || state === 'starting' || state === 'stopping'

  async function power(action: MachinePowerAction) {
    setConfirming(false)
    setPending(action)
    await changePower(machine, action, onMachines)
    setPending(null)
  }

  return (
    <section className="machine" data-state={known ?? 'unknown'} aria-label={machine.name}>
      <div className="machine-head">
        <span className="machine-dot" data-state={known ?? 'unknown'} aria-hidden="true" />
        <span className="machine-name">{machine.name}</span>
        {word ? <span className="machine-state">{word}</span> : null}
        <span className="machine-cost">{tick?.cost ? money(tick.cost.today, tick.cost.currency) : null}</span>
        <PowerControl
          machine={machine}
          state={pending ? (pending === 'start' ? 'starting' : 'stopping') : state}
          onStart={() => void power('start')}
          onStop={() => setConfirming(true)}
        />
      </div>
      {confirming ? (
        <div className="menu-confirm machine-confirm" role="group" aria-label={`Stop ${machine.name}`}>
          <h4>Stop {machine.name}?</h4>
          {stopsWithIt(sessions) ? <p>{stopsWithIt(sessions)}</p> : null}
          <div>
            <button type="button" className="ghost" autoFocus onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" className="danger" onClick={() => void power('stop')}>
              Stop
            </button>
          </div>
        </div>
      ) : null}
      {!quiet && reading ? (
        <>
          <Stats machine={machine} tick={tick!} readings={readings} />
          <Sessions sessions={sessions} state={state} onSession={onSession} />
        </>
      ) : null}
    </section>
  )
}

/**
 * The round button at the end of a machine's name row. Green outlined while it runs, and pressing it stops it;
 * amber filled while it is stopped, and pressing it starts it. While it starts or stops a ring turns round the
 * still icon. The machine PR Dash runs on shows a laptop instead, since it is never stopped from here.
 */
export function PowerControl({ machine, state, onStart, onStop }: { machine: MachineListing; state: MachineState; onStart: () => void; onStop: () => void }) {
  if (machine.host) {
    return (
      <span className="machine-power host" title="PR Dash runs here" role="img" aria-label="PR Dash runs here">
        <Icon name="laptop" />
      </span>
    )
  }
  if (!machine.manifest?.power) return null
  if (state === 'starting' || state === 'stopping') {
    const label = state === 'starting' ? `${machine.name} is starting` : `${machine.name} is stopping`
    return (
      <span className="machine-power moving" role="img" aria-label={label} title={label}>
        <Icon name="power" />
      </span>
    )
  }
  if (state === 'stopped') {
    return (
      <button type="button" className="machine-power off" aria-label={`Start ${machine.name}`} title="Start" onClick={onStart}>
        <Icon name="power" />
      </button>
    )
  }
  return (
    <button type="button" className="machine-power on" aria-label={`Stop ${machine.name}`} title="Stop" onClick={onStop}>
      <Icon name="power" />
    </button>
  )
}

function Stats({ machine, tick, readings }: { machine: MachineListing; tick: MachineTick; readings: MachineReading[] }) {
  const reading = tick.reading!
  const lines = memoryLines(machine.manifest)
  const share = (item: MachineReading) => (item.memoryTotal > 0 ? item.memoryUsed / item.memoryTotal : 0)
  return (
    <div className="machine-stats">
      <Stat label="CPU" value={`${Math.round(reading.cpu * 100)}%`} level={tick.levels.cpu}>
        <Trace readings={readings} of={(item) => item.cpu} level={tick.levels.cpu} lines={[{ at: 0.9, tone: 'red' }]} />
      </Stat>
      <Stat label="Memory" value={`${(reading.memoryUsed / GB).toFixed(1)}/${Math.round(reading.memoryTotal / GB)}G`} level={tick.levels.memory}>
        <Trace
          readings={readings}
          of={share}
          level={tick.levels.memory}
          lines={[
            { at: lines.slowed, tone: 'amber' },
            { at: lines.killed, tone: 'red' },
          ]}
        />
      </Stat>
      <Stat label="Disk" value={`${Math.round(reading.disk * 100)}%`} level={tick.levels.disk}>
        <Trace readings={readings} of={(item) => item.disk} level={tick.levels.disk} lines={[{ at: 0.9, tone: 'red' }]} />
      </Stat>
    </div>
  )
}

function Stat({ label, value, level, children }: { label: string; value: string; level: Level; children: ReactNode }) {
  return (
    <div className="machine-stat" data-level={level}>
      <div className="machine-stat-top">
        <span className="machine-stat-label">{label}</span>
        <span className="machine-stat-value">{value}</span>
      </div>
      {children}
    </div>
  )
}

const TRACE_W = 200
const TRACE_H = 26

/** Where a share sits up the trace, leaving a pixel at the top and bottom so the line is never cut in half. */
const heightOf = (share: number) => TRACE_H - 1 - Math.min(1, Math.max(0, share)) * (TRACE_H - 2)

/**
 * The last two minutes of one resource, as one line drawn in one path, newest at the right. Dashed lines mark
 * where it is in trouble.
 */
export function Trace({
  readings,
  of,
  level,
  lines,
}: {
  readings: MachineReading[]
  of: (reading: MachineReading) => number
  level: Level
  lines: { at: number; tone: 'amber' | 'red' }[]
}) {
  const end = readings.at(-1)?.at ?? 0
  const x = (at: number) => (TRACE_W * (at - (end - TRACE_MS))) / TRACE_MS
  const d = readings.map((reading, index) => `${index ? 'L' : 'M'}${x(reading.at).toFixed(1)} ${heightOf(of(reading)).toFixed(1)}`).join('')
  return (
    <svg className="machine-trace" data-level={level} viewBox={`0 0 ${TRACE_W} ${TRACE_H}`} preserveAspectRatio="none" aria-hidden="true">
      {lines.map((line) => (
        <line key={line.tone} className={`machine-line ${line.tone}`} x1="0" x2={TRACE_W} y1={heightOf(line.at)} y2={heightOf(line.at)} />
      ))}
      {d ? <path className="machine-trace-line" d={d} /> : null}
    </svg>
  )
}

/** What a line is: an agent's harness, or a worktree. Docker's title says it already. */
function tagOf(session: MachineSession): string | null {
  return session.kind === 'agent' ? session.harness : session.kind === 'worktree' ? 'worktree' : null
}

function sessionName(session: MachineSession): string {
  return session.number === null ? session.title : `#${session.number} ${session.title}`
}

/** A session's line shows its memory in red when it holds the most on a machine that is short of room. */
export function heaviest(sessions: MachineSession[], state: MachineState): MachineSession | null {
  if (state !== 'busy' && state !== 'struggling') return null
  return sessions.reduce<MachineSession | null>((most, session) => ((session.memoryBytes ?? 0) > (most?.memoryBytes ?? 0) ? session : most), null)
}

/** What the fold says. An agent between turns is listed but is not running, so it counts only when nothing else is there. */
export function sessionCount(sessions: MachineSession[]): string {
  const paused = sessions.filter((session) => session.kind === 'agent' && session.status === 'other').length
  return paused === sessions.length ? `${paused} paused` : `${sessions.length - paused} running`
}

function SessionTitle({ session, onSession }: { session: MachineSession; onSession: (key: string) => void }) {
  const { id } = session
  const tag = tagOf(session)
  const text = (
    <>
      {session.title}
      {tag ? <span className="machine-session-harness"> · {tag}</span> : null}
    </>
  )
  if (id === null) return <span className="machine-session-title">{text}</span>
  return (
    <button type="button" className="machine-session-title" onClick={() => onSession(id)}>
      {text}
    </button>
  )
}

/** The fold under a machine's resources. Open until folded. An agent's line opens its session. */
export function Sessions({ sessions, state, onSession }: { sessions: MachineSession[]; state: MachineState; onSession: (key: string) => void }) {
  const [open, setOpen] = useState(true)
  if (sessions.length === 0) return <p className="machine-none">Nothing running</p>
  const red = heaviest(sessions, state)
  return (
    <>
      <button
        type="button"
        className="machine-fold"
        aria-expanded={open}
        onClick={() => {
          fold(!open)
          setOpen(!open)
        }}
      >
        <Icon name="fold" />
        {sessionCount(sessions)}
      </button>
      <Fold open={open}>
        <div className="machine-sessions">
          <div className="machine-session head">
            <span />
            <span />
            <span />
            <span className="machine-figure">Memory</span>
            <span className="machine-figure">CPU</span>
          </div>
          {sessions.map((session, index) => (
            <div key={session.id ?? `${session.number}:${session.title}:${index}`} className="machine-session">
              <span className="machine-session-dot" data-status={session.status} aria-hidden="true" />
              <span className="machine-session-number">{session.number === null ? '' : `#${session.number}`}</span>
              <SessionTitle session={session} onSession={onSession} />
              <span className="machine-figure" data-heaviest={session === red ? '' : undefined}>
                {session.memoryBytes === null ? '' : `${(session.memoryBytes / GB).toFixed(1)} GB`}
              </span>
              <span className="machine-figure">{session.cpu === null ? '' : `${Math.round(session.cpu * 100)}%`}</span>
            </div>
          ))}
        </div>
      </Fold>
    </>
  )
}
