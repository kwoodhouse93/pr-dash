import { type Answers, type Asked, T3_ACCESS, type Transcript, type TranscriptItem } from '../shared/transcript.ts'
import { stepKind, t3Doing, type T3ActivityItem } from './agent-activity.ts'
import { Refused } from './errors.ts'
import { T3ToolError, t3Tool } from './t3-mcp.ts'

type Tool = <T>(name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<T>
type Item = T3ActivityItem & { itemId: string; position: number; textTruncated?: boolean }
type Thread = { environmentId: string | null; threadId: string }
type Shown = {
  thread?: { status?: string; pendingRequestCount?: number; pendingQuestionRequestIds?: string[] }
  items?: (T3ActivityItem & { itemId?: string; textTruncated?: boolean })[]
}

/** The most T3 Code gives in one read. */
const ITEMS = 100
const MESSAGE_CHARS = 20_000
/** Enough of a tool call to say what it did. Its output is not wanted. */
const STEP_CHARS = 400
const TIMEOUT_MS = 20_000

const ENDED: Record<string, Transcript['ended']> = {
  completed: 'finished',
  idle: 'finished',
  failed: 'failed',
  interrupted: 'cancelled',
  cancelled: 'cancelled',
  rolled_back: 'cancelled',
}

/** How many reads one answer may take. T3 Code also stops a read at a size, which is often about thirty entries. */
const EARLIER_READS = 4
const MESSAGE_READS = 6

/** A stretch of a T3 Code thread's conversation: the newest, or the one before `before`. */
export async function t3Transcript({ before, ...thread }: Thread & { before: number | null }, tool: Tool = t3Tool): Promise<Transcript> {
  const look = (args: Record<string, unknown>) => tool<Shown>('t3_thread_read', { ...at(thread), limit: ITEMS, ...args }, TIMEOUT_MS)

  // The newest is read over and over, so it is one read. Going back is asked for, so it goes further.
  let items: Item[] = []
  let from = before
  let state: Shown['thread']
  for (let reads = 0; reads < (before === null ? 1 : EARLIER_READS) && from !== 0; reads++) {
    const page = await look({ view: 'activity', maxCharsPerItem: STEP_CHARS, ...(from === null ? {} : { beforePosition: from }) })
    state = page.thread
    const found = placed(page)
    if (found.length === 0) {
      from = 0
      break
    }
    items = [...found, ...items]
    from = found[0]!.position
  }

  // Everything is read short, so that tool output is not sent for nothing. Messages that were cut are then read in full.
  const full = new Map<string, Item>()
  const cut = items.filter((item) => isMessage(item) && item.textTruncated)
  let next: Item | undefined = cut[0]
  for (let reads = 0; next && reads < MESSAGE_READS; reads++) {
    const found = placed(await look({ view: 'messages', maxCharsPerItem: MESSAGE_CHARS, afterPosition: next.position - 1 }))
    for (const item of found) full.set(item.itemId, item)
    const reached = found.at(-1)?.position ?? Infinity
    next = cut.find((item) => item.position > reached)
  }
  // Its status can still be running while it waits on a question.
  const requestId = before === null ? state?.pendingQuestionRequestIds?.[0] : undefined
  return {
    items: items.flatMap((item): TranscriptItem[] => {
      const place = { id: item.itemId, at: item.position }
      if (isMessage(item)) {
        const { text, textTruncated } = full.get(item.itemId) ?? item
        return text?.trim() ? [{ ...place, type: item.type === 'user_message' ? 'user' : 'agent', text, cut: textTruncated === true }] : []
      }
      const doing = item.type === 'reasoning' ? null : t3Doing(item)
      return doing ? [{ ...place, type: 'step', kind: stepKind(item), text: doing }] : []
    }),
    earlier: from || null,
    ended: ENDED[state?.status ?? ''] ?? null,
    waiting: state?.status === 'waiting' || (state?.pendingRequestCount ?? 0) > 0,
    // The conversation is worth showing even when its question cannot be read.
    asks: requestId ? await asked(thread, requestId, tool).catch(() => null) : null,
  }
}

async function asked(thread: Thread, requestId: string, tool: Tool): Promise<Asked | null> {
  const { questions = [] } = await tool<Partial<Asked>>('t3_pending_request', { ...at(thread), action: 'read', requestId }, TIMEOUT_MS)
  return questions.length > 0 ? { requestId, questions } : null
}

export async function answerT3(thread: Thread, requestId: string, answers: Answers, tool: Tool = t3Tool): Promise<void> {
  await write(tool, 't3_pending_request', { ...at(thread), action: 'respond', requestId, answers })
}

/** Sends a thread a message: read between its steps while it is at work, and otherwise its next turn. `sendId` keeps a second try from sending it twice. */
export async function messageT3(thread: Thread, message: string, sendId: string, tool: Tool = t3Tool): Promise<void> {
  await write(tool, 't3_thread_send', { ...at(thread), message, mode: 'auto', clientRequestId: sendId })
}

/** Stops what a thread is doing, and the agents it started with it. One with nothing going is left as it is. */
export async function stopT3(thread: Thread, tool: Tool = t3Tool): Promise<void> {
  await write(tool, 't3_thread_interrupt', { ...at(thread), stop: true })
}

/** T3 Code takes nothing for a thread that has more access than PR Dash was given when it was connected. */
async function write(tool: Tool, name: string, args: Record<string, unknown>): Promise<void> {
  try {
    await tool(name, args, TIMEOUT_MS)
  } catch (error) {
    if (!(error instanceof T3ToolError) || error.code !== 'runtime_mode_escalation_denied') throw error
    if (error.message.includes('environment link')) {
      throw new Refused('T3 Code’s link to that machine allows less access than this session has. Link it again in T3 Code with more access.', 403)
    }
    throw new Refused(
      'This session has more access than PR Dash was given in T3 Code. Connect again under Agents in Settings, and pick Full access on T3 Code’s page.',
      403,
      T3_ACCESS,
    )
  }
}

const at = ({ environmentId, threadId }: Thread) => ({ ...(environmentId ? { environmentId } : {}), threadId })

/** The entries of a read, oldest first. */
const placed = ({ items = [] }: Shown): Item[] =>
  items.filter((item): item is Item => Boolean(item.itemId) && typeof item.position === 'number').sort((a, b) => a.position - b.position)

const isMessage = (item: Item) => item.type === 'user_message' || item.type === 'assistant_message'
