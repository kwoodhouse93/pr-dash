import { useCallback, useState } from 'react'
import type { DiffFile, DraftComment } from '../../shared/diff.ts'
import type { Composer } from './file.tsx'

// What the review page keeps in this browser: the review being written, the files marked viewed, and how the
// diff is laid out. None of it goes to the server until the review is sent.

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

export type Drafts = { headSha: string; body: string; comments: DraftComment[] }

export const EMPTY_DRAFTS: Drafts = { headSha: '', body: '', comments: [] }

function draftKey(prKey: string): string {
  return `pr-dash:review-draft:${prKey}`
}

function readDrafts(prKey: string): Drafts {
  const raw = readJson(draftKey(prKey)) as Partial<Drafts> | null
  if (!raw || typeof raw.headSha !== 'string' || !Array.isArray(raw.comments)) return EMPTY_DRAFTS
  return { headSha: raw.headSha, body: typeof raw.body === 'string' ? raw.body : '', comments: raw.comments }
}

/** How many comments are waiting to be sent on a pull request, written on any commit. */
export function pendingCount(prKey: string): number {
  return readDrafts(prKey).comments.length
}

/** Which of these pull requests have comments waiting to be sent, and how many. */
export function unsentOn(prs: { key: string; number: number }[]): { number: number; count: number }[] {
  return prs.map((pr) => ({ number: pr.number, count: pendingCount(pr.key) })).filter((pr) => pr.count > 0)
}

/** The review being written, kept until it is sent so closing the page loses nothing. */
export function useDrafts(prKey: string): [Drafts, (next: Drafts) => void] {
  const [drafts, setDrafts] = useState(() => readDrafts(prKey))
  function save(next: Drafts) {
    setDrafts(next)
    if (next.comments.length === 0 && !next.body.trim()) localStorage.removeItem(draftKey(prKey))
    else localStorage.setItem(draftKey(prKey), JSON.stringify(next))
  }
  return [drafts, save]
}

/**
 * A short fingerprint of a file's diff, so a file marked viewed comes back unviewed once it changes. The line numbers
 * in hunk headings are left out: restacking onto a parent that moved lines shifts them without changing this diff.
 */
export function patchPrint(file: DiffFile): string {
  const patch = file.patch?.replace(/^@@ [^@]*@@/gm, '@@')
  const text = `${file.status}\n${patch ?? `${file.additions}/${file.deletions}`}`
  let hash = 5381
  for (let at = 0; at < text.length; at += 1) hash = ((hash << 5) + hash + text.charCodeAt(at)) | 0
  return (hash >>> 0).toString(36)
}

function viewedKey(prKey: string): string {
  return `pr-dash:viewed:${prKey}`
}

/** The files marked viewed, by path, with the fingerprint of the diff that was viewed. */
export function useViewed(prKey: string): [Record<string, string>, (file: DiffFile, viewed: boolean) => void] {
  const [viewed, setViewed] = useState<Record<string, string>>(() => {
    const raw = readJson(viewedKey(prKey))
    return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {}
  })
  function mark(file: DiffFile, on: boolean) {
    setViewed((current) => {
      const next = { ...current }
      if (on) next[file.path] = patchPrint(file)
      else delete next[file.path]
      if (Object.keys(next).length === 0) localStorage.removeItem(viewedKey(prKey))
      else localStorage.setItem(viewedKey(prKey), JSON.stringify(next))
      return next
    })
  }
  return [viewed, mark]
}

export function isViewed(viewed: Record<string, string>, file: DiffFile): boolean {
  return viewed[file.path] === patchPrint(file)
}

/** Where a pull request was being read, for coming back to it. Kept until the page is loaded again. */
export type ReadingPlace = {
  headSha: string
  /** The file at the top, and how far into it. */
  path: string | null
  offset: number
  open: Set<string>
  tab: string
  /** The comment box that was open, with what had been typed in it as `initial`. */
  composer: Composer | null
}

export const readingPlaces = new Map<string, ReadingPlace>()

export type DiffLayout = 'split' | 'unified'

/**
 * The review page's settings. `talk` is the comments panel; `whitespace` shows whitespace-only changes; `matchCase` makes
 * find tell capitals apart; widths are in pixels.
 */
export type DiffPrefs = { layout: DiffLayout; whitespace: boolean; tree: boolean; talk: boolean; matchCase: boolean; treeWidth: number; talkWidth: number }

export const PANEL_WIDTH = {
  tree: { min: 180, max: 520, start: 272 },
  talk: { min: 320, max: 720, start: 420 },
} as const

function width(raw: unknown, { min, max, start }: { min: number; max: number; start: number }): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.round(raw))) : start
}

const PREFS_KEY = 'pr-dash:diff-prefs'

/** Side by side when there is room for two columns of code, one column otherwise, until one is chosen. */
export function useDiffPrefs(): [DiffPrefs, (next: Partial<DiffPrefs>) => void] {
  const [prefs, setPrefs] = useState<DiffPrefs>(() => {
    const raw = readJson(PREFS_KEY) as Partial<DiffPrefs> | null
    const wide = typeof window !== 'undefined' && window.innerWidth >= 1200
    return {
      layout: raw?.layout === 'split' || raw?.layout === 'unified' ? raw.layout : wide ? 'split' : 'unified',
      whitespace: typeof raw?.whitespace === 'boolean' ? raw.whitespace : true,
      tree: typeof raw?.tree === 'boolean' ? raw.tree : true,
      talk: raw?.talk === true,
      matchCase: raw?.matchCase === true,
      treeWidth: width(raw?.treeWidth, PANEL_WIDTH.tree),
      talkWidth: width(raw?.talkWidth, PANEL_WIDTH.talk),
    }
  })
  const change = useCallback((next: Partial<DiffPrefs>) => {
    setPrefs((current) => {
      const merged = { ...current, ...next }
      localStorage.setItem(PREFS_KEY, JSON.stringify(merged))
      return merged
    })
  }, [])
  return [prefs, change]
}
