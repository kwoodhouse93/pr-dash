import type { Level, MachineManifest, MachineState, PowerState, WorktreeUsage } from './machines.ts'

/** The id of the machine PR Dash itself runs on. Every other machine's id is its name. */
export const HOST_MACHINE_ID = 'local'

/** A machine as the API lists it. Times are milliseconds since the epoch. */
export type MachineListing = {
  id: string
  name: string
  kind: string
  /** PR Dash runs here. It is always listed, cannot be removed, and is never started or stopped from here. */
  host: boolean
  manifest: MachineManifest | null
  stationUrl: string | null
  /** Shown on the Machines page and in the status bar. */
  shown: boolean
  /** Raise an alert when it is struggling. */
  alert: boolean
  /** Null until its wake URL has answered, and always for a machine without one. */
  power: PowerState | null
  powerCheckedAt: number | null
  /** When PR Dash last started it, or saw it go from stopped to running. */
  startedAt: number | null
  manifestReadAt: number | null
}

/** A devbox on the tailnet that could be added. */
export type MachineSuggestion = { name: string; online: boolean }

export type MachinePowerAction = 'start' | 'stop'

/** One second of a machine, cut down to what the Machines page draws. `cpu` and `disk` are shares; `disk` is the fullest. */
export type MachineReading = { at: number; cpu: number; memoryUsed: number; memoryTotal: number; disk: number }

/** A machine as `/api/machines/stream` says it is, once a second. */
export type MachineTick = {
  id: string
  state: MachineState
  level: Level
  /** How each resource the page draws is coping, which colours its trace. */
  levels: { cpu: Level; memory: Level; disk: Level }
  /** Null while nothing current is known: it is stopped, starting or not answering. */
  reading: MachineReading | null
  /** What it has cost since midnight, where its manifest gives a price. */
  cost: { today: number; currency: string } | null
  /** Sent on the first tick and whenever they change. */
  worktrees?: WorktreeUsage[]
  /** What is running there, most memory first. Sent on the first tick and whenever it changes. */
  sessions?: MachineSession[]
}

/** A machine's last two minutes, sent when the stream opens, oldest first. */
export type MachineHistory = { id: string; readings: MachineReading[] }

/**
 * One line in what runs on a machine: an agent session, a worktree its station reports, or Docker. Sessions are the
 * ones PR Dash started and every thread going in a T3 Code it can reach. The worktree a session works in is folded
 * into its line.
 */
export type MachineSession = {
  /** Its `sessionKey`. Null for a worktree and for Docker. */
  id: string | null
  kind: 'agent' | 'worktree' | 'docker'
  /** Working is an agent at it; waiting is an agent waiting for you; other is an agent between turns, or anything else using the machine. */
  status: 'working' | 'waiting' | 'other'
  number: number | null
  title: string
  /** The harness running it, such as `T3 Code`. Null for a worktree no agent session is known in. */
  harness: string | null
  /** Null when the station reports nothing for it. */
  memoryBytes: number | null
  cpu: number | null
}
