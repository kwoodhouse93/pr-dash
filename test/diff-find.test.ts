import { describe, expect, it } from 'vitest'
import { parsePatch } from '../src/shared/diff.ts'
import type { FeedbackThread } from '../src/shared/feedback.ts'
import { FIND_LIMIT, type FindSource, findMatches, findPattern, spansOf } from '../src/web/diff/find.ts'

const plain = (body: string) => body

function thread(id: string, line: number, bodies: string[]): FeedbackThread {
  return {
    id,
    isResolved: false,
    isOutdated: false,
    resolvedBy: null,
    path: 'src/cart.ts',
    line,
    startLine: null,
    diffSide: 'RIGHT',
    url: null,
    diffHunk: null,
    commentsTruncated: false,
    comments: bodies.map((body, index) => ({ id: `${id}-${index}`, author: null, createdAt: '', body, url: null, diffHunk: null })),
  }
}

const cart: FindSource = {
  path: 'src/cart.ts',
  lines: parsePatch('@@ -1,3 +1,3 @@\n const total = 0\n-const Cart = old\n+const cart = cartTotal()'),
  threads: [thread('t1', 2, ['Why a new cart?', 'The cart was slow'])],
  drafts: [{ id: 'd1', path: 'src/cart.ts', side: 'RIGHT', line: 1, startLine: null, body: 'Keep the total' }],
}

describe('find on the review page', () => {
  it('finds every place in a line, ignoring case unless asked', () => {
    expect(spansOf('cart cartTotal Cart', findPattern('cart', false)!)).toEqual([
      [0, 4],
      [5, 9],
      [15, 19],
    ])
    expect(spansOf('cart cartTotal Cart', findPattern('Cart', true)!)).toEqual([[15, 19]])
    expect(spansOf('a.b axb', findPattern('a.b', false)!)).toEqual([[0, 3]])
    expect(findPattern('', false)).toBeNull()
  })

  it('reads paths, lines and the comments under them in the order the page shows them', () => {
    const { matches } = findMatches([cart], 'cart', false, plain)
    expect(matches).toEqual([
      { kind: 'path', path: 'src/cart.ts', start: 4, end: 8 },
      { kind: 'line', path: 'src/cart.ts', line: 2, start: 6, end: 10 },
      { kind: 'line', path: 'src/cart.ts', line: 3, start: 6, end: 10 },
      { kind: 'line', path: 'src/cart.ts', line: 3, start: 13, end: 17 },
      { kind: 'comment', path: 'src/cart.ts', card: { thread: 't1', comment: 0 }, occurrence: 0 },
      { kind: 'comment', path: 'src/cart.ts', card: { thread: 't1', comment: 1 }, occurrence: 0 },
    ])
    expect(findMatches([cart], 'total', false, plain).matches.map((match) => match.kind)).toEqual(['line', 'comment', 'line'])
  })

  it('leaves out hunk headings and comments on lines the diff does not have', () => {
    const source: FindSource = { ...cart, threads: [thread('gone', 40, ['cart'])], drafts: [] }
    expect(findMatches([source], '@@', false, plain).matches).toEqual([])
    expect(findMatches([source], 'cart', false, plain).matches.some((match) => match.kind === 'comment')).toBe(false)
  })

  it('searches the path of a file GitHub sends no diff for', () => {
    const { matches } = findMatches([{ path: 'logo.png', lines: null, threads: [], drafts: [] }], 'logo', false, plain)
    expect(matches).toEqual([{ kind: 'path', path: 'logo.png', start: 0, end: 4 }])
  })

  it('searches what a comment shows rather than what its markdown hides', () => {
    const source: FindSource = { ...cart, threads: [thread('t1', 2, ['<!-- cart bot -->Looks fine'])], drafts: [] }
    const hidden = (body: string) => body.replace(/<!--[\s\S]*?-->/g, '')
    expect(findMatches([source], 'bot', false, hidden).matches).toEqual([])
  })

  it('stops counting at the limit', () => {
    const lines = parsePatch(`@@ -0,0 +1,${FIND_LIMIT + 5} @@\n${Array.from({ length: FIND_LIMIT + 5 }, () => '+x').join('\n')}`)
    const result = findMatches([{ path: 'a', lines, threads: [], drafts: [] }], 'x', false, plain)
    expect(result.matches).toHaveLength(FIND_LIMIT)
    expect(result.capped).toBe(true)
  })
})
