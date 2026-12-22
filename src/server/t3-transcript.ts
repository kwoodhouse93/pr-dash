import type { Transcript, TranscriptItem } from '../shared/transcript.ts'
import { stepKind, t3Doing, type T3ActivityItem } from './agent-activity.ts'
import { t3Tool } from './t3-mcp.ts'

type Tool = <T>(name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<T>
type Item = T3ActivityItem & { itemId: string; position: number; textTruncated?: boolean }
type Shown = { thread?: { status?: string }; items?: (T3ActivityItem & { itemId?: string; textTruncated?: boolean })[] }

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
export async function t3Transcript(
  { environmentId, threadId, before }: { environmentId: string | null; threadId: string; before: number | null },
  tool: Tool = t3Tool,
): Promise<Transcript> {
  const look = (args: Record<string, unknown>) =>
    tool<Shown>('t3_thread_read', { ...(environmentId ? { environmentId } : {}), threadId, limit: ITEMS, ...args }, TIMEOUT_MS)

  // The newest is read over and over, so it is one read. Going back is asked for, so it goes further.
  let items: Item[] = []
  let from = before
  let status: string | undefined
  for (let reads = 0; reads < (before === null ? 1 : EARLIER_READS) && from !== 0; reads++) {
    const page = await look({ view: 'activity', maxCharsPerItem: STEP_CHARS, ...(from === null ? {} : { beforePosition: from }) })
    status = page.thread?.status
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
    ended: ENDED[status ?? ''] ?? null,
  }
}

/** The entries of a read, oldest first. */
const placed = ({ items = [] }: Shown): Item[] =>
  items.filter((item): item is Item => Boolean(item.itemId) && typeof item.position === 'number').sort((a, b) => a.position - b.position)

const isMessage = (item: Item) => item.type === 'user_message' || item.type === 'assistant_message'
