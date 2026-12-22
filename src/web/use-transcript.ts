import { useEffect, useMemo, useRef, useState } from 'react'
import { joinTranscript, type SessionRef, type Transcript } from '../shared/transcript.ts'
import { api } from './api.ts'
import { hearing } from './changes.ts'

/** How often a conversation is read again while its session is going, and once it is not. */
const GOING_MS = 3000
const QUIET_MS = 20_000
/** How long after something was sent the session is taken to be starting on it. */
const SENT_MS = 30_000
/** A read can hold as few as thirty entries, which may be one turn's steps. Shorter than this, the stretch before is read as well. */
const FEW_ITEMS = 40

export type Conversation = {
  transcript: Transcript | null
  error: string | null
  /** Reads what came before, or null when there is nothing or it is being read. */
  readEarlier: (() => void) | null
  /** Reads it again now, and often for a while, as after something was sent. */
  refresh: () => void
}

/** A session's conversation, read again while it is on screen. Null reads nothing. */
export function useTranscript(thread: SessionRef | null, going: boolean): Conversation {
  const [transcript, setTranscript] = useState<Transcript | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [readingEarlier, setReadingEarlier] = useState(false)
  const mounted = useRef(true)
  const again = useRef<() => void>(() => undefined)
  const sentAt = useRef(-Infinity)
  const alive = going || transcript?.ended === null
  // The page names it afresh each time it is drawn, so it is held for as long as it is the same one.
  const { provider, threadId, environmentId = null } = thread ?? {}
  const session = useMemo(() => (provider && threadId ? { provider, threadId, environmentId } : null), [provider, threadId, environmentId])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!session) return
    let stopped = false
    let timer = 0
    const read = async () => {
      window.clearTimeout(timer)
      if (hearing()) {
        try {
          const newest = await api.agentSession(session)
          if (stopped) return
          setTranscript((known) => {
            const next = joinTranscript(known, newest)
            // The same answer is not a change, so nothing is drawn again for it.
            return JSON.stringify(next) === JSON.stringify(known) ? known : next
          })
          setError(null)
        } catch (caught) {
          if (stopped) return
          setError(messageOf(caught))
        }
      }
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void read(), alive || Date.now() - sentAt.current < SENT_MS ? GOING_MS : QUIET_MS)
    }
    again.current = () => void read()
    const onVisibility = () => void read()
    void read()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [session, alive])

  const earlier = transcript?.earlier ?? null
  async function readEarlier() {
    if (!session || earlier === null) return
    setReadingEarlier(true)
    try {
      const before = await api.agentSession(session, earlier)
      if (!mounted.current) return
      // A newer read may have dropped what this was to go before.
      setTranscript((known) => (known?.earlier === earlier ? { ...known, items: [...before.items, ...known.items], earlier: before.earlier } : known))
    } catch (caught) {
      if (mounted.current) setError(messageOf(caught))
    } finally {
      if (mounted.current) setReadingEarlier(false)
    }
  }
  const refresh = () => {
    sentAt.current = Date.now()
    again.current()
  }

  const few = transcript !== null && transcript.items.length < FEW_ITEMS
  useEffect(() => {
    if (few && earlier !== null) void readEarlier()
  }, [few, earlier])

  return { transcript, error, readEarlier: earlier === null || readingEarlier ? null : () => void readEarlier(), refresh }
}

const messageOf = (caught: unknown) => (caught instanceof Error ? caught.message : 'Could not read the conversation')
