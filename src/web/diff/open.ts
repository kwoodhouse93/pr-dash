import { useCallback, useMemo, useRef, useState } from 'react'
import type { PullDiff } from '../../shared/diff.ts'
import { buildStacks, reviewLine, stackOf } from '../../shared/stacks.ts'
import type { PullRequest } from '../../shared/types.ts'
import { api } from '../api.ts'

type ReviewPage = {
  pr: PullRequest | undefined
  /** The stack to move along, closest to the trunk first; empty when the pull request stands alone. */
  stack: PullRequest[]
  switched: boolean
  open: (key: string) => void
  step: (key: string) => void
  close: () => void
  loadDiff: (pr: PullRequest) => Promise<PullDiff>
}

/**
 * Which pull request the review page shows, and the stack it sits in. Changes are kept while the page is open, by
 * when the pull request last changed, so stepping back and forth along a stack reads each one once.
 */
export function useReviewPage(prByKey: Map<string, PullRequest>): ReviewPage {
  const [shown, setShown] = useState<{ key: string; switched: boolean } | null>(null)
  const diffs = useRef(new Map<string, Promise<PullDiff>>())
  const pr = shown ? prByKey.get(shown.key) : undefined
  const stacks = useMemo(() => buildStacks([...prByKey.values()]), [prByKey])
  const stack = useMemo(() => {
    if (!pr) return []
    const found = stackOf(stacks, pr.key)
    return found ? reviewLine(found, pr.key) : []
  }, [stacks, pr])

  const loadDiff = useCallback((item: PullRequest) => {
    const key = `${item.key}@${item.updatedAt}`
    let read = diffs.current.get(key)
    if (!read) {
      read = api.pullDiff(item.key)
      read.catch(() => diffs.current.delete(key))
      diffs.current.set(key, read)
    }
    return read
  }, [])

  return {
    pr,
    stack,
    switched: shown?.switched ?? false,
    open: useCallback((key: string) => setShown({ key, switched: false }), []),
    step: useCallback((key: string) => setShown({ key, switched: true }), []),
    close: useCallback(() => {
      diffs.current.clear()
      setShown(null)
    }, []),
    loadDiff,
  }
}
