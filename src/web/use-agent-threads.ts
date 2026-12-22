import { useEffect, useRef, useState } from 'react'
import { type AgentThreads, NO_THREADS } from '../shared/agent-threads.ts'
import { LOCAL_ENVIRONMENT } from '../shared/agents.ts'
import { api } from './api.ts'
import { hearing } from './changes.ts'

/** How often the threads are read: with the Agents page open, elsewhere for the button's count, and while T3 Code is still being asked. */
const SHOWN_MS = 10_000
const ELSEWHERE_MS = 30_000
const UNREAD_MS = 2_000

/** An answer, with the threads already known in each environment that has not answered yet. */
export function keepUnread(before: AgentThreads, next: AgentThreads): AgentThreads {
  const unread = new Set(next.unread)
  if (unread.size === 0) return next
  const environmentOf = (thread: AgentThreads['threads'][number]) => thread.environmentId ?? LOCAL_ENVIRONMENT
  return {
    ...next,
    threads: [...next.threads.filter((thread) => !unread.has(environmentOf(thread))), ...before.threads.filter((thread) => unread.has(environmentOf(thread)))],
  }
}

/** The threads going in T3 Code, read while the tab is in view. `shown` is whether the Agents page is open. */
export function useAgentThreads(shown: boolean): AgentThreads {
  const [threads, setThreads] = useState(NO_THREADS)
  const last = useRef(NO_THREADS)
  useEffect(() => {
    let timer = 0
    let stopped = false
    const read = async () => {
      window.clearTimeout(timer)
      if (!hearing()) return
      let wait = shown ? SHOWN_MS : ELSEWHERE_MS
      try {
        const answer = await api.agentThreads()
        if (stopped) return
        const next = keepUnread(last.current, answer)
        // The same answer is not a change, so nothing is drawn again for it.
        if (JSON.stringify(next) !== JSON.stringify(last.current)) {
          last.current = next
          setThreads(next)
        }
        if (answer.unread.length > 0) wait = UNREAD_MS
      } catch {
        // What is shown stands until the next read.
      }
      if (stopped) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void read(), wait)
    }
    const onVisibility = () => void read()
    void read()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [shown])
  return threads
}
