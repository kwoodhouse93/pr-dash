import type { AgentSessionStatus } from './types.ts'

/** The providers whose sessions can be read, messaged and stopped from here. */
export type TalkProvider = 't3' | 'inspect' | 'cursor' | 'codex'

export const isTalkProvider = (value: unknown): value is TalkProvider => value === 't3' || value === 'inspect' || value === 'cursor' || value === 'codex'

/** One session: its provider, its id there, and its T3 Code environment when that is on another machine. */
export type SessionRef = { provider: TalkProvider; threadId: string; environmentId: string | null }

/** What an agent did in one step, so a run of them can be counted in a line. */
export type StepKind = 'run' | 'read' | 'edit' | 'search' | 'other'

/** One entry of a session's conversation. `at` is where it comes in the conversation, not a time. */
export type TranscriptItem = { id: string; at: number } & (
  | { type: 'user' | 'agent'; text: string /** Its end was left out, being too long to send. */; cut: boolean }
  | { type: 'step'; kind: StepKind /** What it did, with code in backticks. */; text: string }
)

/** `/api/agents/session`: the newest stretch of a session's conversation, or the one before `before`. */
export type Transcript = {
  items: TranscriptItem[]
  /** What to ask for what came earlier with, in the provider's own terms, or null at the start. */
  earlier: number | string | null
  /** How the session ended, or null while it has not. */
  ended: 'finished' | 'failed' | 'cancelled' | 'expired' | null
  /** It has stopped for something: an answer, or anything else it waits on. */
  waiting: boolean
  /** What it asks and can be answered here. Null as well while it waits for a permission, which cannot be given from here. */
  asks: Asked | null
}

/** How a session with this status ended, or null while it has not. */
export const endedAs = (status: AgentSessionStatus): Transcript['ended'] =>
  status === 'finished' || status === 'failed' || status === 'cancelled' || status === 'expired' ? status : null

/** The refusal's code when PR Dash's sign-in to T3 Code allows less than the thread has. */
export const T3_ACCESS = 'T3_ACCESS'

/** Questions a session asked together. They are answered together too. */
export type Asked = { requestId: string; questions: Question[] }

export type Question = {
  id: string
  header: string
  question: string
  options: { label: string; description: string /** What to answer with, where that is not the label. */; value?: string }[]
  multiSelect?: boolean
  /** The fewest to pick, when several can be. */
  minSelections?: number
  /** Whether an answer can be written instead. Unless it says no, it can. */
  allowCustomAnswer?: boolean
  required?: boolean
}

/** What was picked or written for one question. Writing takes the place of picking, and the other way round. */
export type Pick = { values: string[]; text: string }

/** By question id: the option picked, a list where several can be, or what was written. */
export type Answers = Record<string, string | string[]>

/** What to send for these picks, or null while a question still needs one. */
export function answersOf(questions: Question[], picks: Record<string, Pick>): Answers | null {
  const answers: Answers = {}
  for (const { id, multiSelect, minSelections = 1, required } of questions) {
    const { values = [], text = '' } = picks[id] ?? {}
    if (text.trim()) answers[id] = text.trim()
    else if (values.length >= (multiSelect ? Math.max(1, minSelections) : 1)) answers[id] = multiSelect ? values : values[0]!
    else if (required !== false || values.length > 0) return null
  }
  return Object.keys(answers).length > 0 ? answers : null
}

/** A stretch of the conversation as it is drawn: a message, or the steps between two of them. */
export type TranscriptPart =
  | Extract<TranscriptItem, { type: 'user' | 'agent' }>
  | { type: 'steps'; id: string; steps: Extract<TranscriptItem, { type: 'step' }>[] }

export function transcriptParts(items: TranscriptItem[]): TranscriptPart[] {
  const parts: TranscriptPart[] = []
  for (const item of items) {
    const last = parts.at(-1)
    if (item.type !== 'step') parts.push(item)
    else if (last?.type === 'steps') last.steps.push(item)
    else parts.push({ type: 'steps', id: item.id, steps: [item] })
  }
  return parts
}

const COUNTS: Record<StepKind, (count: number) => string> = {
  run: (count) => `ran ${count} command${count === 1 ? '' : 's'}`,
  edit: (count) => `edited ${count} time${count === 1 ? '' : 's'}`,
  read: (count) => `read ${count} file${count === 1 ? '' : 's'}`,
  search: (count) => `searched ${count} time${count === 1 ? '' : 's'}`,
  other: (count) => `${count} other step${count === 1 ? '' : 's'}`,
}

/** `Ran 3 commands, read 2 files`. */
export function stepsSaid(steps: { kind: StepKind }[]): string {
  const said = (Object.keys(COUNTS) as StepKind[]).flatMap((kind) => {
    const count = steps.filter((step) => step.kind === kind).length
    return count ? [COUNTS[kind](count)] : []
  })
  const text = said.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** What was known with what was just read. When the two do not meet, something between them is missing, so only the new is kept. */
export function joinTranscript(known: Transcript | null, newest: Transcript): Transcript {
  const start = newest.items[0]?.at
  if (!known || start === undefined || newest.earlier === null || !known.items.some((item) => item.at >= start)) return newest
  return { ...newest, items: [...known.items.filter((item) => item.at < start), ...newest.items], earlier: known.earlier }
}
