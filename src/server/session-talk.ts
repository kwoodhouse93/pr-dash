import { providerLabel } from '../shared/agents.ts'
import type { SessionRef, Transcript } from '../shared/transcript.ts'
import { AgentUnavailable } from './agent-provider.ts'
import { cursorTranscript, messageCursor, stopCursor } from './cursor-transcript.ts'
import { Refused } from './errors.ts'
import { inspectTranscript, messageInspect, stopInspect } from './inspect-transcript.ts'
import { messageT3, stopT3, t3Transcript } from './t3-transcript.ts'

/** The newest stretch of a session's conversation, or the one before `before`, which is what an earlier read gave. */
export async function readTalk({ provider, ...thread }: SessionRef, before: string | null): Promise<Transcript> {
  if (provider === 'inspect') return inspectTranscript(thread.threadId, before)
  if (before !== null && !/^\d+$/.test(before)) throw new Refused('That is not a place in a conversation.')
  const place = before === null ? null : Number(before)
  return provider === 'cursor' ? cursorTranscript(thread.threadId, place) : t3Transcript({ ...thread, before: place })
}

/** Only T3 Code knows a message it has had by its `sendId`. The others take a second try as a second message. */
export async function sendTalk({ provider, ...thread }: SessionRef, text: string, sendId: string): Promise<void> {
  if (provider === 't3') return messageT3(thread, text, sendId)
  try {
    await (provider === 'inspect' ? messageInspect : messageCursor)(thread.threadId, text)
  } catch (error) {
    if (!(error instanceof AgentUnavailable) || error.health.state !== 'unreachable') throw error
    throw new Refused(`${providerLabel(provider)} did not confirm the message, so it may have arrived. Check the conversation before you send it again.`, 503)
  }
}

export async function stopTalk({ provider, ...thread }: SessionRef): Promise<void> {
  if (provider === 't3') return stopT3(thread)
  await (provider === 'inspect' ? stopInspect : stopCursor)(thread.threadId)
}
