import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/400-italic.css'
import '@fontsource/jetbrains-mono/600.css'
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  anchorLabel,
  anchorRows,
  type DiffAnchor,
  type DiffFile,
  type DiffLine,
  type DraftComment,
  fileTree,
  ignoreWhitespace,
  parsePatch,
  type PullDiff,
  type ReviewEvent,
  reviewProblem,
  spanAnchor,
  treeOrder,
  type StackNeighbour,
} from '../../shared/diff.ts'
import type { FeedbackPayload, FeedbackThread } from '../../shared/feedback.ts'
import { fitTour, type PlacedStep, tourState } from '../../shared/tour.ts'
import type { PullRequest } from '../../shared/types.ts'
import { api } from '../api.ts'
import { displayBody, FeedbackList, feedbackTarget, type ThreadLocator, useFeedbackCounts, useViewer } from '../feedback.tsx'
import { formatCount } from '../format.ts'
import { ApprovalNeeded } from '../approval-pill.tsx'
import { Icon } from '../icons.tsx'
import { CloseButton } from '../menus.tsx'
import { useClosing } from '../motion.tsx'
import { prHref, type ReviewFocus, usePrLinkHost } from '../pr-links.tsx'
import { dismiss, fold } from '../sounds.ts'
import { toastSuccess, toastUnsent } from '../toasts.tsx'
import { type Composer, type DiffActions, DiffActionsContext, FileDiff, LARGE_FILE_LINES, patchLines } from './file.tsx'
import { cardElement, clearMatches, type FindMatch, type FindResult, findMatches, findPattern, matchElements, paintMatches } from './find.ts'
import { FindBar } from './find-bar.tsx'
import { Resizer } from './resize.tsx'
import { EMPTY_DRAFTS, isViewed, PANEL_WIDTH, pendingCount, readingPlaces, unsentOn, useDiffPrefs, useDrafts, useViewed } from './store.ts'
import { reviewMark, StackStrip } from './stack-strip.tsx'
import { About } from './about.tsx'
import { FileTree } from './tree.tsx'
import { TourFiles, TourPanel, useStoredTour } from './tour.tsx'
import { MarkdownEditor } from '../editor/markdown-editor.tsx'
import { isTyping, typedText } from '../typing.ts'

/** Past this many lines in all, the files further down wait to be opened. */
const OPEN_TOTAL_LINES = 6000

const TALK_OUT_MS = 140

type PanelTab = 'about' | 'tour' | 'comments'

const PANEL_TABS: { tab: PanelTab; label: string; key: string }[] = [
  { tab: 'about', label: 'About', key: 'I' },
  { tab: 'tour', label: 'Tour', key: 'T' },
  { tab: 'comments', label: 'Comments', key: 'C' },
]

const EMPTY_THREADS: FeedbackThread[] = []
const EMPTY_COMMENTS: DraftComment[] = []
const NO_STEPS: PlacedStep[] = []
const NO_MATCHES: FindResult = { matches: [], capped: false }

/** How long find waits after a key before searching again. */
const FIND_WAIT_MS = 100

type DiffViewProps = {
  pr: PullRequest
  onClose: () => void
  onReviewed: () => Promise<void>
  /** The stack to review along, closest to the trunk first, when the pull request is in one. */
  stack?: PullRequest[]
  below?: StackNeighbour[]
  onOpen?: (key: string) => void
  /** Reads a pull request's changes; the table caches them so moving along a stack is quick. */
  loadDiff?: (pr: PullRequest) => Promise<PullDiff>
  /** Opened from another pull request in its stack, so the page is already up and does not slide in. */
  switched?: boolean
  /** Come back to with Back or Forward, so it opens where it was being read. */
  resumed?: boolean
  /** A pull request on neither list that has merged or closed. */
  outcome?: 'merged' | 'closed' | null
  /** A thread or comment to show once the changes and comments have loaded. */
  focus?: ReviewFocus | null
}

const readDiff = (pr: PullRequest) => api.pullDiff(pr.key)

/** A pull request's changes over the whole window, to read file by file and review. */
export function DiffView({
  pr,
  onClose,
  onReviewed,
  stack = [],
  below = [],
  onOpen,
  loadDiff = readDiff,
  switched = false,
  resumed = false,
  outcome = null,
  focus = null,
}: DiffViewProps) {
  const viewer = useViewer()
  const onCounts = useFeedbackCounts()
  const host = usePrLinkHost()
  const [diff, setDiff] = useState<PullDiff | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<FeedbackPayload | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [composer, setComposer] = useState<Composer | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [reviewByKey, setReviewByKey] = useState(false)
  const [active, setActive] = useState<string | null>(null)
  const [drafts, saveDrafts] = useDrafts(pr.key)
  const [viewedFiles, markViewed] = useViewed(pr.key)
  const [prefs, setPrefs] = useDiffPrefs()
  const [closing, shut] = useClosing(onClose, 170)
  // Unsent comments are kept, but are easy to forget once the page is gone.
  const close = useCallback(() => {
    toastUnsent(unsentOn(stack.length > 0 ? stack : [pr]))
    shut()
  }, [stack, pr, shut])
  const tourNow = useMemo(() => tourState(pr.agentSessions ?? [], pr.tour ?? null), [pr.agentSessions, pr.tour])
  const storedTour = useStoredTour(pr)
  // A pull request still waiting on your first review opens on what it is for: its tour when it has one.
  const [firstLook] = useState(() => reviewMark(pr, viewer) === 'unreviewed')
  const [kept] = useState(() => (resumed ? readingPlaces.get(pr.key) : undefined))
  const [tab, setTab] = useState<PanelTab>((kept?.tab as PanelTab | undefined) ?? (firstLook ? (tourNow.kind === 'ready' ? 'tour' : 'about') : 'comments'))
  useEffect(() => {
    if (firstLook && !kept) setPrefs({ talk: true })
  }, [firstLook, kept, setPrefs])
  const [talkLeaving, setTalkLeaving] = useState(false)
  const hidePanel = useCallback(() => {
    setTalkLeaving(true)
    window.setTimeout(() => {
      setPrefs({ talk: false })
      setTalkLeaving(false)
    }, TALK_OUT_MS)
  }, [setPrefs])
  // Asking for the tab already showing puts the panel away.
  const showPanel = useCallback(
    (next: PanelTab) => {
      if (prefs.talk && tab === next) return hidePanel()
      setTab(next)
      if (!prefs.talk) setPrefs({ talk: true })
    },
    [prefs.talk, tab, hidePanel, setPrefs],
  )
  // The composer marks lines by where they sit in the diff, which moves when whitespace-only changes fold away.
  const toggleWhitespace = useCallback(() => {
    const whitespace = !prefs.whitespace
    setPrefs({ whitespace })
    setComposer((current) => {
      const patch = current && diff?.files.find((file) => file.path === current.path)?.patch
      if (!current || !patch) return current
      const parsed = parsePatch(patch)
      const rows = anchorRows(whitespace ? parsed : ignoreWhitespace(parsed), { ...current.anchor, side: current.side })
      return rows ? { ...current, origin: rows.from, ...rows } : null
    })
  }, [prefs.whitespace, setPrefs, diff])
  const treePanel = useRef<HTMLDivElement>(null)
  const talkPanel = useRef<HTMLElement>(null)
  const targets = useMemo(() => [feedbackTarget(pr)], [pr])
  const main = useRef<HTMLDivElement>(null)
  const sections = useRef(new Map<string, HTMLElement>())
  // One callback for each file, so a file is not redrawn just because the page was.
  const sectionRefs = useRef(new Map<string, (node: HTMLElement | null) => void>())
  const sectionRef = (path: string) => {
    let ref = sectionRefs.current.get(path)
    if (!ref) {
      ref = (node) => {
        if (node) sections.current.set(path, node)
        else sections.current.delete(path)
      }
      sectionRefs.current.set(path, ref)
    }
    return ref
  }
  const texts = useRef(new Map<string, Promise<string[]>>())

  const tree = useMemo(() => (diff ? fileTree(diff.files) : []), [diff])
  const tour = useMemo(() => (storedTour && diff ? fitTour(storedTour, diff) : null), [storedTour, diff])
  const files = useMemo(() => (tour ? tour.order.map((stop) => stop.file) : treeOrder(tree)), [tree, tour])
  const whatByPath = useMemo(() => new Map(tour?.order.map((stop) => [stop.file.path, stop.what]) ?? []), [tour])
  const stepsByPath = useMemo(() => {
    const map = new Map<string, PlacedStep[]>()
    for (const step of tour?.steps ?? []) map.set(step.path, [...(map.get(step.path) ?? []), step])
    return map
  }, [tour])
  const [stepId, setStepId] = useState<string | null>(null)
  const reading = tour?.steps.find((step) => step.id === stepId) ?? null
  // Drafts belong to the commit they were written on. Once the branch moves, their lines may mean something else.
  const stale = diff !== null && drafts.comments.length > 0 && drafts.headSha !== diff.headSha
  const placed = stale ? EMPTY_COMMENTS : drafts.comments
  const own = viewer !== null && viewer === pr.author
  const viewedCount = files.filter((file) => isViewed(viewedFiles, file)).length

  const threadsByPath = useMemo(() => {
    const map = new Map<string, FeedbackThread[]>()
    for (const thread of feedback?.detail.threads ?? []) {
      if (thread.isOutdated || thread.line === null || !thread.path) continue
      map.set(thread.path, [...(map.get(thread.path) ?? []), thread])
    }
    return map
  }, [feedback])
  const draftsByPath = useMemo(() => {
    const map = new Map<string, DraftComment[]>()
    for (const draft of placed) map.set(draft.path, [...(map.get(draft.path) ?? []), draft])
    return map
  }, [placed])
  const talk = useMemo(() => {
    const map = new Map<string, number>()
    for (const [path, list] of threadsByPath) map.set(path, list.length)
    for (const [path, list] of draftsByPath) map.set(path, (map.get(path) ?? 0) + list.length)
    return map
  }, [threadsByPath, draftsByPath])

  const place = stack.findIndex((item) => item.key === pr.key)
  const down = place > 0 ? stack[place - 1] : undefined
  const up = place >= 0 ? stack[place + 1] : undefined

  useEffect(() => {
    let cancel = false
    loadDiff(pr)
      .then((loaded) => {
        if (cancel) return
        setDiff(loaded)
        if (up) loadDiff(up).catch(() => {})
        const shown = new Set<string>()
        let total = 0
        for (const file of treeOrder(fileTree(loaded.files))) {
          const lines = patchLines(file)
          total += lines
          if (isViewed(viewedFiles, file) || file.status === 'removed') continue
          if (lines <= LARGE_FILE_LINES && total <= OPEN_TOTAL_LINES) shown.add(file.path)
        }
        if (kept?.headSha !== loaded.headSha) return setOpen(shown)
        setOpen(new Set(kept.open))
        const patch = kept.composer && loaded.files.find((file) => file.path === kept.composer?.path)?.patch
        if (kept.composer && patch) composeAt(kept.composer.path, shownLines(patch), kept.composer.anchor, kept.composer.draftId, kept.composer.initial)
      })
      .catch((caught: unknown) => {
        if (!cancel) setError(caught instanceof Error ? caught.message : 'Could not load the changes')
      })
    api
      .pullFeedback(pr.key)
      .then((payload) => {
        if (cancel) return
        setFeedback(payload)
        onCounts(pr.key, payload.counts)
      })
      .catch(() => {
        // The diff is still worth reading without its threads.
      })
    return () => {
      cancel = true
    }
    // Which files were viewed is read once, when the diff arrives; marking one later folds it by itself.
  }, [pr.key, onCounts])

  const jump = useCallback((path: string) => {
    setOpen((current) => (current.has(path) ? current : new Set([...current, path])))
    requestAnimationFrame(() => {
      const section = sections.current.get(path)
      const scroller = main.current
      if (section && scroller) scroller.scrollTo({ top: section.offsetTop - 8, behavior: 'smooth' })
      setActive(path)
    })
  }, [])

  /** Opens a file and brings the card matching `selector` in it to the middle, or the file's top when the card is not drawn. */
  const showCard = useCallback(
    (path: string, selector: string, flash: boolean) => {
      setOpen((current) => (current.has(path) ? current : new Set([...current, path])))
      setActive(path)
      // Twice, so a file that was folded has been drawn first.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const card = main.current?.querySelector(selector)
          if (!card) return jump(path)
          card.scrollIntoView({ block: 'center', behavior: 'smooth' })
          if (flash) card.animate?.([{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 2px transparent' }], { duration: 1400, easing: 'ease-in' })
        }),
      )
    },
    [jump],
  )
  const showThread = useCallback(
    (thread: FeedbackThread) => {
      if (thread.path) showCard(thread.path, `[data-thread="${CSS.escape(thread.id)}"]`, true)
    },
    [showCard],
  )
  const showStep = useCallback(
    (step: PlacedStep) => {
      setStepId(step.id)
      showCard(step.path, `[data-step="${CSS.escape(step.id)}"]`, false)
    },
    [showCard],
  )
  /** Goes `by` steps from this one, or to the first or last step when none is being read. */
  const moveStep = useCallback(
    (from: string | null, by: -1 | 0 | 1) => {
      const steps = tour?.steps ?? []
      const at = steps.findIndex((step) => step.id === from)
      const next = at < 0 ? steps.at(by < 0 ? -1 : 0) : steps[Math.min(steps.length - 1, Math.max(0, at + by))]
      if (next) showStep(next)
    },
    [tour, showStep],
  )

  // Threads that sit on a line of a file shown here, which the comments panel can take you to.
  const locate = useCallback<ThreadLocator>(
    (thread) =>
      thread.path && threadsByPath.get(thread.path)?.some((item) => item.id === thread.id) && files.some((file) => file.path === thread.path)
        ? () => showThread(thread)
        : null,
    [threadsByPath, files, showThread],
  )

  // Opened from a thread or comment elsewhere: go to its lines when they are in the diff, or else to it in the comments.
  const [focusing, setFocusing] = useState(focus)
  useEffect(() => {
    if (!focusing || !diff || !feedback) return
    setFocusing(null)
    const thread = focusing.kind === 'thread' ? feedback.detail.threads.find((item) => item.id === focusing.id) : undefined
    const show = thread ? locate(thread) : null
    if (show) return show()
    setTab('comments')
    setPrefs({ talk: true })
    // Twice, so the panel has opened and laid out its cards first.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const card = document.querySelector(`#dv-panel-comments [data-${focusing.kind}="${CSS.escape(focusing.id)}"]`)
        if (!card) return
        card.scrollIntoView({ block: 'center', behavior: 'smooth' })
        card.animate?.([{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 2px transparent' }], { duration: 1400, easing: 'ease-in' })
      }),
    )
  }, [focusing, diff, feedback, locate, setPrefs])

  // The file whose header has reached the top is the one being read.
  useEffect(() => {
    const scroller = main.current
    if (!scroller || files.length === 0) return
    let frame = 0
    const update = () => {
      frame = 0
      const top = scroller.scrollTop + 24
      let current = files[0]?.path ?? null
      for (const file of files) {
        const section = sections.current.get(file.path)
        if (!section) continue
        if (section.offsetTop <= top) current = file.path
        else break
      }
      setActive(current)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [files])

  // Kept as it changes, since by the time the page closes there is nothing left to measure.
  const typed = useRef('')
  const settling = useRef(kept !== undefined)
  const keepPlace = useRef(() => {})
  keepPlace.current = () => {
    const scroller = main.current
    if (!diff || !scroller || settling.current) return
    const section = active ? sections.current.get(active) : undefined
    readingPlaces.set(pr.key, {
      headSha: diff.headSha,
      path: active,
      offset: scroller.scrollTop - (section?.offsetTop ?? 0),
      open,
      tab,
      composer: composer && typed.current.trim() ? { ...composer, dragging: false, initial: typed.current } : null,
    })
  }
  useEffect(() => keepPlace.current(), [diff, active, open, tab, composer])
  useEffect(() => {
    const scroller = main.current
    const keep = () => keepPlace.current()
    scroller?.addEventListener('scroll', keep, { passive: true })
    return () => scroller?.removeEventListener('scroll', keep)
  }, [])
  // Comments and a tour arrive after the changes and move them, so the place is found again after each, until you move.
  useEffect(() => {
    if (!kept || !settling.current || files.length === 0) return
    // Twice, so the files have been drawn at the height they open at.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const section = kept.path ? sections.current.get(kept.path) : undefined
        if (settling.current && section && main.current) main.current.scrollTop = section.offsetTop + kept.offset
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [kept, files, feedback])
  useEffect(() => {
    const settle = () => {
      settling.current = false
    }
    const moves = ['wheel', 'pointerdown', 'keydown'] as const
    for (const move of moves) window.addEventListener(move, settle, { capture: true, passive: true })
    return () => {
      for (const move of moves) window.removeEventListener(move, settle, { capture: true })
    }
  }, [])

  // Find reads the diff as loaded, so folded files are searched too, and opens the file a match is in.
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [searched, setSearched] = useState('')
  const [at, setAt] = useState(-1)
  const findInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const timer = window.setTimeout(() => setSearched(query), query ? FIND_WAIT_MS : 0)
    return () => window.clearTimeout(timer)
  }, [query])
  const pattern = useMemo(() => (finding ? findPattern(searched, prefs.matchCase) : null), [finding, searched, prefs.matchCase])
  const parsed = useMemo(() => {
    if (!finding) return null
    return new Map(files.map((file) => [file.path, file.patch ? (prefs.whitespace ? parsePatch(file.patch) : ignoreWhitespace(parsePatch(file.patch))) : null]))
  }, [finding, files, prefs.whitespace])
  const found = useMemo(() => {
    if (!parsed || !searched) return NO_MATCHES
    const sources = files.map((file) => ({
      path: file.path,
      lines: parsed.get(file.path) ?? null,
      threads: threadsByPath.get(file.path) ?? EMPTY_THREADS,
      drafts: draftsByPath.get(file.path) ?? EMPTY_COMMENTS,
    }))
    return findMatches(sources, searched, prefs.matchCase, displayBody)
  }, [parsed, files, searched, prefs.matchCase, threadsByPath, draftsByPath])

  const reveal = useCallback((match: FindMatch) => {
    const path = match.path
    if (match.kind !== 'path') setOpen((current) => (current.has(path) ? current : new Set([...current, path])))
    // Twice, so a file that was folded has been drawn first.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const scroller = main.current
        const section = sections.current.get(path)
        if (!scroller || !section) return
        setActive(path)
        if (match.kind === 'path') return scroller.scrollTo({ top: section.offsetTop - 8 })
        if (match.kind === 'comment') {
          // A resolved thread is folded and a long comment cut short; open what hides the match.
          const card = cardElement(section, match.card)
          card?.querySelector<HTMLElement>(':scope > .thread-file .thread-toggle[aria-expanded="false"]')?.click()
          if (card && 'thread' in match.card) {
            card.querySelectorAll('.thread-comment')[match.card.comment]?.querySelector<HTMLElement>('.comment-fold[aria-expanded="false"]')?.click()
          }
        }
        matchElements(scroller, match).at(-1)?.scrollIntoView({ block: 'center' })
      }),
    )
  }, [])

  // A new search starts at the file being read; the same search, redrawn after a comment or a whitespace change, stays put.
  const searchKey = useRef('')
  const activeRef = useRef(active)
  activeRef.current = active
  useEffect(() => {
    const key = `${searched}\u0000${prefs.matchCase}`
    const fresh = searchKey.current !== key
    searchKey.current = key
    const { matches } = found
    if (matches.length === 0) return setAt(-1)
    if (!fresh) return setAt((current) => Math.min(Math.max(current, 0), matches.length - 1))
    const order = new Map(files.map((file, index) => [file.path, index]))
    const here = order.get(activeRef.current ?? '') ?? 0
    const first = Math.max(
      0,
      matches.findIndex((match) => (order.get(match.path) ?? 0) >= here),
    )
    setAt(first)
    const match = matches[first]
    if (match) reveal(match)
  }, [found, files, searched, prefs.matchCase, reveal])

  const stepFind = useCallback(
    (by: 1 | -1) => {
      const { matches } = found
      if (matches.length === 0) return
      const next = (Math.max(at, 0) + (at < 0 && by > 0 ? 0 : by) + matches.length) % matches.length
      setAt(next)
      const match = matches[next]
      if (match) reveal(match)
    },
    [found, at, reveal],
  )
  const openFind = useCallback(() => {
    setFinding(true)
    requestAnimationFrame(() => {
      findInput.current?.focus()
      findInput.current?.select()
    })
  }, [])
  const closeFind = useCallback(() => {
    setFinding(false)
    searchKey.current = ''
  }, [])

  // Matches are painted over what is drawn, and again whenever more of the diff is drawn.
  useEffect(() => {
    const root = main.current
    if (!finding || !root || found.matches.length === 0) return clearMatches()
    let frame = 0
    const paint = () => {
      frame = 0
      paintMatches(root, found.matches, found.matches[at] ?? null, pattern)
    }
    paint()
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(paint)
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      if (frame) cancelAnimationFrame(frame)
      clearMatches()
    }
  }, [finding, found, at, pattern])

  const setViewed = useCallback(
    (file: DiffFile, on: boolean) => {
      markViewed(file, on)
      setOpen((current) => {
        const next = new Set(current)
        if (on) next.delete(file.path)
        else next.add(file.path)
        return next
      })
    },
    [markViewed],
  )

  // A press anywhere outside the review panel puts it away; what was written in it is kept.
  useEffect(() => {
    if (!reviewing) return
    const onDown = (event: MouseEvent) => {
      if (event.target instanceof Element && !event.target.closest('.dv-review-anchor')) setReviewing(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [reviewing])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = (event.metaKey || event.ctrlKey) && !event.altKey
      const letter = event.key.toLowerCase()
      if (mod && !event.shiftKey && letter === 'f') {
        event.preventDefault()
        event.stopPropagation()
        openFind()
        return
      }
      if (mod && letter === 'g' && finding) {
        event.preventDefault()
        stepFind(event.shiftKey ? -1 : 1)
        return
      }
      if (event.key === 'Escape') {
        if (document.querySelector('.popover')) return
        if (finding && (event.target === findInput.current || !typedText(event.target).trim())) {
          event.stopPropagation()
          dismiss()
          closeFind()
          return
        }
        if (typedText(event.target).trim()) return
        event.stopPropagation()
        if (reviewing) return setReviewing(false)
        dismiss()
        close()
        return
      }
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      const step = event.key === '[' ? down : event.key === ']' ? up : undefined
      if (step && onOpen) {
        event.preventDefault()
        onOpen(step.key)
        return
      }
      if (event.key === 'c' || event.key === 'i' || event.key === 't') {
        event.preventDefault()
        showPanel(event.key === 'c' ? 'comments' : event.key === 't' ? 'tour' : 'about')
        return
      }
      if ((event.key === 'n' || event.key === 'p') && tour?.steps.length) {
        event.preventDefault()
        moveStep(stepId, event.key === 'n' ? 1 : -1)
        return
      }
      if (event.key === 'f') {
        event.preventDefault()
        setPrefs({ tree: !prefs.tree })
        return
      }
      if (event.key === 'w') {
        event.preventDefault()
        toggleWhitespace()
        return
      }
      if (event.key === 'r' && diff) {
        event.preventDefault()
        setReviewByKey(!reviewing)
        setReviewing(!reviewing)
        return
      }
      if (files.length === 0) return
      const at = Math.max(
        0,
        files.findIndex((file) => file.path === active),
      )
      if (event.key === 'j' || event.key === 'k') {
        event.preventDefault()
        const next = files[Math.min(files.length - 1, Math.max(0, at + (event.key === 'j' ? 1 : -1)))]
        if (next) jump(next.path)
      } else if (event.key === 'v') {
        const file = files[at]
        if (!file) return
        event.preventDefault()
        const on = !isViewed(viewedFiles, file)
        setViewed(file, on)
        const next = files[at + 1]
        if (on && next) jump(next.path)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [
    close,
    reviewing,
    files,
    active,
    jump,
    viewedFiles,
    setViewed,
    down,
    up,
    onOpen,
    showPanel,
    setPrefs,
    prefs.tree,
    diff,
    toggleWhitespace,
    finding,
    openFind,
    closeFind,
    stepFind,
    tour,
    stepId,
    moveStep,
  ])

  async function applyFeedback(payload: FeedbackPayload) {
    setFeedback(payload)
    onCounts(pr.key, payload.counts)
  }

  const dragging = composer?.dragging ?? false
  useEffect(() => {
    if (!dragging) return
    const drop = () => setComposer((current) => current && { ...current, dragging: false })
    window.addEventListener('pointerup', drop)
    window.addEventListener('pointercancel', drop)
    return () => {
      window.removeEventListener('pointerup', drop)
      window.removeEventListener('pointercancel', drop)
    }
  }, [dragging])

  /** The lines of a patch as they are drawn, with whitespace-only changes folded or not. */
  function shownLines(patch: string): DiffLine[] {
    return prefs.whitespace ? parsePatch(patch) : ignoreWhitespace(parsePatch(patch))
  }

  /** Opens the comment box on these lines, to write a new comment or change the pending one with this id. */
  function composeAt(path: string, lines: DiffLine[], anchor: DiffAnchor, draftId: string | null, initial = '') {
    const rows = anchorRows(lines, anchor)
    if (!rows) return
    const { side, line, startLine } = anchor
    typed.current = initial
    setComposer({
      path,
      side,
      origin: rows.from,
      ...rows,
      anchor: { path, side, line, startLine },
      draftId,
      initial,
      dragging: false,
    })
  }

  const actions: DiffActions = {
    prKey: pr.key,
    prUrl: pr.url,
    onLine: (path, lines, index, side, extend, drag) => {
      const origin = extend && composer?.path === path && composer.side === side && composer.draftId === null ? composer.origin : index
      const anchor = spanAnchor(path, lines, origin, index, side)
      if (!anchor) return
      typed.current = ''
      const [from, to] = anchor.startLine === null ? [index, index] : [Math.min(origin, index), Math.max(origin, index)]
      setComposer({ path, side, origin: anchor.startLine === null ? index : origin, from, to, anchor, draftId: null, initial: '', dragging: drag })
    },
    onDragOver: (path, lines, index, side) => {
      if (!composer?.dragging || composer.path !== path || composer.side !== side) return
      // A line the range cannot reach, on another hunk, leaves the range as it was rather than starting again.
      const anchor = spanAnchor(path, lines, composer.origin, index, side)
      if (!anchor || (anchor.startLine === null && index !== composer.origin)) return
      setComposer({ ...composer, from: Math.min(composer.origin, index), to: Math.max(composer.origin, index), anchor })
    },
    onEdit: (path, lines, draft) => composeAt(path, lines, draft, draft.id, draft.body),
    tourLength: tour?.steps.length ?? 0,
    onStep: moveStep,
    onStepComment: (path, lines, step) => composeAt(path, lines, step, null),
    onDelete: (id) => saveDrafts({ ...drafts, comments: drafts.comments.filter((item) => item.id !== id) }),
    onCancel: () => setComposer(null),
    onTyped: (text) => {
      typed.current = text
      keepPlace.current()
    },
    onSave: (text) => {
      if (!composer || !diff) return
      const comment: DraftComment = { ...composer.anchor, id: composer.draftId ?? crypto.randomUUID(), body: text }
      const rest = drafts.comments.filter((item) => item.id !== comment.id)
      saveDrafts({ ...drafts, headSha: diff.headSha, comments: [...rest, comment] })
      setComposer(null)
    },
    onCommentNow: async (text) => {
      if (!composer || !diff) return
      await api.submitReview({ key: pr.key, commitId: diff.headSha, event: 'COMMENT', body: '', comments: [{ ...composer.anchor, id: 'now', body: text }] })
      setComposer(null)
      toastSuccess(`Commented on ${composer.path}`)
      await applyFeedback(await api.pullFeedback(pr.key))
    },
    onReply: async (threadId, body) => applyFeedback(await api.replyToThread(pr.key, threadId, body)),
    onResolve: async (threadId, resolved) => applyFeedback(await api.setThreadResolved(pr.key, threadId, resolved)),
    onToggle: (path) => {
      fold(!open.has(path))
      setOpen((current) => {
        const next = new Set(current)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
    },
    onViewed: setViewed,
    fileText: (path) => {
      if (!diff) return Promise.reject(new Error('The changes have not loaded yet'))
      const key = `${diff.headSha}:${path}`
      let read = texts.current.get(key)
      if (!read) {
        read = api.fileText(pr.key, path, diff.headSha).then(({ text }) => {
          const lines = text.split('\n')
          if (lines.at(-1) === '') lines.pop()
          return lines
        })
        read.catch(() => texts.current.delete(key))
        texts.current.set(key, read)
      }
      return read
    },
  }
  const actionsRef = useRef(actions)
  actionsRef.current = actions

  const unresolved = feedback?.counts.unresolvedCount ?? pr.unresolvedCount
  const totals = diff?.files.reduce((sum, file) => ({ add: sum.add + file.additions, del: sum.del + file.deletions }), { add: 0, del: 0 })

  return createPortal(
    <div
      className={`dv-page${switched ? ' switched' : ''}${closing ? ' closing' : ''}${prefs.tree ? '' : ' no-tree'}${composer?.dragging ? ' dragging' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="dv-title"
    >
      <header className="dv-bar">
        <button
          type="button"
          className="dv-icon-btn"
          aria-pressed={prefs.tree}
          aria-label={prefs.tree ? 'Hide the file tree' : 'Show the file tree'}
          title={`${prefs.tree ? 'Hide' : 'Show'} the file tree (F)`}
          onClick={() => setPrefs({ tree: !prefs.tree })}
        >
          <Icon name="sidebar" />
        </button>
        <div className="dv-title">
          <a id="dv-title" className="external" href={prHref(pr.url, host)} target="_blank" rel="noreferrer">
            <span className="dv-number">#{pr.number}</span> {pr.title}
          </a>
          <p>
            {outcome ? <span className={`pill ${outcome}`}>{outcome === 'merged' ? 'Merged' : 'Closed'}</span> : null}
            <span>{pr.repoName}</span>
            <span className="dv-branch">{pr.headRef}</span>
            <span aria-hidden="true">→</span>
            <span className="dv-branch">{pr.baseRef}</span>
            <ApprovalNeeded prs={[pr]} />
            {diff && totals ? (
              <span>
                {formatCount(diff.files.length)}
                {diff.filesTruncated ? '+' : ''} {diff.files.length === 1 ? 'file' : 'files'} <span className="add">+{formatCount(totals.add)}</span>{' '}
                <span className="del">−{formatCount(totals.del)}</span>
              </span>
            ) : null}
          </p>
        </div>
        <div className="dv-bar-end">
          <FindBar
            open={finding}
            query={query}
            matchCase={prefs.matchCase}
            at={at}
            total={found.matches.length}
            capped={found.capped}
            searched={query === searched}
            inputRef={findInput}
            onOpen={openFind}
            onQuery={setQuery}
            onMatchCase={() => setPrefs({ matchCase: !prefs.matchCase })}
            onStep={stepFind}
            onClose={closeFind}
          />
          {files.length > 0 ? (
            <span className="dv-progress" title="Files marked viewed. V marks the file you are on, J and K move between files.">
              <span className="dv-progress-bar" style={{ '--done': `${(viewedCount / files.length) * 100}%` } as CSSProperties} />
              {viewedCount}/{files.length} viewed
            </span>
          ) : null}
          <button
            type="button"
            className="dv-icon-btn"
            aria-pressed={!prefs.whitespace}
            aria-label={prefs.whitespace ? 'Hide whitespace changes' : 'Show whitespace changes'}
            title={`${prefs.whitespace ? 'Hide' : 'Show'} whitespace changes (W)`}
            onClick={toggleWhitespace}
          >
            <Icon name="whitespace" />
          </button>
          <div className="segmented dv-layout" role="group" aria-label="Layout">
            <button type="button" aria-pressed={prefs.layout === 'split'} onClick={() => setPrefs({ layout: 'split' })}>
              Split
            </button>
            <button type="button" aria-pressed={prefs.layout === 'unified'} onClick={() => setPrefs({ layout: 'unified' })}>
              Unified
            </button>
          </div>
          <a className="dv-icon-btn" href={pr.url} target="_blank" rel="noreferrer" aria-label="Open on GitHub" title="Open on GitHub">
            <Icon name="github" />
          </a>
          <button
            type="button"
            className="dv-icon-btn dv-panel-toggle"
            aria-pressed={prefs.talk && !talkLeaving && tab === 'about'}
            aria-label={prefs.talk && tab === 'about' ? 'Hide the description' : 'Show the description'}
            title={`${prefs.talk && tab === 'about' ? 'Hide' : 'Show'} the description (I)`}
            onClick={() => showPanel('about')}
          >
            <Icon name="info" />
          </button>
          <button
            type="button"
            className="dv-icon-btn dv-panel-toggle"
            aria-pressed={prefs.talk && !talkLeaving && tab === 'tour'}
            aria-label={prefs.talk && tab === 'tour' ? 'Hide the tour' : 'Show the tour'}
            title={`${prefs.talk && tab === 'tour' ? 'Hide' : 'Show'} the tour (T)`}
            onClick={() => showPanel('tour')}
          >
            <Icon name="spark" />
          </button>
          <button
            type="button"
            className="dv-icon-btn dv-panel-toggle dv-comments-toggle"
            aria-pressed={prefs.talk && !talkLeaving && tab === 'comments'}
            aria-label={prefs.talk && tab === 'comments' ? 'Hide comments' : 'Show comments'}
            title={`${prefs.talk && tab === 'comments' ? 'Hide' : 'Show'} comments (C)`}
            onClick={() => showPanel('comments')}
          >
            <Icon name="comments" />
            {unresolved > 0 ? <span className="dv-comments-count">{unresolved}</span> : null}
          </button>
          <div className="dv-review-anchor">
            <button
              type="button"
              className="primary dv-review-toggle"
              data-sound="halo-soft"
              aria-expanded={reviewing}
              disabled={!diff}
              title={`${own ? 'Finish comments' : 'Finish review'} (R)`}
              onClick={() => {
                setReviewByKey(false)
                setReviewing((value) => !value)
              }}
            >
              {own ? 'Finish comments' : 'Finish review'}
              {placed.length > 0 ? <span className="dv-review-count">{placed.length}</span> : null}
              <Icon name="caret" />
            </button>
            {reviewing && diff ? (
              <ReviewPanel
                own={own}
                byKey={reviewByKey}
                drafts={drafts}
                placed={placed}
                onBody={(body) => saveDrafts({ ...drafts, headSha: drafts.headSha || diff.headSha, body })}
                onJump={(draft) => {
                  setReviewing(false)
                  jump(draft.path)
                }}
                next={up && onOpen ? up : null}
                onSubmit={async (event, thenNext) => {
                  await api.submitReview({ key: pr.key, commitId: diff.headSha, event, body: drafts.body, comments: placed })
                  saveDrafts(EMPTY_DRAFTS)
                  toastSuccess(REVIEW_SENT[event](pr.number))
                  if (thenNext && up && onOpen) {
                    onOpen(up.key)
                    await onReviewed()
                    return
                  }
                  close()
                  await onReviewed()
                }}
              />
            ) : null}
          </div>
          <CloseButton onClose={close} />
        </div>
      </header>
      <div className="dv-body">
        {prefs.tree && diff ? (
          <div className="dv-side" ref={treePanel} style={{ width: prefs.treeWidth }}>
            {tour ? (
              <TourFiles order={tour.order} active={active} viewed={(file) => isViewed(viewedFiles, file)} talk={talk} onPick={jump} />
            ) : (
              <FileTree nodes={tree} active={active} viewed={(file) => isViewed(viewedFiles, file)} talk={talk} onPick={jump} />
            )}
            <Resizer
              label="Resize the file tree"
              panel={treePanel}
              edge="right"
              width={prefs.treeWidth}
              limits={PANEL_WIDTH.tree}
              onResize={(width) => setPrefs({ treeWidth: width })}
            />
          </div>
        ) : null}
        <div className="dv-main" ref={main}>
          {error ? <p className="launch-error dv-message">{error}</p> : null}
          {!diff && !error ? <p className="faint dv-message">Loading changes…</p> : null}
          {stale ? (
            <div className="dv-stale">
              <p>
                {drafts.comments.length} pending comment{drafts.comments.length === 1 ? ' was' : 's were'} written before the branch moved on, so{' '}
                {drafts.comments.length === 1 ? 'it is' : 'they are'} not placed or sent.
              </p>
              <details>
                <summary>Show {drafts.comments.length === 1 ? 'it' : 'them'}</summary>
                {drafts.comments.map((item) => (
                  <div key={item.id}>
                    <p className="faint">
                      {item.path}, {anchorLabel(item)}
                    </p>
                    <pre>{item.body}</pre>
                  </div>
                ))}
              </details>
              <button type="button" className="ghost" onClick={() => diff && saveDrafts({ ...drafts, headSha: diff.headSha, comments: [] })}>
                Discard {drafts.comments.length === 1 ? 'it' : 'them'}
              </button>
            </div>
          ) : null}
          {diff?.filesTruncated ? (
            <p className="faint dv-message">
              GitHub lists the first {formatCount(diff.files.length)} files.{' '}
              <a className="external" href={`${pr.url}/files`} target="_blank" rel="noreferrer">
                Open the pull request
              </a>{' '}
              for the rest.
            </p>
          ) : null}
          <DiffActionsContext.Provider value={actionsRef}>
            {files.map((file) => (
              <FileDiff
                key={file.path}
                file={file}
                layout={prefs.layout}
                whitespace={prefs.whitespace}
                open={open.has(file.path)}
                viewed={isViewed(viewedFiles, file)}
                threads={threadsByPath.get(file.path) ?? EMPTY_THREADS}
                drafts={draftsByPath.get(file.path) ?? EMPTY_COMMENTS}
                composer={composer?.path === file.path ? composer : null}
                what={whatByPath.get(file.path) ?? null}
                steps={stepsByPath.get(file.path) ?? NO_STEPS}
                step={reading?.path === file.path ? reading.id : null}
                sectionRef={sectionRef(file.path)}
              />
            ))}
          </DiffActionsContext.Provider>
          {files.length > 0 ? <p className="faint dv-end">End of changes</p> : null}
        </div>
        {prefs.talk ? (
          <aside className={`dv-comments${talkLeaving ? ' leaving' : ''}`} ref={talkPanel} style={{ width: prefs.talkWidth }} aria-label="Pull request">
            <Resizer
              label="Resize the side panel"
              panel={talkPanel}
              edge="left"
              width={prefs.talkWidth}
              limits={PANEL_WIDTH.talk}
              onResize={(width) => setPrefs({ talkWidth: width })}
            />
            <header className="dv-comments-head">
              <div className="dv-tabs" role="tablist" aria-label="Show">
                {PANEL_TABS.map((item) => (
                  <button
                    key={item.tab}
                    type="button"
                    role="tab"
                    id={`dv-tab-${item.tab}`}
                    aria-selected={tab === item.tab}
                    aria-controls={`dv-panel-${item.tab}`}
                    title={`${item.label} (${item.key})`}
                    onClick={() => setTab(item.tab)}
                  >
                    {item.label}
                    {item.tab === 'comments' && unresolved > 0 ? <span className="dv-tab-count">{unresolved}</span> : null}
                  </button>
                ))}
              </div>
            </header>
            {/* Both stay mounted, so a half-written reply survives a look at the description. */}
            <div className="dv-tab-panel" role="tabpanel" id="dv-panel-about" aria-labelledby="dv-tab-about" hidden={tab !== 'about'}>
              <About pr={pr} description={diff?.description ?? null} />
            </div>
            <div className="dv-tab-panel" role="tabpanel" id="dv-panel-tour" aria-labelledby="dv-tab-tour" hidden={tab !== 'tour'}>
              <TourPanel
                pr={pr}
                state={tourNow}
                view={tour}
                current={stepId}
                onPick={showStep}
                stackNeeding={stack.filter((other) => other.key !== pr.key && tourState(other.agentSessions ?? [], other.tour ?? null).kind === 'none')}
              />
            </div>
            <div className="dv-tab-panel" role="tabpanel" id="dv-panel-comments" aria-labelledby="dv-tab-comments" hidden={tab !== 'comments'}>
              <FeedbackList mode={own ? 'mine' : 'review'} focus="all" targets={targets} source={{ payload: feedback, apply: applyFeedback }} locate={locate} />
            </div>
          </aside>
        ) : null}
      </div>
      {(stack.length > 1 || below.length > 0) && onOpen ? (
        <StackStrip
          line={stack}
          below={below}
          current={pr.key}
          viewer={viewer}
          pending={(key) => (key === pr.key ? drafts.comments.length : pendingCount(key))}
          onOpen={onOpen}
        />
      ) : null}
    </div>,
    document.body,
  )
}

const REVIEW_SENT: Record<ReviewEvent, (number: number) => string> = {
  COMMENT: (number) => `Review sent on #${number}`,
  APPROVE: (number) => `Approved #${number}`,
  REQUEST_CHANGES: (number) => `Requested changes on #${number}`,
}

const EVENT_LABEL: Record<ReviewEvent, string> = { COMMENT: 'Comment', APPROVE: 'Approve', REQUEST_CHANGES: 'Request changes' }

const EVENT_HINT: Record<ReviewEvent, string> = {
  COMMENT: 'Feedback without approving.',
  APPROVE: 'Approve these changes.',
  REQUEST_CHANGES: 'Changes are needed before this merges.',
}

// After R opens the panel, the next key inside this window picks the event instead of typing.
const PICK_MS = 1000
const PICK_KEYS: Record<string, ReviewEvent> = { a: 'APPROVE', c: 'COMMENT', n: 'REQUEST_CHANGES' }

function ReviewPanel({
  own,
  byKey,
  drafts,
  placed,
  onBody,
  onJump,
  onSubmit,
  next,
}: {
  /** The viewer wrote the pull request, and GitHub lets an author only comment. */
  own: boolean
  byKey: boolean
  /** The pull request stacked on this one, to open once the review is sent. */
  next: PullRequest | null
  drafts: { body: string }
  placed: DraftComment[]
  onBody: (body: string) => void
  onJump: (draft: DraftComment) => void
  onSubmit: (event: ReviewEvent, thenNext: boolean) => Promise<void>
}) {
  const [event, setEvent] = useState<ReviewEvent>('COMMENT')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pickUntil = useRef(byKey ? Date.now() + PICK_MS : 0)
  const events: ReviewEvent[] = own ? ['COMMENT'] : ['COMMENT', 'APPROVE', 'REQUEST_CHANGES']
  const problem = reviewProblem(event, drafts.body, placed.length)
  return (
    <form
      className="dv-review"
      aria-label="Finish review"
      // ⌘↵ sends from anywhere in the panel, and ⌘⇧↵ sends and opens the pull request stacked on this one.
      onKeyDown={(key) => {
        if (!(key.metaKey || key.ctrlKey) || key.key !== 'Enter') return
        key.preventDefault()
        const then = key.shiftKey ? key.currentTarget.querySelector<HTMLButtonElement>('button[data-next="true"]') : null
        key.currentTarget.requestSubmit(then ?? undefined)
      }}
      onSubmit={(submit) => {
        submit.preventDefault()
        if (problem || pending) return
        setPending(true)
        setError(null)
        const button = (submit.nativeEvent as SubmitEvent).submitter
        onSubmit(event, button instanceof HTMLElement && button.dataset.next === 'true')
          .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not send the review'))
          .finally(() => setPending(false))
      }}
    >
      <MarkdownEditor
        value={drafts.body}
        rows={4}
        autoFocus
        placeholder="Leave a summary. Markdown is supported."
        ariaLabel="Review summary"
        disabled={pending}
        submitKey="parent"
        onChange={onBody}
        onKeyDown={(key) => {
          if (!pickUntil.current || key.key === 'Shift') return false
          const plain = !key.metaKey && !key.ctrlKey && !key.altKey
          const picked = plain && Date.now() < pickUntil.current ? PICK_KEYS[key.key.toLowerCase()] : undefined
          pickUntil.current = 0
          if (!picked || !events.includes(picked)) return false
          key.preventDefault()
          setEvent(picked)
          return true
        }}
      />
      {events.length > 1 ? (
        <fieldset className="dv-events" disabled={pending}>
          <legend className="sr">Review</legend>
          {events.map((item) => (
            <label key={item} className={item === event ? 'chosen' : undefined}>
              <input type="radio" name="review-event" value={item} checked={event === item} onChange={() => setEvent(item)} />
              <span>
                <strong>{EVENT_LABEL[item]}</strong>
                <span className="faint">{EVENT_HINT[item]}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {placed.length > 0 ? (
        <ul className="dv-pending">
          {placed.map((draft) => (
            <li key={draft.id}>
              <button type="button" onClick={() => onJump(draft)}>
                <span className="dv-pending-where">
                  {draft.path.split('/').at(-1)} · {anchorLabel(draft)}
                </span>
                <span className="dv-pending-body">{draft.body}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="launch-error">{error}</p> : null}
      <div className="thread-actions">
        <button type="submit" className="primary" disabled={problem !== null || pending} title={problem ?? undefined}>
          {pending ? 'Sending…' : 'Submit'}
        </button>
        {next ? (
          <button
            type="submit"
            className="ghost"
            data-next="true"
            disabled={problem !== null || pending}
            title={problem ?? `Then view #${next.number}, stacked on this one (⌘⇧↵)`}
          >
            Submit &amp; view next
          </button>
        ) : null}
        <span className="faint dv-hint">
          {placed.length === 0 ? 'No line comments' : `${placed.length} line comment${placed.length === 1 ? '' : 's'}`} · <kbd>⌘↵</kbd> sends
          {next ? (
            <>
              , <kbd>⌘⇧↵</kbd> views next
            </>
          ) : null}
        </span>
      </div>
    </form>
  )
}
