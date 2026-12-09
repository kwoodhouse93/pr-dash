import { clipLine, sessionActive } from './agents.ts'
import { anchorRows, type DiffAnchor, type DiffFile, parsePatch, type PullDiff } from './diff.ts'
import type { AgentSession, TourMeta } from './types.ts'

/**
 * A code tour: the order to read a pull request in, a sentence on what each file is for, and steps that stop on
 * the lines that carry the change. An agent writes it as the last thing in its answer, in a fenced block with this tag.
 */
export const TOUR_FENCE = 'pr-dash-tour'

export type TourFile = { path: string; what: string; skim: boolean }

export type TourStep = DiffAnchor & { title: string; body: string }

export type CodeTour = {
  /** The commit the agent read, which its line numbers belong to. Null when it did not say. */
  headSha: string | null
  summary: string
  /** The changed files the agent placed, in the order to read them. */
  files: TourFile[]
  steps: TourStep[]
}

const TOUR_BLOCK = new RegExp(`\`\`\`${TOUR_FENCE}[^\\n]*\\n([\\s\\S]*?)\\n\`\`\``, 'g')

/** The tour at the end of an agent's answer, or null when it has none it could read. */
export function readTour(answer: string | null): CodeTour | null {
  const json = answer ? [...answer.matchAll(TOUR_BLOCK)].at(-1)?.[1] : undefined
  if (!json) return null
  let body: Record<string, unknown>
  try {
    body = JSON.parse(json)
  } catch {
    return null
  }
  if (!body || typeof body !== 'object' || typeof body.summary !== 'string' || !body.summary.trim()) return null
  const sha = typeof body.headSha === 'string' ? body.headSha.trim().toLowerCase() : ''
  const files = items(body.files).flatMap((item): TourFile[] =>
    typeof item.path === 'string' ? [{ path: item.path, what: typeof item.what === 'string' ? item.what : '', skim: item.skim === true }] : [],
  )
  const steps = items(body.steps).flatMap((item): TourStep[] => {
    const line = clipLine(item.line)
    const startLine = clipLine(item.startLine) ?? null
    if (typeof item.path !== 'string' || typeof item.title !== 'string' || !item.title.trim() || !line || (item.side !== 'LEFT' && item.side !== 'RIGHT'))
      return []
    const body = typeof item.body === 'string' ? item.body : ''
    return [{ path: item.path, side: item.side, line, startLine: startLine !== null && startLine < line ? startLine : null, title: item.title, body }]
  })
  return { headSha: /^[0-9a-f]{7,40}$/.test(sha) ? sha : null, summary: body.summary.trim(), files, steps }
}

/** An answer with its tour taken out, as the reply to show beside the session. Null when nothing else was said. */
export function withoutTour(answer: string | null): string | null {
  return answer?.replace(TOUR_BLOCK, '').trim() || null
}

function items(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : []
}

/** A changed file in the order the tour reads it. `what` is null for a file the tour left out. */
export type TourStop = { file: DiffFile; what: string | null; skim: boolean }

/** A step whose lines are in the diff, numbered from one in the order the tour takes them. */
export type PlacedStep = TourStep & { id: string; number: number }

/** A tour laid over the diff on screen. */
export type TourView = {
  tour: CodeTour
  /** Every changed file: the tour's order, then any it left out, then the ones to skim. */
  order: TourStop[]
  /** The steps whose lines are in the diff. */
  steps: PlacedStep[]
  /** The branch has moved since the agent read it, or it did not say what it read, so a step may sit on other code. */
  stale: boolean
}

export function fitTour(tour: CodeTour, diff: PullDiff): TourView {
  const byPath = new Map(diff.files.map((file) => [file.path, file]))
  const placed = new Map<string, TourStop>()
  for (const item of tour.files) {
    const file = byPath.get(item.path)
    if (file && !placed.has(file.path)) placed.set(file.path, { file, what: item.what || null, skim: item.skim })
  }
  const listed = [...placed.values()]
  const left = diff.files.filter((file) => !placed.has(file.path)).map((file) => ({ file, what: null, skim: false }))
  const order = [...listed.filter((stop) => !stop.skim), ...left, ...listed.filter((stop) => stop.skim)]
  const lines = new Map<string, ReturnType<typeof parsePatch>>()
  const landed = tour.steps.filter((step) => {
    const patch = byPath.get(step.path)?.patch
    if (!patch) return false
    if (!lines.has(step.path)) lines.set(step.path, parsePatch(patch))
    return anchorRows(lines.get(step.path)!, step) !== null
  })
  return {
    tour,
    order,
    steps: landed.map((step, index) => ({ ...step, id: `step-${index + 1}`, number: index + 1 })),
    stale: !tour.headSha || !diff.headSha.startsWith(tour.headSha),
  }
}

export type TourState =
  | { kind: 'none' }
  | { kind: 'running'; session: AgentSession }
  | { kind: 'failed'; session: AgentSession; reason: string }
  /** `running` is a newer tour still being written. */
  | { kind: 'ready'; meta: TourMeta; running: AgentSession | null }

/** Where a pull request's tour stands, from its stored tour and its agent sessions, newest first. */
export function tourState(sessions: AgentSession[], meta: TourMeta | null): TourState {
  const tours = sessions.filter((session) => session.kind === 'tour')
  const running = tours.find((session) => sessionActive(session.status)) ?? null
  if (meta) return { kind: 'ready', meta, running }
  if (running) return { kind: 'running', session: running }
  const ended = tours[0]
  if (!ended) return { kind: 'none' }
  return {
    kind: 'failed',
    session: ended,
    reason: ended.status === 'finished' ? 'The agent finished without writing a tour.' : 'The agent stopped before the tour was done.',
  }
}
