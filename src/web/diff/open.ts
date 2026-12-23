import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PullDiff, PullState, StackNeighbour } from '../../shared/diff.ts'
import { buildStacks, reviewLine, stackOf } from '../../shared/stacks.ts'
import type { PullRequest } from '../../shared/types.ts'
import { api } from '../api.ts'
import type { ReviewFocus } from '../pr-links.tsx'
import { toastError, toastUnsent } from '../toasts.tsx'
import { unsentOn } from './store.ts'

export type ReviewPage = {
  /** The pull request asked for, which `pr` is once it is known. */
  key: string | null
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
  /** Come back to, so the page opens where it was being read. */
  resumed: boolean
  /** The last pull request that could not be read from GitHub, until another is opened. */
  unreadable: string | null
  /** What to show once the page has loaded, when it was opened from a thread or comment. */
  focus: ReviewFocus | null
  open: (key: string, focus?: ReviewFocus) => void
  step: (key: string) => void
  close: () => void
  /** Closes the page for somewhere else, saying which comments are still to be sent. */
  leave: () => void
  /** Goes back or forward to this pull request, or to none. */
  restore: (key: string | null) => void
  /** Reads a pull request on neither list again, as after a review. */
  reload: () => void
  loadDiff: (pr: PullRequest) => Promise<PullDiff>
}

type Shown = { key: string; switched: boolean; resumed?: boolean; focus?: ReviewFocus }

/**
 * Which pull request the review page shows, and the stack it sits in. Changes are kept while the page is open, by
 * when the pull request last changed, so stepping back and forth along a stack reads each one once.
 * `ready` is false until the lists are known, and `first` is the pull request the page's address names.
 */
export function useReviewPage(prByKey: Map<string, PullRequest>, ready: boolean, first: string | null): ReviewPage {
  const [shown, setShown] = useState<Shown | null>(() => (first ? { key: first, switched: false } : null))
  const [unreadable, setUnreadable] = useState<string | null>(null)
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

  const show = useCallback((next: Shown) => {
    setUnreadable(null)
    setShown(next)
  }, [])

  const readOutside = useCallback(
    (key: string) => {
      api
        .pull(key)
        .then((found) => {
          if (shownKey.current === key) setOutside({ key, pull: found.pull, state: found.state })
        })
        .catch((error: unknown) => {
          if (shownKey.current !== key) return
          setShown(null)
          setUnreadable(key)
          const url = githubUrl(key)
          toastError(error instanceof Error ? error.message : String(error), {
            heading: `Could not open ${key}`,
            onRetry: () => show({ key, switched: false }),
            alsoOffer: url ? { label: 'Open on GitHub', onClick: () => window.open(url, '_blank', 'noreferrer') } : undefined,
          })
        })
    },
    [show],
  )

  const missing = ready && !pr
  useEffect(() => {
    if (shown && missing) readOutside(shown.key)
  }, [shown, missing, readOutside])

  const close = useCallback(() => {
    diffs.current.clear()
    setBelow(null)
    setShown(null)
    setOutside(null)
  }, [])
  const open = useRef<PullRequest[]>([])
  open.current = stack.length > 0 ? stack : pr ? [pr] : []
  const leave = useCallback(() => {
    toastUnsent(unsentOn(open.current))
    close()
  }, [close])

  return {
    key: shown?.key ?? null,
    pr,
    outcome: pr && !prByKey.has(pr.key) && fromOutside && fromOutside.state !== 'open' ? fromOutside.state : null,
    opening: Boolean(shown && !pr),
    stack,
    below: below && below.key === gapKey ? below.prs : [],
    switched: shown?.switched ?? false,
    resumed: shown?.resumed ?? false,
    unreadable,
    focus: shown?.focus ?? null,
    open: useCallback((key: string, focus?: ReviewFocus) => show({ key, switched: false, focus }), [show]),
    step: useCallback((key: string) => show({ key, switched: true }), [show]),
    close,
    leave,
    restore: useCallback(
      (key: string | null) => {
        if (key === shownKey.current) return
        if (key) show({ key, switched: true, resumed: true })
        else leave()
      },
      [show, leave],
    ),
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
