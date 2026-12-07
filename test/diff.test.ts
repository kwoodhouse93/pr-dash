import { describe, expect, it } from 'vitest'
import {
  changedSpan,
  type DiffFile,
  fileTree,
  hunkGaps,
  ignoreWhitespace,
  lineAnchor,
  linePartners,
  onlyWhitespace,
  parsePatch,
  reviewPayload,
  reviewProblem,
  spanAnchor,
  splitRows,
  treeOrder,
} from '../src/shared/diff.ts'

const PATCH = ['@@ -1,3 +1,4 @@ intro', ' keep', '-gone', '+came', '+also', ' tail', '@@ -20,2 +21,2 @@', ' later', '\\ No newline at end of file'].join('\n')

describe('parsePatch', () => {
  it('numbers each line on the side it exists on', () => {
    const lines = parsePatch(PATCH)
    expect(lines).toEqual([
      { kind: 'hunk', text: '@@ -1,3 +1,4 @@ intro' },
      { kind: 'ctx', text: 'keep', oldLine: 1, newLine: 1 },
      { kind: 'del', text: 'gone', oldLine: 2, newLine: null },
      { kind: 'add', text: 'came', oldLine: null, newLine: 2 },
      { kind: 'add', text: 'also', oldLine: null, newLine: 3 },
      { kind: 'ctx', text: 'tail', oldLine: 3, newLine: 4 },
      { kind: 'hunk', text: '@@ -20,2 +21,2 @@' },
      { kind: 'ctx', text: 'later', oldLine: 20, newLine: 21 },
    ])
  })

  it('drops the empty line a trailing newline leaves', () => {
    expect(parsePatch('@@ -1 +1 @@\n-a\n+b\n').map((line) => line.kind)).toEqual(['hunk', 'del', 'add'])
  })
})

describe('ignoreWhitespace', () => {
  it('shows a line whose only change is whitespace as unchanged, numbered on both sides', () => {
    const lines = ignoreWhitespace(parsePatch('@@ -1,3 +1,3 @@\n-if (a) {\n-  run()\n-}\n+if (a) {\n+    run(b)\n+}'))
    expect(lines).toEqual([
      { kind: 'hunk', text: '@@ -1,3 +1,3 @@' },
      { kind: 'ctx', text: 'if (a) {', oldLine: 1, newLine: 1 },
      { kind: 'del', text: '  run()', oldLine: 2, newLine: null },
      { kind: 'add', text: '    run(b)', oldLine: null, newLine: 2 },
      { kind: 'ctx', text: '}', oldLine: 3, newLine: 3 },
    ])
  })

  it('keeps added and removed lines that have no partner', () => {
    const lines = ignoreWhitespace(parsePatch('@@ -1,1 +1,3 @@\n-a\n+ a\n+b\n+c'))
    expect(lines.map((line) => line.kind)).toEqual(['hunk', 'ctx', 'add', 'add'])
    expect(onlyWhitespace(lines)).toBe(false)
  })

  it('knows a patch that changes only whitespace', () => {
    expect(onlyWhitespace(ignoreWhitespace(parsePatch('@@ -1 +1 @@\n-a  b\n+a b')))).toBe(true)
  })
})

describe('anchors', () => {
  const lines = parsePatch(PATCH)

  it('puts removed lines on the left and the rest on the right', () => {
    expect(lineAnchor(lines[2]!)).toEqual({ side: 'LEFT', line: 2 })
    expect(lineAnchor(lines[3]!)).toEqual({ side: 'RIGHT', line: 2 })
    expect(lineAnchor(lines[1]!)).toEqual({ side: 'RIGHT', line: 1 })
    expect(lineAnchor(lines[0]!)).toBeNull()
  })

  it('comments on the old side of an unchanged line when asked to', () => {
    expect(spanAnchor('a.ts', lines, 1, 1, 'LEFT')).toEqual({ path: 'a.ts', side: 'LEFT', line: 1, startLine: null })
    expect(spanAnchor('a.ts', lines, 3, 3, 'LEFT')).toBeNull()
  })

  it.each([
    { name: 'one line', from: 3, to: 3, want: { path: 'a.ts', side: 'RIGHT', line: 2, startLine: null } },
    { name: 'a range on one side', from: 3, to: 5, want: { path: 'a.ts', side: 'RIGHT', line: 4, startLine: 2 } },
    { name: 'a range picked upwards', from: 5, to: 3, want: { path: 'a.ts', side: 'RIGHT', line: 4, startLine: 2 } },
    { name: 'a range across sides starts again', from: 2, to: 4, want: { path: 'a.ts', side: 'RIGHT', line: 3, startLine: null } },
    { name: 'a range across hunks starts again', from: 5, to: 7, want: { path: 'a.ts', side: 'RIGHT', line: 21, startLine: null } },
  ])('takes $name', ({ from, to, want }) => {
    expect(spanAnchor('a.ts', lines, from, to)).toEqual(want)
  })
})

describe('reviews', () => {
  it.each([
    { event: 'REQUEST_CHANGES' as const, body: '', comments: 2, want: 'Say what needs to change.' },
    { event: 'COMMENT' as const, body: ' ', comments: 0, want: 'Write a comment first.' },
    { event: 'COMMENT' as const, body: '', comments: 1, want: null },
    { event: 'APPROVE' as const, body: '', comments: 0, want: null },
  ])('$event with body "$body" and $comments comments: $want', ({ event, body, comments, want }) => {
    expect(reviewProblem(event, body, comments)).toBe(want)
  })

  it('sends ranges with their start and leaves an empty summary out', () => {
    const payload = reviewPayload({
      commitId: 'abc',
      event: 'APPROVE',
      body: '  ',
      comments: [
        { id: '1', path: 'a.ts', side: 'RIGHT', line: 4, startLine: 2, body: ' range ' },
        { id: '2', path: 'b.ts', side: 'LEFT', line: 9, startLine: null, body: 'one' },
      ],
    })
    expect(payload).toEqual({
      commit_id: 'abc',
      event: 'APPROVE',
      comments: [
        { path: 'a.ts', body: 'range', side: 'RIGHT', line: 4, start_line: 2, start_side: 'RIGHT' },
        { path: 'b.ts', body: 'one', side: 'LEFT', line: 9 },
      ],
    })
  })
})

describe('side by side', () => {
  it('sets each removed line beside the added line in the same place, and unchanged lines on both sides', () => {
    const lines = parsePatch(PATCH)
    const rows = splitRows(lines).map((row) => (row.kind === 'hunk' ? 'hunk' : [row.left?.line.text ?? null, row.right?.line.text ?? null]))
    expect(rows).toEqual(['hunk', ['keep', 'keep'], ['gone', 'came'], [null, 'also'], ['tail', 'tail'], 'hunk', ['later', 'later']])
    expect([...linePartners(splitRows(lines))]).toEqual([
      [2, 3],
      [3, 2],
    ])
  })

  it('starts a new pairing when lines are added before any are removed', () => {
    const rows = splitRows(parsePatch('@@ -1,1 +1,2 @@\n+first\n-second\n+third'))
    expect(rows.flatMap((row) => (row.kind === 'pair' ? [[row.left?.line.text ?? null, row.right?.line.text ?? null]] : []))).toEqual([
      [null, 'first'],
      ['second', 'third'],
    ])
  })

  it.each([
    { name: 'a changed word', before: 'const total = sum(a)', after: 'const total = sum(b)', want: { before: [18, 19], after: [18, 19] } },
    { name: 'an added argument', before: 'call(a)', after: 'call(a, b)', want: { before: [6, 6], after: [6, 9] } },
    { name: 'lines with little in common', before: 'old', after: 'new', want: null },
    { name: 'the same line', before: 'same', after: 'same', want: null },
  ])('marks $name', ({ before, after, want }) => {
    expect(changedSpan(before, after)).toEqual(want)
  })
})

describe('file tree', () => {
  const file = (path: string): DiffFile => ({ path, previousPath: null, status: 'modified', additions: 1, deletions: 0, patch: null })

  it('puts folders first, merges folders that hold one folder, and lists files in tree order', () => {
    const tree = fileTree(['README.md', 'app/domain/chat/chat.go', 'app/domain/chat/sql/q.sql', 'app/main.go', 'web/a.ts'].map(file))
    const shape = (nodes: typeof tree): unknown[] => nodes.map((node) => (node.kind === 'file' ? node.name : { [node.name]: shape(node.children) }))
    expect(shape(tree)).toEqual([{ app: [{ 'domain/chat': [{ sql: ['q.sql'] }, 'chat.go'] }, 'main.go'] }, { web: ['a.ts'] }, 'README.md'])
    expect(treeOrder(tree).map((item) => item.path)).toEqual(['app/domain/chat/sql/q.sql', 'app/domain/chat/chat.go', 'app/main.go', 'web/a.ts', 'README.md'])
  })
})

describe('hunkGaps', () => {
  const lines = parsePatch(PATCH)

  it('finds the unchanged lines between hunks and after the last, with the shift between old and new numbers', () => {
    expect(hunkGaps(lines, 30)).toEqual([
      { above: 6, start: 5, end: 20, shift: 1, first: false },
      { above: 8, start: 22, end: 30, shift: 1, first: false },
    ])
  })

  it('leaves the end open until the file is read, and closed when the last hunk reaches it', () => {
    expect(hunkGaps(lines, null).at(-1)).toEqual({ above: 8, start: 22, end: null, shift: 1, first: false })
    expect(hunkGaps(lines, 21)).toHaveLength(1)
  })

  it('marks the lines above the first hunk', () => {
    expect(hunkGaps(parsePatch('@@ -10,1 +10,1 @@\n-a\n+b'), 10)).toEqual([{ above: 0, start: 1, end: 9, shift: 0, first: true }])
  })
})
