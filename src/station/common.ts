import { statfsSync } from 'node:fs'
import type { DiskSample, Sample } from '../shared/machines.ts'

/** One platform's way of measuring. It keeps the last tick's counters, so each sample's rates cover the time since. */
export type PlatformSampler = { sample(at: number): Promise<Sample> }

/** A share from 0 to 1. A counter that went backwards, or no time passing, gives 0. */
export function share(part: number, whole: number): number {
  if (!(whole > 0) || !(part > 0)) return 0
  return Math.min(1, part / whole)
}

/** A counter's rate since the last tick: 0 on the first tick, and when the counter was reset. */
export function perSecond(now: number, before: number | undefined, seconds: number): number {
  if (before === undefined || seconds <= 0 || now < before) return 0
  return (now - before) / seconds
}

/**
 * Space and inodes on each mount. Blocks kept back for root are left out of the total, as `df` does, since
 * the agents cannot use them: a disk is full for them before every block is. A mount that cannot be read,
 * such as a data disk not attached yet, is left out.
 *
 * On a Mac, `/` is a small sealed system volume sharing its disk with the volume that holds everyone's files,
 * so its own blocks say little. `shared` counts everything not free on the disk as used instead.
 */
export function readDisks(mounts: string[], shared = false): DiskSample[] {
  const disks: DiskSample[] = []
  for (const mount of mounts) {
    try {
      const { bsize, blocks, bfree, bavail, files, ffree } = statfsSync(mount)
      const used = (shared ? blocks - bavail : blocks - bfree) * bsize
      disks.push({ mount, usedBytes: used, totalBytes: used + bavail * bsize, inodes: files > 0 ? (files - ffree) / files : null })
    } catch {}
  }
  return disks
}
