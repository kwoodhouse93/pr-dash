/** GitHub lists at most this many files for a pull request, and leaves out the patch of a file whose diff is too large. */
export const FILE_LIMIT = 3000

export type DiffFileStatus = 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged'

export type DiffFile = {
  path: string
  /** The path before a rename. */
  previousPath: string | null
  status: DiffFileStatus
  additions: number
  deletions: number
  /** Null when GitHub leaves it out: a binary file, or a diff too large to send. */
  patch: string | null
}

export type PullDiff = {
  /** The commit the files were read at. Comments are placed against it. */
  headSha: string
  /** The pull request's description, in Markdown; empty when it has none. */
  description: string
  files: DiffFile[]
  /** More files changed than GitHub will list. */
  filesTruncated: boolean
}

export type DiffSide = 'LEFT' | 'RIGHT'

export type DiffLine = { kind: 'hunk'; text: string } | { kind: 'add' | 'del' | 'ctx'; text: string; oldLine: number | null; newLine: number | null }

/** Where a comment sits: a line, or lines from `startLine` to `line`, on one side of the diff. */
export type DiffAnchor = { path: string; side: DiffSide; line: number; startLine: number | null }

export type DraftComment = DiffAnchor & { id: string; body: string }

export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

export type ReviewRequest = {
  key: string
  commitId: string
  event: ReviewEvent
  body: string
  comments: DraftComment[]
}

const HUNK_HEAD = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** Splits a unified diff into lines that know their number on each side. */
export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = []
  let oldLine = 0
  let newLine = 0
  for (const text of patch.split('\n')) {
    const head = HUNK_HEAD.exec(text)
    if (head) {
      oldLine = Number(head[1])
      newLine = Number(head[2])
      lines.push({ kind: 'hunk', text })
      continue
    }
    if (text.startsWith('\\')) continue
    if (text.startsWith('+')) {
      lines.push({ kind: 'add', text: text.slice(1), oldLine: null, newLine })
      newLine += 1
    } else if (text.startsWith('-')) {
      lines.push({ kind: 'del', text: text.slice(1), oldLine, newLine: null })
      oldLine += 1
    } else if (lines.length > 0) {
      lines.push({ kind: 'ctx', text: text.slice(1), oldLine, newLine })
      oldLine += 1
      newLine += 1
    }
  }
  // A patch ending in a newline leaves an empty context line after the last real one.
  const last = lines.at(-1)
  if (last && last.kind === 'ctx' && last.text === '' && patch.endsWith('\n')) lines.pop()
  return lines
}

const squash = (text: string) => text.replace(/\s+/g, '')

const PAIR_LIMIT = 250_000

/**
 * The same lines with each removed line that comes back with only its whitespace changed shown once, as unchanged,
 * keeping its number on both sides so comments still land on it. Pairs are found within each run of changes, in order.
 */
export function ignoreWhitespace(lines: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at]!
    if (line.kind !== 'add' && line.kind !== 'del') {
      out.push(line)
      at += 1
      continue
    }
    const dels: CodeLine[] = []
    const adds: CodeLine[] = []
    for (; at < lines.length; at += 1) {
      const next = lines[at]!
      if (next.kind === 'del') dels.push(next)
      else if (next.kind === 'add') adds.push(next)
      else break
    }
    out.push(...pairRun(dels, adds))
  }
  return out
}

function pairRun(dels: CodeLine[], adds: CodeLine[]): DiffLine[] {
  // Past this, comparing every pair costs more than the view is worth, so the run shows as it is.
  if (dels.length === 0 || adds.length === 0 || dels.length * adds.length > PAIR_LIMIT) return [...dels, ...adds]
  const a = dels.map((line) => squash(line.text))
  const b = adds.map((line) => squash(line.text))
  // Longest common run of lines, compared without whitespace.
  const size = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      size[i]![j] = a[i] === b[j] ? size[i + 1]![j + 1]! + 1 : Math.max(size[i + 1]![j]!, size[i]![j + 1]!)
    }
  }
  const out: DiffLine[] = []
  const gone: CodeLine[] = []
  const came: CodeLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push(...gone.splice(0), ...came.splice(0))
      out.push({ kind: 'ctx', text: adds[j]!.text, oldLine: dels[i]!.oldLine, newLine: adds[j]!.newLine })
      i += 1
      j += 1
    } else if (size[i + 1]![j]! >= size[i]![j + 1]!) {
      gone.push(dels[i]!)
      i += 1
    } else {
      came.push(adds[j]!)
      j += 1
    }
  }
  return [...out, ...gone, ...dels.slice(i), ...came, ...adds.slice(j)]
}

/** Whether a patch changes nothing but whitespace. */
export function onlyWhitespace(lines: DiffLine[]): boolean {
  return lines.some((line) => line.kind !== 'hunk') && lines.every((line) => line.kind === 'hunk' || line.kind === 'ctx')
}

/** The number a line has on one side of the diff, or null when it is not on that side. */
export function sideLine(line: DiffLine, side: DiffSide): number | null {
  if (line.kind === 'hunk') return null
  if (side === 'LEFT') return line.kind === 'add' ? null : line.oldLine
  return line.kind === 'del' ? null : line.newLine
}

/** The side a line is commented on when no side is chosen: removed lines on the left, everything else on the right. */
export function defaultSide(line: DiffLine): DiffSide {
  return line.kind === 'del' ? 'LEFT' : 'RIGHT'
}

export function lineAnchor(line: DiffLine): { side: DiffSide; line: number } | null {
  if (line.kind === 'hunk') return null
  const side = defaultSide(line)
  const number = sideLine(line, side)
  return number === null ? null : { side, line: number }
}

/**
 * A comment on the line at `to`, reaching back to the line at `from` when both are on `side` in one hunk, which is
 * all GitHub takes for a range. Otherwise it is on the clicked line alone.
 */
export function spanAnchor(path: string, lines: DiffLine[], from: number, to: number, side?: DiffSide): DiffAnchor | null {
  const clicked = lines[to]
  if (!clicked) return null
  const on = side ?? defaultSide(clicked)
  const line = sideLine(clicked, on)
  if (line === null) return null
  const single: DiffAnchor = { path, side: on, line, startLine: null }
  const other = lines[from]
  const reach = other ? sideLine(other, on) : null
  if (reach === null || reach === line) return single
  const [low, high] = from <= to ? [from, to] : [to, from]
  if (lines.slice(low, high + 1).some((item) => item.kind === 'hunk')) return single
  return { path, side: on, line: Math.max(line, reach), startLine: Math.min(line, reach) }
}

/** Where an anchor's first and last lines sit in these lines, or null when either is missing or they are in different hunks. */
export function anchorRows(lines: DiffLine[], anchor: Pick<DiffAnchor, 'side' | 'line' | 'startLine'>): { from: number; to: number } | null {
  const find = (number: number) => lines.findIndex((line) => sideLine(line, anchor.side) === number)
  const to = find(anchor.line)
  const from = anchor.startLine === null ? to : find(anchor.startLine)
  if (to < 0 || from < 0 || from > to || lines.slice(from, to + 1).some((line) => line.kind === 'hunk')) return null
  return { from, to }
}

export function anchorLabel(anchor: DiffAnchor): string {
  const prefix = anchor.side === 'LEFT' ? 'old ' : ''
  return anchor.startLine ? `${prefix}lines ${anchor.startLine}–${anchor.line}` : `${prefix}line ${anchor.line}`
}

/** Why a review cannot be sent as it stands, or null when it can. */
export function reviewProblem(event: ReviewEvent, body: string, comments: number): string | null {
  if (event === 'REQUEST_CHANGES' && !body.trim()) return 'Say what needs to change.'
  if (event === 'COMMENT' && !body.trim() && comments === 0) return 'Write a comment first.'
  return null
}

/** The review as GitHub's REST API takes it. */
export function reviewPayload(request: Pick<ReviewRequest, 'commitId' | 'event' | 'body' | 'comments'>): Record<string, unknown> {
  return {
    commit_id: request.commitId,
    event: request.event,
    ...(request.body.trim() ? { body: request.body.trim() } : {}),
    comments: request.comments.map((comment) => ({
      path: comment.path,
      body: comment.body.trim(),
      side: comment.side,
      line: comment.line,
      ...(comment.startLine ? { start_line: comment.startLine, start_side: comment.side } : {}),
    })),
  }
}

export type CodeLine = Extract<DiffLine, { kind: 'add' | 'del' | 'ctx' }>

/** A line of a patch with its place in the parsed list, which is what ranges and the composer count in. */
export type DiffCell = { index: number; line: CodeLine }

export type SplitRow = { kind: 'hunk'; index: number; text: string } | { kind: 'pair'; left: DiffCell | null; right: DiffCell | null }

/**
 * Lays a patch out side by side. A run of removed lines is set against the run of added lines after it, line for
 * line, and an unchanged line sits on both sides.
 */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let removed: DiffCell[] = []
  let added: DiffCell[] = []
  const flush = () => {
    for (let at = 0; at < Math.max(removed.length, added.length); at += 1) {
      rows.push({ kind: 'pair', left: removed[at] ?? null, right: added[at] ?? null })
    }
    removed = []
    added = []
  }
  lines.forEach((line, index) => {
    if (line.kind === 'hunk') {
      flush()
      rows.push({ kind: 'hunk', index, text: line.text })
    } else if (line.kind === 'del') {
      if (added.length > 0) flush()
      removed.push({ index, line })
    } else if (line.kind === 'add') {
      added.push({ index, line })
    } else {
      flush()
      const cell = { index, line }
      rows.push({ kind: 'pair', left: cell, right: cell })
    }
  })
  flush()
  return rows
}

/** Each removed line and the added line set beside it, both ways, by their place in the parsed list. */
export function linePartners(rows: SplitRow[]): Map<number, number> {
  const partners = new Map<number, number>()
  for (const row of rows) {
    if (row.kind !== 'pair' || !row.left || !row.right || row.left === row.right) continue
    partners.set(row.left.index, row.right.index)
    partners.set(row.right.index, row.left.index)
  }
  return partners
}

/** Fewer characters than this in common, and two lines are told apart whole rather than by the words that changed. */
const SHARED_MIN = 4

/**
 * The part of each line that differs from the other, as [start, end) in each, found by what the two share at the
 * front and back. Null when the lines are the same or have too little in common for it to help.
 */
export function changedSpan(before: string, after: string): { before: [number, number]; after: [number, number] } | null {
  if (before === after) return null
  const most = Math.min(before.length, after.length)
  let front = 0
  while (front < most && before[front] === after[front]) front += 1
  let back = 0
  while (back < most - front && before[before.length - 1 - back] === after[after.length - 1 - back]) back += 1
  if (front + back < SHARED_MIN) return null
  return { before: [front, before.length - back], after: [front, after.length - back] }
}

export type TreeNode = { kind: 'dir'; name: string; path: string; children: TreeNode[] } | { kind: 'file'; name: string; file: DiffFile }

/** The files as folders, folders first and each level in name order. A folder holding only one folder is shown as one, `a/b`. */
export function fileTree(files: DiffFile[]): TreeNode[] {
  type Dir = { dirs: Map<string, Dir>; files: DiffFile[] }
  const root: Dir = { dirs: new Map(), files: [] }
  for (const file of files) {
    const parts = file.path.split('/')
    let dir = root
    for (const part of parts.slice(0, -1)) {
      let next = dir.dirs.get(part)
      if (!next) {
        next = { dirs: new Map(), files: [] }
        dir.dirs.set(part, next)
      }
      dir = next
    }
    dir.files.push(file)
  }
  const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
  const build = (dir: Dir, prefix: string): TreeNode[] => {
    const dirs = [...dir.dirs.entries()]
      .sort(([a], [b]) => byName(a, b))
      .map(([name, child]): TreeNode => {
        let label = name
        let inner = child
        while (inner.files.length === 0 && inner.dirs.size === 1) {
          const [only, next] = [...inner.dirs.entries()][0]!
          label = `${label}/${only}`
          inner = next
        }
        const path = prefix ? `${prefix}/${label}` : label
        return { kind: 'dir', name: label, path, children: build(inner, path) }
      })
    const leaves = dir.files
      .slice()
      .sort((a, b) => byName(a.path, b.path))
      .map((file): TreeNode => ({ kind: 'file', name: file.path.split('/').at(-1) ?? file.path, file }))
    return [...dirs, ...leaves]
  }
  return build(root, '')
}

/** The files in the order the tree lists them, which is the order they are shown in. */
export function treeOrder(nodes: TreeNode[]): DiffFile[] {
  return nodes.flatMap((node) => (node.kind === 'file' ? [node.file] : treeOrder(node.children)))
}

/**
 * Unchanged lines a patch leaves out, by their number in the new file. `above` is the index of the hunk heading the
 * gap sits over, or the number of lines for the end of the file. An old number is the new one less `shift`.
 * The gap after the last hunk runs to `end` null until the file's length is known.
 */
export type Gap = { above: number; start: number; end: number | null; shift: number; first: boolean }

export function hunkGaps(lines: DiffLine[], fileLines: number | null): Gap[] {
  const gaps: Gap[] = []
  let nextOld = 1
  let nextNew = 1
  let seen = false
  lines.forEach((line, index) => {
    if (line.kind === 'hunk') {
      const head = HUNK_HEAD.exec(line.text)
      if (!head) return
      const oldStart = Number(head[1])
      const newStart = Number(head[2])
      if (newStart > nextNew) gaps.push({ above: index, start: nextNew, end: newStart - 1, shift: newStart - oldStart, first: !seen })
      seen = true
      nextOld = oldStart
      nextNew = newStart
      return
    }
    if (line.kind !== 'add') nextOld += 1
    if (line.kind !== 'del') nextNew += 1
  })
  if (seen && (fileLines === null || fileLines >= nextNew)) {
    gaps.push({ above: lines.length, start: nextNew, end: fileLines, shift: nextNew - nextOld, first: false })
  }
  return gaps
}

/** A pull request a stack sits on that is not on the viewer's lists: enough to show it and link to it. */
export type StackNeighbour = { key: string; number: number; title: string; url: string; author: string; isDraft: boolean; baseRef: string; headRef: string }

/** How far down a stack to look for pull requests that are not on the lists. */
export const STACK_LOOKUP_LIMIT = 10

/** Whether a pull request opened on the review page is still open. One on a list always is. */
export type PullState = 'open' | 'closed' | 'merged'
