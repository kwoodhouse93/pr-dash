/**
 * The last good read of the release trains, kept in a file beside the dashboard's database so a page has something to
 * show while GitHub is read again. It can be deleted at any time. It is not in the database because it is written
 * every time the trains are read, and a write there has every open page read its lists again.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { TrainsSnapshot } from '../shared/trains.ts'

export type KeptTrains = {
  /** What was last written, or null when there is nothing or it cannot be read. */
  read(): TrainsSnapshot | null
  write(trains: TrainsSnapshot): void
}

export function keepTrains(file: string): KeptTrains {
  return {
    read() {
      try {
        const kept = JSON.parse(readFileSync(file, 'utf8')) as TrainsSnapshot | null
        return kept && Array.isArray(kept.lines) && Array.isArray(kept.shipping) ? kept : null
      } catch {
        return null
      }
    },
    write(trains) {
      try {
        mkdirSync(path.dirname(file), { recursive: true })
        // Written aside and moved into place, so stopping halfway leaves the last one whole.
        writeFileSync(`${file}.tmp`, JSON.stringify(trains))
        renameSync(`${file}.tmp`, file)
      } catch (error) {
        // Only the next first look is slower for it.
        console.error('trains: the last read could not be kept', error)
      }
    },
  }
}
