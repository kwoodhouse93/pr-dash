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
  /** Where to read on from for what came earlier, or null at the start. */
  earlier: number | null
  /** How the session ended, or null while it has not. */
  ended: 'finished' | 'failed' | 'cancelled' | null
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
