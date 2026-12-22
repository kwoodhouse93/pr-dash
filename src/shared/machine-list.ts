import type { MachineManifest, PowerState } from './machines.ts'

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
  /** Shown in the Machines popover. */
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
