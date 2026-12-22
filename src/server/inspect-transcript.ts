import { endedAs, type Transcript, type TranscriptItem } from '../shared/transcript.ts'
import { toolDoing, toolKind } from './agent-activity.ts'
import { inspect, type InspectMessage, type InspectSession, inspectStatus, toolInput } from './inspect.ts'

/** How many of your messages, each with everything the agent did about it, are read at once. The newest are read over and over. */
const NEWEST_TURNS = 3
const EARLIER_TURNS = 10

type Page = { data: InspectMessage[]; meta?: { next_cursor?: string | null; has_next_page?: boolean } }

const at = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`

/** A stretch of an Inspect session's conversation: the newest, or the one before `before`, which is Inspect's own mark. */
export async function inspectTranscript(sessionId: string, before: string | null): Promise<Transcript> {
  const query = new URLSearchParams({ limit: String(before === null ? NEWEST_TURNS : EARLIER_TURNS), ...(before === null ? {} : { after: before }) })
  const [{ data: session }, { data: messages, meta }] = await Promise.all([
    inspect<{ data: InspectSession }>(at(sessionId)),
    inspect<Page>(`${at(sessionId)}/messages?${query}`),
  ])
  return {
    items: inspectItems(messages),
    earlier: meta?.has_next_page ? (meta.next_cursor ?? null) : null,
    ended: endedAs(inspectStatus(session)),
    waiting: false,
    // Inspect has no way to ask its user for an answer but in a message.
    asks: null,
  }
}

/** Inspect numbers nothing, so an entry's place is worked out from when its message was made, which is the same in every read. */
export function inspectItems(messages: InspectMessage[]): TranscriptItem[] {
  let last = 0
  return messages.flatMap((message) =>
    message.parts.flatMap((part, index): TranscriptItem[] => {
      last = Math.max(last + 1, Date.parse(message.created_at ?? '') * 1000 + index || 0)
      const place = { id: `${message.id}-${index}`, at: last }
      if (part.type === 'tool_call') {
        const text = toolDoing(part.name, toolInput(part))
        return text ? [{ ...place, type: 'step', kind: toolKind(part.name), text }] : []
      }
      // Inspect writes some messages itself in the user's place, such as a note that checks failed.
      if (part.type !== 'text' || !part.text.trim() || message.synthetic) return []
      return [{ ...place, type: message.role === 'user' ? 'user' : 'agent', text: part.text, cut: false }]
    }),
  )
}

/** Sends a session a message. One at work reads it straight away, and a finished one starts again. */
export async function messageInspect(sessionId: string, prompt: string): Promise<void> {
  await inspect(`${at(sessionId)}/prompt`, { prompt })
}

/** Stops what a session is doing. Inspect leaves one with nothing going as it is. */
export async function stopInspect(sessionId: string): Promise<void> {
  await inspect(`${at(sessionId)}/stop`, undefined, 'POST')
}
