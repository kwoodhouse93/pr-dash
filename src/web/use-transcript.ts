import { useEffect, useRef, useState } from 'react'
import { joinTranscript, type Transcript } from '../shared/transcript.ts'
import { api } from './api.ts'
import { hearing } from './changes.ts'

/** How often a conversation is read again while its session is going, and once it is not. */
const GOING_MS = 3000
const QUIET_MS = 20_000
/** A read can hold as few as thirty entries, which may be one turn's steps. Shorter than this, the stretch before is read as well. */
const FEW_ITEMS = 40

export type Conversation = {
  transcript: Transcript | null
  error: string | null
  /** Reads what came before, or null when there is nothing or it is being read. */
  readEarlier: (() => void) | null
}

/** A T3 Code thread's conversation, read again while it is on screen. Null reads nothing. */
export function useTranscript(thread: { threadId: string; environmentId: string | null } | null, going: boolean): Conversation {
  const [transcript, setTranscript] = useState<Transcript | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [readingEarlier, setReadingEarlier] = useState(false)
  const mounted = useRef(true)
  const threadId = thread?.threadId ?? null
  const environmentId = thread?.environmentId ?? null

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (threadId === null) return
    let stopped = false
    let timer = 0
    const read = async () => {
      window.clearTimeout(timer)
      if (hearing()) {
        try {
          const newest = await api.agentSession(threadId, environmentId)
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
      timer = window.setTimeout(() => void read(), going ? GOING_MS : QUIET_MS)
    }
    const onVisibility = () => void read()
    void read()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [threadId, environmentId, going])

  const earlier = transcript?.earlier ?? null
  async function readEarlier() {
    if (threadId === null || earlier === null) return
    setReadingEarlier(true)
    try {
      const before = await api.agentSession(threadId, environmentId, earlier)
      if (!mounted.current) return
      // A newer read may have dropped what this was to go before.
      setTranscript((known) => (known?.earlier === earlier ? { ...known, items: [...before.items, ...known.items], earlier: before.earlier } : known))
    } catch (caught) {
      if (mounted.current) setError(messageOf(caught))
    } finally {
      if (mounted.current) setReadingEarlier(false)
    }
  }
  const few = transcript !== null && transcript.items.length < FEW_ITEMS
  useEffect(() => {
    if (few && earlier !== null) void readEarlier()
  }, [few, earlier])

  return { transcript, error, readEarlier: earlier === null || readingEarlier ? null : () => void readEarlier() }
}

const messageOf = (caught: unknown) => (caught instanceof Error ? caught.message : 'Could not read the conversation')
