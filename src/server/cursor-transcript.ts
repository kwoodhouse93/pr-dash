import { sessionActive } from '../shared/agents.ts'
import { cursorSessionStatus } from '../shared/cursor.ts'
import { endedAs, type Transcript, type TranscriptItem } from '../shared/transcript.ts'
import { AgentRefused } from './agent-provider.ts'
import {
  CURSOR_API,
  type CursorAgentResponse,
  type CursorMessage,
  type CursorRunResponse,
  cursorGet,
  cursorKey,
  cursorMessages,
  cursorPost,
  reaching,
} from './cursor.ts'

/** The most messages given at once. */
const MESSAGES = 100
/** Grok Build only gives a whole conversation, which takes seconds for a long one, so it is not read again within these. */
const GOING_MS = 10_000
const ENDED_MS = 60_000
/** How long one nobody looks at is kept. */
const KEPT_MS = 5 * 60_000

/** The conversations read lately, by agent, each with the run and status it was read at. */
const kept = new Map<string, { run: string; readAt: number; messages: CursorMessage[] }>()

const at = (agentId: string) => `${CURSOR_API}/${encodeURIComponent(agentId)}`

async function latestRun(apiKey: string, agentId: string): Promise<CursorRunResponse> {
  const { latestRunId } = await cursorGet<CursorAgentResponse>(apiKey, at(agentId))
  return latestRunId ? cursorGet<CursorRunResponse>(apiKey, `${at(agentId)}/runs/${encodeURIComponent(latestRunId)}`) : {}
}

/** A stretch of a Grok Build agent's conversation: the newest, or the one before message `before`. It holds what was said, not what was run. */
export function cursorTranscript(agentId: string, before: number | null): Promise<Transcript> {
  return reaching(async () => {
    const apiKey = cursorKey()
    const known = kept.get(agentId)
    const [run, first] = await Promise.all([latestRun(apiKey, agentId), known ? null : cursorMessages(apiKey, agentId)])
    const status = cursorSessionStatus(run.status)
    const current = `${run.id}:${run.status}`
    let messages = first ?? known!.messages
    if (known && (known.run !== current || Date.now() - known.readAt > (sessionActive(status) ? GOING_MS : ENDED_MS))) {
      messages = await cursorMessages(apiKey, agentId)
    }
    if (messages !== known?.messages) {
      for (const [id, { readAt }] of kept) if (Date.now() - readAt > KEPT_MS) kept.delete(id)
      kept.set(agentId, { run: current, readAt: Date.now(), messages })
    }
    const end = before ?? messages.length
    const start = Math.max(0, end - MESSAGES)
    return {
      items: messages
        .slice(start, end)
        .flatMap(({ id, type, text }, index): TranscriptItem[] =>
          text?.trim() && (type === 'user_message' || type === 'assistant_message')
            ? [{ id: id ?? `${start + index}`, at: start + index, type: type === 'user_message' ? 'user' : 'agent', text, cut: false }]
            : [],
        ),
      earlier: start || null,
      ended: endedAs(status),
      waiting: false,
      asks: null,
    }
  })
}

/** Sends an agent a message: read between its steps while it is at work, and otherwise its next run. */
export function messageCursor(agentId: string, text: string): Promise<void> {
  return reaching(async () => {
    const apiKey = cursorKey()
    const send = (body: object) => cursorPost(apiKey, `${at(agentId)}/runs`, { prompt: { text }, ...body })
    try {
      await send({ delivery: 'steer' }).catch((error: unknown) => {
        // Not every account can write to an agent at work. Nothing was sent, so it goes as an ordinary next message.
        if (error instanceof AgentRefused && error.code === 'feature_unavailable') return send({})
        throw error
      })
    } finally {
      // Sent or not, the next read is of the conversation as it is now.
      kept.delete(agentId)
    }
  })
}

/** Stops an agent's latest run. One that has already ended is left as it is. */
export function stopCursor(agentId: string): Promise<void> {
  return reaching(async () => {
    const apiKey = cursorKey()
    const { latestRunId } = await cursorGet<CursorAgentResponse>(apiKey, at(agentId))
    if (!latestRunId) return
    try {
      await cursorPost(apiKey, `${at(agentId)}/runs/${encodeURIComponent(latestRunId)}/cancel`)
    } catch (error) {
      if (!(error instanceof AgentRefused) || error.code !== 'run_not_cancellable') throw error
    }
  })
}
