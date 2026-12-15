import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ChangeTags } from '../shared/changes.ts'

/** How often the tags are looked at while a page is open. */
export const FEED_MS = 250
/** Something is sent at least this often, so nothing between here and the page takes a quiet connection for a dead one. */
const QUIET_MS = 25_000

/**
 * Answers a page with a stream that says when what it shows has changed. It says that something changed, not what:
 * the page reads that the usual way, and is sent only the difference. `now` is called often, so it has to be cheap
 * when nothing has changed.
 */
export function createChangeFeed(now: () => ChangeTags): (c: Context) => Response {
  const watchers = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined
  let seen = ''

  function look() {
    const next = JSON.stringify(now())
    if (next === seen) return
    seen = next
    for (const watcher of watchers) watcher()
  }

  function watch(watcher: () => void): () => void {
    watchers.add(watcher)
    timer ??= setInterval(look, FEED_MS)
    return () => {
      watchers.delete(watcher)
      if (watchers.size > 0) return
      clearInterval(timer)
      timer = undefined
    }
  }

  return (c) =>
    streamSSE(c, async (stream) => {
      let wake = () => {}
      const stop = watch(() => wake())
      stream.onAbort(() => {
        stop()
        wake()
      })
      let told = ''
      while (!stream.aborted) {
        // Waiting starts before the look, so a change while the last one is being sent is not missed.
        const changed = new Promise<void>((resolve) => {
          wake = resolve
        })
        const tags = JSON.stringify(now())
        if (tags === told) await stream.write(': quiet\n\n')
        else await stream.writeSSE({ data: tags })
        told = tags
        const quiet = setTimeout(() => wake(), QUIET_MS)
        await changed
        clearTimeout(quiet)
      }
    })
}
