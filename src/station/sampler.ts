import type { Sample } from '../shared/machines.ts'
import { createDarwinSampler } from './darwin.ts'
import { createLinuxSampler } from './linux.ts'

export type SamplerOptions = {
  /** Mount points to measure, such as `['/', '/data']`. */
  disks: string[]
  /** The agents' cgroup under /sys/fs/cgroup, such as `agents.slice`. Linux only. */
  agentsCgroup: string | null
  now?: () => number
}

export type Sampler = { sample(): Promise<Sample> }

/**
 * Measures this machine. Rates (CPU, disk work) cover the time since the last call, so the first sample's
 * are 0. Linux gets the full set; anything else is measured as a Mac is, which on another system leaves
 * what it cannot read empty rather than failing.
 */
export function createSampler(options: SamplerOptions): Sampler {
  const now = options.now ?? Date.now
  const platform = process.platform === 'linux' ? createLinuxSampler(options) : createDarwinSampler(options)
  return { sample: () => platform.sample(now()) }
}
