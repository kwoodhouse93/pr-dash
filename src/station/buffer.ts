import type { Sample } from '../shared/machines.ts'

/** How far back a station remembers: long enough for PR Dash to draw a trace when it opens. */
export const BUFFER_MS = 15 * 60_000

export type SampleBuffer = {
  push(sample: Sample): void
  /** Samples taken after `ms`, oldest first. */
  since(ms: number): Sample[]
  latest(): Sample | null
}

/** The last 15 minutes of samples. Old ones fall off the front as new ones arrive, so it never grows past a window's worth. */
export function createBuffer(windowMs = BUFFER_MS): SampleBuffer {
  const samples: Sample[] = []
  return {
    push(sample) {
      samples.push(sample)
      const cutoff = sample.at - windowMs
      const stale = samples.findIndex((kept) => kept.at > cutoff)
      samples.splice(0, stale === -1 ? samples.length : stale)
    },
    since(ms) {
      // Readers ask for the newest few, so look from the end.
      let start = samples.length
      while (start > 0 && samples[start - 1].at > ms) start -= 1
      return samples.slice(start)
    },
    latest: () => samples.at(-1) ?? null,
  }
}
