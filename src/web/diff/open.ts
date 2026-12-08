import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PullDiff, PullState, StackNeighbour } from '../../shared/diff.ts'
import { buildStacks, reviewLine, stackOf } from '../../shared/stacks.ts'
import type { PullRequest } from '../../shared/types.ts'
import { api } from '../api.ts'
import type { ReviewFocus } from '../pr-links.tsx'
import { toastError } from '../toasts.tsx'

type ReviewPage = {
  pr: PullRequest | undefined
  /** Set when the pull request is on neither list and has merged or closed. */
  outcome: Exclude<PullState, 'open'> | null
  /** The pull request is on neither list and is still being read. */
  opening: boolean
  /** The stack to move along, closest to the trunk first; empty when the pull request stands alone. */
  stack: PullRequest[]
  /** Open pull requests the stack sits on that are not on the lists, closest to the trunk first. */
  below: StackNeighbour[]
  switched: boolean
  /** What to show once the page has loaded, when it was opened from a thread or comment. */
  focus: ReviewFocus | null
  open: (key: string, focus?: ReviewFocus) => void
  step: (key: string) => void
  close: () => void
  /** Reads a pull request on neither list again, as after a review. */
  reload: () => void
  loadDiff: (pr: PullRequest) => Promise<PullDiff>
}

/**
 * Which pull request the review page shows, and the stack it sits in. Changes are kept while the page is open, by
 * when the pull request last changed, so stepping back and forth along a stack reads each one once.
 */
export function useReviewPage(prByKey: Map<string, PullRequest>): ReviewPage {
  const [shown, setShown] = useState<{ key: string; switched: boolean; focus?: ReviewFocus } | null>(null)
  // A pull request on neither list, read from GitHub when it is opened.
  const [outside, setOutside] = useState<{ key: string; pull: PullRequest; state: PullState } | null>(null)
  const diffs = useRef(new Map<string, Promise<PullDiff>>())
  const listed = useRef(prByKey)
  listed.current = prByKey
  const shownKey = useRef<string | null>(null)
  shownKey.current = shown?.key ?? null
  const fromOutside = shown && outside?.key === shown.key ? outside : null
  const pr = shown ? (prByKey.get(shown.key) ?? fromOutside?.pull) : undefined
  const stacks = useMemo(() => buildStacks([...prByKey.values()]), [prByKey])
  const stack = useMemo(() => {
    if (!pr) return []
    const found = stackOf(stacks, pr.key)
    return found ? reviewLine(found, pr.key) : []
  }, [stacks, pr])

  // Looked up once for each stack while the page is open, as moving along a stack keeps the same bottom.
  const bottom = stack[0]
  const gapKey = bottom && bottom.baseRef !== bottom.defaultBranch ? bottom.key : null
  const [below, setBelow] = useState<{ key: string; prs: StackNeighbour[] } | null>(null)
  useEffect(() => {
    if (!gapKey || below?.key === gapKey) return
    let cancel = false
    api
      .stackBelow(gapKey)
      .then(({ below: prs }) => {
        if (!cancel) setBelow({ key: gapKey, prs })
      })
      .catch(() => {
        // The strip still names the branch the stack sits on.
      })
    return () => {
      cancel = true
    }
  }, [gapKey, below?.key])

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

  const readOutside = useCallback((key: string) => {
    api
      .pull(key)
      .then((found) => {
        if (shownKey.current === key) setOutside({ key, pull: found.pull, state: found.state })
      })
      .catch((error: unknown) => {
        if (shownKey.current !== key) return
        setShown(null)
        const url = githubUrl(key)
        toastError(error instanceof Error ? error.message : String(error), {
          heading: `Could not open ${key}`,
          onRetry: () => {
            setShown({ key, switched: false })
            readOutside(key)
          },
          alsoOffer: url ? { label: 'Open on GitHub', onClick: () => window.open(url, '_blank', 'noreferrer') } : undefined,
        })
      })
  }, [])

  const show = useCallback(
    (key: string, switched: boolean, focus?: ReviewFocus) => {
      setShown({ key, switched, focus })
      if (!listed.current.has(key)) readOutside(key)
    },
    [readOutside],
  )

  return {
    pr,
    outcome: pr && !prByKey.has(pr.key) && fromOutside && fromOutside.state !== 'open' ? fromOutside.state : null,
    opening: Boolean(shown && !pr),
    stack,
    below: below && below.key === gapKey ? below.prs : [],
    switched: shown?.switched ?? false,
    focus: shown?.focus ?? null,
    open: useCallback((key: string, focus?: ReviewFocus) => show(key, false, focus), [show]),
    step: useCallback((key: string) => show(key, true), [show]),
    close: useCallback(() => {
      diffs.current.clear()
      setBelow(null)
      setShown(null)
      setOutside(null)
    }, []),
    reload: useCallback(() => {
      const key = shownKey.current
      if (key && !listed.current.has(key)) readOutside(key)
    }, [readOutside]),
    loadDiff,
  }
}

function githubUrl(key: string): string | null {
  const match = /^([^/]+\/[^#]+)#(\d+)$/.exec(key)
  return match ? `https://github.com/${match[1]}/pull/${match[2]}` : null
}
