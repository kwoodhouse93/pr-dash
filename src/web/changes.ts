import type { ChangeTags } from '../shared/changes.ts'
import { holdLock, wantsDesktop } from './notifications.ts'

/** How often things are read while the server cannot say when they change, such as while it restarts, and how soon after a read that failed. */
const UNTOLD_MS = 4_000

type Kind = keyof ChangeTags
type Reader = { kind: Kind; read: () => void }

const readers = new Set<Reader>()
let source: EventSource | null = null
let timer = 0
let last: Partial<ChangeTags> = {}

/** Held by the one tab that listens while out of view, so any number of them use one connection. */
const BEHIND = 'pr-dash:behind'
/** Set while this tab is out of view and listening, or waiting for its turn to. */
let behind: AbortController | null = null
let listeningBehind = false

const inView = () => document.visibilityState === 'visible'

/** Whether this tab should keep itself current: it is in view, or is the one that listens for desktop notifications. */
export const hearing = () => inView() || listeningBehind

function listenBehind() {
  if (behind || !wantsDesktop() || !navigator.locks) return
  behind = new AbortController()
  holdLock(BEHIND, 'exclusive', behind.signal, () => {
    listeningBehind = true
    connect()
  })
}

function stopBehind() {
  behind?.abort()
  behind = null
  listeningBehind = false
}

function tell(kinds: Kind[]) {
  for (const reader of readers) if (kinds.includes(reader.kind)) reader.read()
}

function connect() {
  const opened = new EventSource('/api/changes')
  source = opened
  opened.onmessage = (event: MessageEvent<string>) => {
    if (source !== opened) return
    const tags = JSON.parse(event.data) as ChangeTags
    const changed = (Object.keys(tags) as Kind[]).filter((kind) => tags[kind] !== last[kind])
    last = tags
    tell(changed)
  }
}

function disconnect() {
  source?.close()
  source = null
}

function check() {
  if (!hearing() || source?.readyState === EventSource.OPEN) return
  // An EventSource tries again by itself after a dropped connection, but not after an answer that was an error.
  if (!source || source.readyState === EventSource.CLOSED) connect()
  tell(['snapshot', 'queue'])
}

// A browser allows six connections to one address, so a tab that is out of view gives its one up,
// other than the one that listens for desktop notifications.
function onVisibility() {
  if (inView()) {
    stopBehind()
    check()
  } else {
    disconnect()
    listenBehind()
  }
}

/**
 * Calls `read` whenever the server says `kind` has changed, while the page is in view or listening for desktop notifications. A read that is asked for while
 * one is under way runs after it, once, so a burst of changes is not a burst of reads.
 */
export function onChange(kind: Kind, read: () => Promise<unknown>): () => void {
  let reading = false
  let again = false
  let stopped = false
  const run = async () => {
    if (stopped) return
    if (reading) {
      again = true
      return
    }
    reading = true
    do {
      again = false
      await read().catch(() => {
        // Nothing says so again until the next change, so it is not left at that.
        if (!stopped) window.setTimeout(reader.read, UNTOLD_MS)
      })
    } while (again && !stopped)
    reading = false
  }
  const reader: Reader = { kind, read: () => void run() }
  if (readers.size === 0) {
    document.addEventListener('visibilitychange', onVisibility)
    timer = window.setInterval(check, UNTOLD_MS)
    if (inView()) connect()
    else listenBehind()
  }
  readers.add(reader)
  return () => {
    stopped = true
    readers.delete(reader)
    if (readers.size > 0) return
    document.removeEventListener('visibilitychange', onVisibility)
    window.clearInterval(timer)
    stopBehind()
    disconnect()
    last = {}
  }
}
