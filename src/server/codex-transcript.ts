/**
 * The conversation of a Codex session on this machine, read from the server that every Codex terminal here shares, and
 * what is sent to it. Nothing here joins the session, so its approvals stay with its terminal.
 */
import type { StepKind, Transcript, TranscriptItem } from '../shared/transcript.ts'
import { type AskCodex, codexSocket } from '../station/codex-sessions.ts'
import { CallRefused, callOverSocket } from '../station/socket-rpc.ts'
import { toolDoing, toolKind } from './agent-activity.ts'
import { Refused } from './errors.ts'

const TIMEOUT_MS = 10_000
/** How many turns are read at once: your message with everything Codex did about it. The newest are read over and over. */
const NEWEST_TURNS = 3
const EARLIER_TURNS = 10

/** The parts of Codex's own types that are read here. */
export type CodexTurn = { id: string; status: 'completed' | 'interrupted' | 'failed' | 'inProgress'; items: CodexItem[] }
type CodexItem = {
  id: string
  type: string
  text?: string
  review?: string
  clientId?: string | null
  content?: unknown[]
  command?: string
  commandActions?: { type: string; name?: string; query?: string | null }[]
  changes?: { path: string }[]
  tool?: string
}
type Thread = { status?: { type: 'notLoaded' | 'idle' | 'systemError' | 'active'; activeFlags?: string[] } }
type Turns = { data: CodexTurn[]; nextCursor: string | null }
type Call = Parameters<Parameters<AskCodex>[0]>[0]

const askHere: AskCodex = (use) => callOverSocket(codexSocket(), TIMEOUT_MS, use)

/** Asks Codex's server, once it has been told who is asking. */
async function asking<T>(ask: AskCodex, use: (call: Call) => Promise<T>): Promise<T> {
  try {
    return await ask(async (call) => {
      await call('initialize', { clientInfo: { name: 'pr-dash', title: 'PR Dash', version: '1' }, capabilities: null })
      return use(call)
    })
  } catch (error) {
    // The socket outlives a server that stopped.
    if (['ECONNREFUSED', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Refused('Codex is not running on this machine.', 503)
    throw error
  }
}

const turnsOf = (call: Call, threadId: string, limit: number, cursor: string | null = null) =>
  call('thread/turns/list', { threadId, limit, cursor, itemsView: 'full' }) as Promise<Turns>

/** A stretch of a session's conversation: the newest, or the one before `before`, which is Codex's own mark. */
export function codexTranscript(threadId: string, before: string | null, ask: AskCodex = askHere): Promise<Transcript> {
  return asking(ask, async (call) => {
    const [{ thread }, { data, nextCursor }] = await Promise.all([
      call('thread/read', { threadId }) as Promise<{ thread: Thread }>,
      turnsOf(call, threadId, before === null ? NEWEST_TURNS : EARLIER_TURNS, before),
    ])
    const { type, activeFlags = [] } = thread.status ?? { type: 'notLoaded' }
    return {
      items: codexItems([...data].reverse()),
      earlier: nextCursor,
      ended: type === 'notLoaded' ? 'finished' : type === 'systemError' ? 'failed' : null,
      // Between turns it waits for a message, and in one for what its terminal asks.
      waiting: type === 'idle' || activeFlags.length > 0,
      asks: null,
    }
  })
}

/** Most entries have no time, so an entry's place is its turn's, whose id starts with when it was made, and then its own in the turn. */
export function codexItems(turns: CodexTurn[]): TranscriptItem[] {
  let last = 0
  return turns.flatMap(({ id, items }) => {
    const start = Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16) * 1000 || 0
    let index = 0
    return items.flatMap((item) =>
      entriesOf(item).map((entry, part): TranscriptItem => {
        last = Math.max(last + 1, start + index++)
        return { id: part === 0 ? item.id : `${item.id}-${part}`, at: last, ...entry }
      }),
    )
  })
}

type Entry = { type: 'user' | 'agent'; text: string; cut: boolean } | { type: 'step'; kind: StepKind; text: string }

function entriesOf(item: CodexItem): Entry[] {
  const said = (type: 'user' | 'agent', text = ''): Entry[] => (text.trim() ? [{ type, text, cut: false }] : [])
  const used = (tool: string, input: Record<string, string | null | undefined> = {}): Entry[] => {
    const text = toolDoing(tool, (name) => input[name] ?? null)
    return text ? [{ type: 'step', kind: toolKind(tool), text }] : []
  }
  switch (item.type) {
    case 'userMessage':
      return said('user', textOf(item.content))
    case 'agentMessage':
    case 'plan':
      return said('agent', item.text)
    case 'exitedReviewMode':
      return said('agent', item.review)
    case 'commandExecution': {
      // Codex says what a command was for where it can tell. One that did several things is shown as it was run.
      const [action, more] = item.commandActions ?? []
      if (action?.type === 'read' && !more) return used('read', { path: action.name })
      if (action?.type === 'search' && !more) return used('grep', { pattern: action.query })
      return used('bash', { command: unwrapped(item.command ?? '') })
    }
    case 'fileChange':
      return (item.changes ?? []).flatMap((change) => used('edit', { path: change.path }))
    case 'mcpToolCall':
    case 'dynamicToolCall':
      return item.tool ? used(item.tool) : []
    case 'collabAgentToolCall':
      return used('agent')
    case 'webSearch':
      return used('websearch')
    default:
      return []
  }
}

const textOf = (content: unknown[] = []): string =>
  (content as { type?: string; text?: string }[]).flatMap(({ type, text }) => (type === 'text' && text ? [text] : [])).join('\n\n')

/** Codex runs everything through a shell, as `/bin/zsh -lc '…'`, which says nothing about the command. */
function unwrapped(command: string): string {
  const [, , inner] = /^(?:\S*\/)?(?:zsh|bash|sh) -l?c (['"]?)([\s\S]*)\1$/.exec(command) ?? []
  return inner ?? command
}

/**
 * Sends a session a message: read between its steps while it is at work, and otherwise its next turn. `sendId` is kept
 * with the message, so one that arrived before is not sent again.
 */
export async function messageCodex(threadId: string, text: string, sendId: string, ask: AskCodex = askHere): Promise<void> {
  let sent = false
  try {
    await asking(ask, async (call) => {
      const { thread } = (await call('thread/read', { threadId })) as { thread: Thread }
      if (!thread.status || thread.status.type === 'notLoaded') throw new Refused('This session is no longer open in Codex.', 409)
      const { data: turns } = await turnsOf(call, threadId, NEWEST_TURNS)
      if (turns.some((turn) => turn.items.some((item) => item.clientId === sendId))) return
      const message = { threadId, clientUserMessageId: sendId, input: [{ type: 'text', text, text_elements: [] }] }
      const [latest] = turns
      sent = true
      if (latest?.status === 'inProgress') {
        try {
          await call('turn/steer', { ...message, expectedTurnId: latest.id })
          return
        } catch (error) {
          // The turn ended in the meantime, so nothing was sent.
          if (!(error instanceof CallRefused)) throw error
        }
      }
      await call('turn/start', message)
    })
  } catch (error) {
    if (!sent || error instanceof CallRefused || error instanceof Refused) throw error
    throw new Refused('Codex did not confirm the message, so it may have arrived. Check the conversation before you send it again.', 503)
  }
}

/** Stops the turn a session is on. One between turns is left as it is. */
export function stopCodex(threadId: string, ask: AskCodex = askHere): Promise<void> {
  return asking(ask, async (call) => {
    const running = async () => {
      const [latest] = (await turnsOf(call, threadId, 1)).data
      return latest?.status === 'inProgress' ? latest.id : null
    }
    const turnId = await running()
    if (!turnId) return
    try {
      await call('turn/interrupt', { threadId, turnId })
    } catch (error) {
      // It may have ended by itself just before.
      if (!(error instanceof CallRefused) || (await running()) === turnId) throw error
    }
  })
}
