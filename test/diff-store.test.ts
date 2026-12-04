import { describe, expect, it } from 'vitest'
import type { DiffFile } from '../src/shared/diff.ts'
import { patchPrint } from '../src/web/diff/store.ts'

const file = (patch: string): DiffFile => ({ path: 'a.ts', previousPath: null, status: 'modified', additions: 1, deletions: 1, patch })

describe('patchPrint', () => {
  it.each([
    { name: 'keeps its print when a restack moves the hunk', before: '@@ -10,2 +10,2 @@ f\n-a\n+b', after: '@@ -14,2 +15,2 @@ f\n-a\n+b', same: true },
    { name: 'changes its print when a line changes', before: '@@ -10,2 +10,2 @@\n-a\n+b', after: '@@ -10,2 +10,2 @@\n-a\n+c', same: false },
    { name: 'changes its print when a hunk is added', before: '@@ -1 +1 @@\n-a\n+b', after: '@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+d', same: false },
  ])('$name', ({ before, after, same }) => {
    expect(patchPrint(file(before)) === patchPrint(file(after))).toBe(same)
  })
})
