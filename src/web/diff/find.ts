import { type DiffLine, type DiffSide, type DraftComment, sideLine } from '../../shared/diff.ts'
import type { FeedbackThread } from '../../shared/feedback.ts'

// Find on the review page. Matches are read from the diff as loaded rather than from the page, so files that are
// folded or not yet drawn are found too; the page is then painted with the CSS highlight API, which leaves the
// drawn code alone.

/** Past this many matches the search stops counting, so a short word in a huge diff stays quick. */
export const FIND_LIMIT = 1000

/** A file as the page shows it: its lines with whitespace folded as chosen, and the comments placed under them. */
export type FindSource = { path: string; lines: DiffLine[] | null; threads: FeedbackThread[]; drafts: DraftComment[] }

/** Where a comment match is: a review thread's comment, by its place in the thread, or a pending comment. */
export type CommentCard = { thread: string; comment: number } | { draft: string }

export type FindMatch =
  | { kind: 'path'; path: string; start: number; end: number }
  | { kind: 'line'; path: string; line: number; start: number; end: number }
  /** Comments are drawn from markdown, so a match there is counted by which one it is in the comment's text. */
  | { kind: 'comment'; path: string; card: CommentCard; occurrence: number }

export type FindResult = { matches: FindMatch[]; capped: boolean }

const NONE: FindResult = { matches: [], capped: false }

export function findPattern(query: string, matchCase: boolean): RegExp | null {
  if (!query) return null
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'gu' : 'giu')
}

/** Where the query is in the text, as [start, end) pairs that do not overlap. */
export function spansOf(text: string, pattern: RegExp): [number, number][] {
  const spans: [number, number][] = []
  pattern.lastIndex = 0
  for (const found of text.matchAll(pattern)) spans.push([found.index, found.index + found[0].length])
  return spans
}

/**
 * Every match in the files, in reading order: a file's path, then its lines, each followed by the comments under it.
 * `commentText` gives the text a comment shows, which leaves out what its markdown hides.
 */
export function findMatches(sources: FindSource[], query: string, matchCase: boolean, commentText: (body: string) => string): FindResult {
  const pattern = findPattern(query, matchCase)
  if (!pattern) return NONE
  const matches: FindMatch[] = []
  const full = () => matches.length >= FIND_LIMIT
  for (const source of sources) {
    const { path, lines } = source
    for (const [start, end] of spansOf(path, pattern)) {
      if (full()) return { matches, capped: true }
      matches.push({ kind: 'path', path, start, end })
    }
    if (!lines) continue
    const under = commentsUnder(source, lines)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (line && line.kind !== 'hunk') {
        for (const [start, end] of spansOf(line.text, pattern)) {
          if (full()) return { matches, capped: true }
          matches.push({ kind: 'line', path, line: index, start, end })
        }
      }
      for (const { card, body } of under.get(index) ?? []) {
        const count = spansOf(commentText(body), pattern).length
        for (let occurrence = 0; occurrence < count; occurrence += 1) {
          if (full()) return { matches, capped: true }
          matches.push({ kind: 'comment', path, card, occurrence })
        }
      }
    }
  }
  return { matches, capped: false }
}

/** The comments the page draws under each line, threads before pending comments, as the page orders them. */
function commentsUnder(source: FindSource, lines: DiffLine[]): Map<number, { card: CommentCard; body: string }[]> {
  const under = new Map<number, { card: CommentCard; body: string }[]>()
  const at = (side: DiffSide, number: number | null) =>
    number === null ? -1 : lines.findIndex((line) => line.kind !== 'hunk' && sideLine(line, side) === number)
  const add = (index: number, card: CommentCard, body: string) => {
    if (index < 0) return
    under.set(index, [...(under.get(index) ?? []), { card, body }])
  }
  for (const thread of source.threads) {
    const index = at(thread.diffSide ?? 'RIGHT', thread.line)
    thread.comments.forEach((comment, place) => {
      add(index, { thread: thread.id, comment: place }, comment.body)
    })
  }
  for (const draft of source.drafts) add(at(draft.side, draft.line), { draft: draft.id }, draft.body)
  return under
}

/** The text nodes under an element and where each starts in its text, to turn offsets into ranges. */
function textNodes(element: Element): { node: Text; start: number }[] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; start: number }[] = []
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    nodes.push({ node: text, start: offset })
    offset += text.data.length
  }
  return nodes
}

function rangeOf(nodes: { node: Text; start: number }[], [from, to]: [number, number]): Range | null {
  const place = (offset: number, end: boolean) => {
    for (const item of nodes) {
      const length = item.node.data.length
      if (offset < item.start + length || (end && offset === item.start + length)) return { node: item.node, offset: offset - item.start }
    }
    return null
  }
  const start = place(from, false)
  const end = place(to, true)
  if (!start || !end) return null
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return range
}

export function rangesIn(element: Element, spans: [number, number][]): Range[] {
  if (spans.length === 0) return []
  const nodes = textNodes(element)
  return spans.flatMap((span) => rangeOf(nodes, span) ?? [])
}

/** The card a comment match is in, as drawn under the lines of its file. */
export function cardElement(section: Element, card: CommentCard): Element | null {
  return 'thread' in card
    ? section.querySelector(`[data-thread="${CSS.escape(card.thread)}"]`)
    : section.querySelector(`[data-draft="${CSS.escape(card.draft)}"]`)
}

/** The drawn text of the comment a match is in. */
export function commentElement(section: Element, card: CommentCard): Element | null {
  const holder = cardElement(section, card)
  if (!holder) return null
  if (!('thread' in card)) return holder.querySelector('.md')
  return holder.querySelectorAll('.thread-comment')[card.comment]?.querySelector('.md') ?? null
}

function sectionOf(root: Element, path: string): Element | null {
  return root.querySelector(`section.dv-file[data-path="${CSS.escape(path)}"]`)
}

/** The drawn text a match is in: the file's path, its code cells (both sides of an unchanged line), or a comment. */
export function matchElements(root: Element, match: FindMatch): Element[] {
  const section = sectionOf(root, match.path)
  if (!section) return []
  if (match.kind === 'path') return [...section.querySelectorAll('.dv-path')]
  if (match.kind === 'line') return [...section.querySelectorAll(`td.dv-code[data-line="${match.line}"]`)]
  const comment = commentElement(section, match.card)
  return comment ? [comment] : []
}

type Highlights = { set: (name: string, highlight: unknown) => void; delete: (name: string) => void }

function highlights(): { registry: Highlights; make: (ranges: Range[]) => unknown } | null {
  const registry = (globalThis.CSS as { highlights?: Highlights } | undefined)?.highlights
  const Maker = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!registry || !Maker) return null
  return { registry, make: (ranges) => new Maker(...ranges) }
}

export const FIND_HIGHLIGHT = 'dv-find'
export const FIND_CURRENT = 'dv-find-current'

/** Marks every drawn match, and the one in hand more strongly. Matches in files that are folded are left until they open. */
export function paintMatches(root: Element, matches: FindMatch[], current: FindMatch | null, pattern: RegExp | null): void {
  const api = highlights()
  if (!api) return
  const all: Range[] = []
  let now: Range[] = []
  const seen = new Set<Element>()
  for (const match of matches) {
    for (const element of matchElements(root, match)) {
      if (match.kind === 'comment') {
        // A comment's matches are found again in what it shows, once for the whole comment.
        if (!pattern) continue
        const spans = spansOf(element.textContent ?? '', pattern)
        if (!seen.has(element)) all.push(...rangesIn(element, spans))
        seen.add(element)
        if (match === current) {
          const span = spans[match.occurrence]
          now = span ? rangesIn(element, [span]) : []
        }
        continue
      }
      const ranges = rangesIn(element, [[match.start, match.end]])
      all.push(...ranges)
      if (match === current) now.push(...ranges)
    }
  }
  api.registry.set(FIND_HIGHLIGHT, api.make(all))
  api.registry.set(FIND_CURRENT, api.make(now))
}

export function clearMatches(): void {
  const api = highlights()
  api?.registry.delete(FIND_HIGHLIGHT)
  api?.registry.delete(FIND_CURRENT)
}
