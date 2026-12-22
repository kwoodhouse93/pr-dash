import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { PROMPT_LIMIT, type AgentRequest } from '../shared/agents.ts'
import { type BotFilter, botLabel, botShown, isBot } from '../shared/bots.ts'
import {
  asNote,
  asThread,
  summarizeNotes,
  threadFix,
  threadKinds,
  unansweredNote,
  type FeedbackCounts,
  type FeedbackDetail,
  type FeedbackNote,
  type FeedbackPayload,
  type FeedbackThread,
  type LocalResolutions,
} from '../shared/feedback.ts'
import { pullKeyRepo } from '../shared/repos.ts'
import type { PullRequest, ListName } from '../shared/types.ts'
import { useAgentLaunch, useAgentName } from './agent-launch.tsx'
import { api } from './api.ts'
import { formatExact, formatWhen } from './format.ts'
import { Markdown } from './markdown.tsx'
import { linkHostName, noteAnchor, PrLink, threadAnchor, usePrHref, useReviewKey } from './pr-links.tsx'
import { ClickCard, CloseButton, PopBody, PopFoot, PopHead, useMenuClose, useMenuOpen } from './menus.tsx'
import { Fold, useClosing } from './motion.tsx'
import { dismiss } from './sounds.ts'
import { Icon } from './icons.tsx'
import { MarkdownEditor } from './editor/markdown-editor.tsx'

export type FeedbackFocus = 'awaiting' | 'unread' | 'unresolved' | 'resolved' | 'all' | 'comments'

export type FeedbackTarget = {
  key: string
  number: number
  title: string
  url: string
  threads: number
  unresolved: number
  awaiting: number
  unread: number
  resolvedUnread: number
  comments: number
  reviewComments: number
  truncated: boolean
  detailsPending: boolean
}

const HERE_HINT = 'Only on this dashboard: GitHub has no way to resolve a comment. A newer comment asks for you again.'

const FOCUS_TITLE: Record<FeedbackFocus, string> = {
  awaiting: 'Awaiting you',
  unread: 'Unread',
  unresolved: 'Unresolved',
  resolved: 'Resolved unread',
  all: 'All',
  comments: 'Comments',
}

const FOCUS_HINT: Record<FeedbackFocus, string> = {
  awaiting: 'Show threads awaiting you',
  unread: 'Show unread threads',
  unresolved: 'Show unresolved threads',
  resolved: 'Show resolved threads you have not caught up on',
  all: 'Show all feedback',
  comments: 'Show comments',
}

type FeedbackApi = {
  viewer: string | null
  onCounts: (key: string, counts: FeedbackCounts) => void
}

const FeedbackContext = createContext<FeedbackApi>({ viewer: null, onCounts: () => {} })
/** Closes the drawer the feedback is in when one of its links opens the review page. */
const LeaveContext = createContext<(() => void) | undefined>(undefined)

export function FeedbackProvider({ viewer, onCounts, children }: FeedbackApi & { children: ReactNode }) {
  return <FeedbackContext.Provider value={{ viewer, onCounts }}>{children}</FeedbackContext.Provider>
}

export function useViewer(): string | null {
  return useContext(FeedbackContext).viewer
}

/** Passes a pull request's new feedback counts up to its row. */
export function useFeedbackCounts(): FeedbackApi['onCounts'] {
  return useContext(FeedbackContext).onCounts
}

export function feedbackTarget(pr: PullRequest): FeedbackTarget {
  return {
    key: pr.key,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    threads: pr.threadCount,
    unresolved: pr.unresolvedCount,
    awaiting: pr.awaitingYouCount ?? 0,
    unread: pr.unreadCount ?? 0,
    resolvedUnread: pr.resolvedUnreadCount ?? 0,
    comments: pr.commentAwaitingCount ?? 0,
    reviewComments: pr.reviewCommentAwaitingCount ?? 0,
    truncated: pr.threadsTruncated,
    detailsPending: pr.threadCount > 0 && pr.feedbackAt !== pr.updatedAt,
  }
}

const BOT_FILTERS: { filter: BotFilter; label: string; hint: string }[] = [
  { filter: 'all', label: 'All', hint: 'Show comments from every bot' },
  { filter: 'reviewers', label: 'Reviewers', hint: 'Show comments from review bots such as CodeRabbit, and hide the rest' },
  { filter: 'none', label: 'None', hint: 'Hide comments from bots' },
]

const BOT_FILTER_KEY = 'pr-dash:feedback-bots'

function readBotFilter(): BotFilter {
  try {
    const raw = localStorage.getItem(BOT_FILTER_KEY)
    return raw === 'reviewers' || raw === 'none' ? raw : 'all'
  } catch {
    return 'all'
  }
}

/** Which bots' comments show, remembered in this browser. */
function useBotFilter(): [BotFilter, (next: BotFilter) => void] {
  const [filter, setFilter] = useState(readBotFilter)
  const change = useCallback((next: BotFilter) => {
    setFilter(next)
    try {
      localStorage.setItem(BOT_FILTER_KEY, next)
    } catch {
      // Kept for this page only.
    }
  }, [])
  return [filter, change]
}

const FILTERS: Record<ListName, FeedbackFocus[]> = {
  mine: ['all', 'awaiting', 'comments', 'unresolved'],
  review: ['all', 'unread', 'comments', 'resolved', 'unresolved'],
}

const FILTER_COUNT: Record<Exclude<FeedbackFocus, 'all'>, (target: FeedbackTarget) => number> = {
  awaiting: (target) => target.awaiting,
  unread: (target) => target.unread,
  unresolved: (target) => target.unresolved,
  resolved: (target) => target.resolvedUnread,
  comments: (target) => target.comments,
}

export function Feedback({ mode, targets }: { mode: ListName; targets: FeedbackTarget[] }) {
  const [open, setOpen] = useState<{ focus: FeedbackFocus; targets: FeedbackTarget[] } | null>(null)
  const threads = sum(targets, (target) => target.threads)
  const unresolved = sum(targets, (target) => target.unresolved)
  const awaiting = sum(targets, (target) => target.awaiting)
  const unread = sum(targets, (target) => target.unread)
  const resolvedUnread = sum(targets, (target) => target.resolvedUnread)
  const comments = sum(targets, (target) => target.comments)
  const reviewComments = sum(targets, (target) => target.reviewComments)
  const truncated = targets.length === 1 && Boolean(targets[0]?.truncated)
  const parts: { count: string; text: string; hot: boolean; focus: FeedbackFocus }[] = []
  const add = (focus: FeedbackFocus, count: number, label: string, hot: boolean) => {
    if (count > 0) parts.push({ count: String(count), text: `${count} ${label}`, hot, focus })
  }
  const commentLabel = comments === 1 ? 'comment' : 'comments'
  if (mode === 'review') {
    add('unread', unread, 'unread', true)
    add('comments', comments, commentLabel, reviewComments > 0)
    add('resolved', resolvedUnread, 'resolved unread', false)
  } else {
    add('awaiting', awaiting, 'awaiting', true)
    add('comments', comments, commentLabel, true)
  }
  add('unresolved', unresolved, 'unresolved', true)
  if (parts.length === 0) {
    const count = `${threads}${truncated ? '+' : ''}`
    parts.push({ count, text: `${count} thread${threads === 1 ? '' : 's'}`, hot: false, focus: 'all' })
  }
  const pending = targets.some((target) => target.detailsPending)
  const title = `${
    mode === 'review'
      ? 'Unread is an open thread you joined that has a newer reply. Comments are review messages and conversation notes you have not answered, highlighted when one is a review message or a conversation you joined. Resolved unread is a thread you joined that was resolved, or replied to, after you last spoke.'
      : 'Awaiting you is an open thread whose latest human comment is not yours. A comment is a conversation comment or review message you have not answered.'
  } Unresolved threads block merge.${pending ? ' Reply details are still loading.' : ''}`
  return (
    <span className="feedback" title={title}>
      {parts.map((part) => (
        <button
          key={part.focus}
          type="button"
          className={part.hot ? 'feedback-hit await' : 'feedback-hit'}
          title={FOCUS_HINT[part.focus]}
          aria-label={part.text}
          onClick={() => setOpen({ focus: part.focus, targets })}
        >
          <FocusIcon focus={part.focus} />
          {part.count}
        </button>
      ))}
      {open ? <FeedbackDrawer mode={mode} focus={open.focus} targets={open.targets} onClose={() => setOpen(null)} /> : null}
    </span>
  )
}

function FocusIcon({ focus }: { focus: FeedbackFocus }) {
  return <Icon name={focus} className="feedback-icon" />
}

function sum(targets: FeedbackTarget[], pick: (target: FeedbackTarget) => number): number {
  return targets.reduce((total, target) => total + pick(target), 0)
}

type Loaded = {
  target: FeedbackTarget
  detail: FeedbackDetail
  local: LocalResolutions
}

function loadedFrom(target: FeedbackTarget, payload: FeedbackPayload): Loaded {
  return { target: withCounts(target, payload.counts), detail: payload.detail, local: payload.local ?? {} }
}

function withCounts(target: FeedbackTarget, counts: FeedbackCounts): FeedbackTarget {
  return {
    ...target,
    threads: counts.threadCount,
    unresolved: counts.unresolvedCount,
    awaiting: counts.awaitingYouCount,
    unread: counts.unreadCount,
    resolvedUnread: counts.resolvedUnreadCount,
    comments: counts.commentAwaitingCount,
    reviewComments: counts.reviewCommentAwaitingCount,
    truncated: counts.threadsTruncated,
  }
}

/** The threads each pull request shows under a filter, fixed until the filter changes so a thread you answer stays put. */
function shownThreads(sections: Loaded[], filter: FeedbackFocus, viewer: string | null): Record<string, string[]> {
  return Object.fromEntries(sections.map((section) => [section.target.key, threadIdsFor(section.detail, filter, viewer)]))
}

function FeedbackDrawer({ mode, focus, targets, onClose }: { mode: ListName; focus: FeedbackFocus; targets: FeedbackTarget[]; onClose: () => void }) {
  const scrimPress = useRef(false)
  const [closing, close] = useClosing(onClose, 170)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A popup over the drawer closes first.
      if (event.key !== 'Escape' || document.querySelector('.popover')) return
      event.stopPropagation()
      dismiss()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const single = targets.length === 1 ? targets[0] : null
  return createPortal(
    <div
      className={`drawer-back${closing ? ' closing' : ''}`}
      onMouseDown={(event) => {
        event.stopPropagation()
        scrimPress.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        event.stopPropagation()
        if (!scrimPress.current || event.target !== event.currentTarget) return
        dismiss()
        close()
      }}
    >
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="feedback-title">
        <header className="drawer-head">
          <div>
            <p className="eyebrow" id="feedback-title">
              Feedback
            </p>
            {single ? (
              <PrLink className="drawer-pr external" url={single.url} onOpen={close}>
                #{single.number} {single.title}
              </PrLink>
            ) : (
              <p className="drawer-pr">{targets.length} pull requests</p>
            )}
          </div>
          <CloseButton onClose={close} />
        </header>
        <FeedbackList mode={mode} focus={focus} targets={targets} onLeave={close} />
      </aside>
    </div>,
    document.body,
  )
}

/**
 * Feedback held by whoever shows the list, such as the review page, which keeps one pull request's threads for
 * its diff too. Without it the list loads each target's feedback itself.
 */
export type FeedbackSource = { payload: FeedbackPayload | null; apply: (payload: FeedbackPayload) => void }

/** How to show a thread's lines on the page the list is on, or null when they are not there. */
export type ThreadLocator = (thread: FeedbackThread) => (() => void) | null

/** The filters and the threads and comments under them, for one or more pull requests. */
export function FeedbackList({
  mode,
  focus,
  targets,
  source,
  locate,
  onLeave,
}: {
  mode: ListName
  focus: FeedbackFocus
  targets: FeedbackTarget[]
  source?: FeedbackSource
  locate?: ThreadLocator
  /** Closes the drawer this is in when a pull request opens on the review page. */
  onLeave?: () => void
}) {
  const { viewer, onCounts } = useContext(FeedbackContext)
  const [fetched, setFetched] = useState<Loaded[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openNotes, setOpenNotes] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState(focus)
  const [bots, setBots] = useBotFilter()
  const [shown, setShown] = useState<Record<string, string[]>>({})
  const filterNow = useRef(filter)
  const settled = useRef(false)
  const key = targets.map((target) => target.key).join('\n')
  const held = source !== undefined
  const heldPayload = source?.payload ?? null
  const first = targets[0]
  const sections = useMemo(() => {
    if (!held) return fetched
    return heldPayload && first ? [loadedFrom(first, heldPayload)] : null
  }, [held, fetched, heldPayload, first])

  // Which threads show, and which unanswered comment is open, is settled once, when the feedback first arrives.
  const settle = useCallback(
    (next: Loaded[]) => {
      settled.current = true
      setShown(shownThreads(next, filterNow.current, viewer))
      if (!viewer) return
      const ids = next.flatMap((section) => {
        const id = unansweredId(section.detail, viewer, section.local)
        return id ? [id] : []
      })
      if (ids.length > 0) setOpenNotes(new Set(ids))
    },
    [viewer],
  )

  useEffect(() => {
    if (held && sections && !settled.current) settle(sections)
  }, [held, sections, settle])

  useEffect(() => {
    if (held) return
    let cancel = false
    setFetched(null)
    setError(null)
    if (targets.length === 0) {
      setFetched([])
      return
    }
    Promise.all(targets.map((target) => api.pullFeedback(target.key).then((payload) => ({ target, payload }))))
      .then((loaded) => {
        if (cancel) return
        const next = loaded.map(({ target, payload }) => loadedFrom(target, payload))
        for (const item of loaded) onCounts(item.target.key, item.payload.counts)
        setFetched(next)
        settle(next)
      })
      .catch((caught) => {
        if (!cancel) setError(caught instanceof Error ? caught.message : 'Could not load feedback')
      })
    return () => {
      cancel = true
    }
  }, [held, key, onCounts, targets, settle])

  function apply(targetKey: string, payload: FeedbackPayload) {
    if (source) return source.apply(payload)
    onCounts(targetKey, payload.counts)
    setFetched((current) => current?.map((section) => (section.target.key === targetKey ? loadedFrom(section.target, payload) : section)) ?? current)
  }

  function choose(next: FeedbackFocus) {
    filterNow.current = next
    setFilter(next)
    if (sections) setShown(shownThreads(sections, next, viewer))
  }

  const live = sections?.map((section) => section.target) ?? targets
  const visible = sections?.flatMap((section) => {
    const threadIds = (shown[section.target.key] ?? []).filter((id) => {
      const thread = section.detail.threads.find((item) => item.id === id)
      return !thread || botShown(thread.comments[0]?.author, bots)
    })
    const notes = filter === 'all' || filter === 'comments' ? section.detail.notes.filter((note) => botShown(note.author, bots)) : []
    return threadIds.length > 0 || notes.length > 0 ? [{ section, threadIds, notes }] : []
  })
  return (
    <LeaveContext.Provider value={onLeave}>
      <div className="feedback-filters" role="group" aria-label="Show">
        {FILTERS[mode].map((item) => (
          <button key={item} type="button" aria-pressed={filter === item} onClick={() => choose(item)}>
            {item === 'all' ? null : <FocusIcon focus={item} />}
            {FOCUS_TITLE[item]}
            {item === 'all' ? null : <span className="filter-count">{sum(live, FILTER_COUNT[item])}</span>}
          </button>
        ))}
        <div className="bot-filter" role="group" aria-label="Bots">
          <span className="faint">Bots</span>
          {BOT_FILTERS.map((item) => (
            <button key={item.filter} type="button" aria-pressed={bots === item.filter} title={item.hint} onClick={() => setBots(item.filter)}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="drawer-body">
        {error ? <p className="launch-error">{error}</p> : null}
        {sections === null && !error ? <p className="faint">Loading feedback…</p> : null}
        {visible && visible.length === 0 ? <p className="faint">{filter === 'all' ? 'No feedback yet.' : `Nothing under ${FOCUS_TITLE[filter]}.`}</p> : null}
        {visible?.map(({ section, threadIds, notes }) => (
          <section key={section.target.key} className="feedback-section">
            {targets.length > 1 ? (
              <h3>
                <PrLink className="external" url={section.target.url} onOpen={onLeave}>
                  #{section.target.number} {section.target.title}
                </PrLink>
              </h3>
            ) : null}
            {notes.length > 0 && threadIds.length > 0 ? <p className="eyebrow">Conversation</p> : null}
            {notes.length > 0 ? (
              <NoteList
                detail={section.detail}
                notes={notes}
                local={section.local}
                onLocal={(itemId, resolved) =>
                  api.setLocallyResolved(section.target.key, itemId, resolved).then((payload) => apply(section.target.key, payload))
                }
                openNotes={openNotes}
                onOpen={(id) => setOpenNotes((current) => new Set([...current, id]))}
                onReply={(noteId, body) => api.replyToNote(section.target.key, noteId, body).then((payload) => apply(section.target.key, payload))}
              />
            ) : null}
            {notes.length > 0 && threadIds.length > 0 ? <p className="eyebrow">Review threads</p> : null}
            {threadIds.length > 0 ? <FixAllThreads prKey={section.target.key} detail={section.detail} /> : null}
            {threadIds.length > 0 ? (
              <ThreadList
                prKey={section.target.key}
                detail={section.detail}
                threadIds={threadIds}
                prUrl={section.target.url}
                onReply={(threadId, body) => api.replyToThread(section.target.key, threadId, body).then((payload) => apply(section.target.key, payload))}
                onResolve={(threadId, resolved) =>
                  api.setThreadResolved(section.target.key, threadId, resolved).then((payload) => apply(section.target.key, payload))
                }
                locate={locate}
              />
            ) : null}
          </section>
        ))}
      </div>
    </LeaveContext.Provider>
  )
}

function threadIdsFor(detail: FeedbackDetail, focus: FeedbackFocus, viewer: string | null): string[] {
  if (focus === 'comments') return []
  if (focus === 'all' || !viewer) return detail.threads.map((thread) => thread.id)
  const kind = focus === 'resolved' ? 'resolvedUnread' : focus
  return detail.threads.filter((thread) => threadKinds(asThread(thread), viewer).includes(kind)).map((thread) => thread.id)
}

function unansweredId(detail: FeedbackDetail, viewer: string, local: LocalResolutions): string | null {
  // The newest note may be a bot's, so the one owed a reply is found among people's.
  if (summarizeNotes(detail.threads.map(asThread), detail.notes.map(asNote), viewer, local).author === 0) return null
  return unansweredNote(detail.threads.map(asThread), detail.notes.map(asNote), viewer, local)?.id ?? null
}

function ThreadList({
  prKey,
  detail,
  threadIds,
  prUrl,
  onReply,
  onResolve,
  locate,
}: {
  prKey: string
  detail: FeedbackDetail
  threadIds: string[]
  prUrl: string
  onReply: (threadId: string, body: string) => Promise<void>
  onResolve: (threadId: string, resolved: boolean) => Promise<void>
  locate?: ThreadLocator
}) {
  const threads = threadIds.flatMap((id) => {
    const thread = detail.threads.find((item) => item.id === id)
    return thread ? [thread] : []
  })
  const openHref = usePrHref(prUrl)
  return (
    <>
      {detail.threadsTruncated ? (
        <p className="faint">
          Showing the first 60 threads.{' '}
          <a className="external" href={openHref} target="_blank" rel="noreferrer">
            Open the pull request
          </a>{' '}
          for the rest.
        </p>
      ) : null}
      {threads.map((thread) => (
        <ThreadCard
          key={thread.id}
          prKey={prKey}
          thread={thread}
          prUrl={prUrl}
          onReply={onReply}
          onResolve={onResolve}
          onShow={locate?.(thread) ?? undefined}
        />
      ))}
    </>
  )
}

export function ThreadCard({
  prKey,
  thread,
  prUrl,
  onReply,
  onResolve,
  compact = false,
  onShow,
}: {
  prKey: string
  thread: FeedbackThread
  prUrl: string
  onReply: (threadId: string, body: string) => Promise<void>
  onResolve: (threadId: string, resolved: boolean) => Promise<void>
  /** Among lines of code: the reply box is one line until it is used. */
  compact?: boolean
  /** Shows the thread's lines on this page, when they are on it. The location then goes there rather than to GitHub. */
  onShow?: () => void
}) {
  const [open, setOpen] = useState(!thread.isResolved)
  const [pending, setPending] = useState<'reply' | 'resolve' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)
  const url = thread.url ?? prUrl
  const anchor = threadAnchor(thread)
  const href = usePrHref(url, anchor)
  const label = locationLabel(thread)
  const hostName = linkHostName(href)
  const inReview = useReviewKey(url, prKey) !== null
  const leave = useContext(LeaveContext)
  async function resolve() {
    if (lock.current) return
    lock.current = true
    setPending('resolve')
    setError(null)
    try {
      await onResolve(thread.id, !thread.isResolved)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update the thread')
    } finally {
      lock.current = false
      setPending(null)
    }
  }
  return (
    <article className={open ? 'thread-card' : 'thread-card collapsed'} data-thread={thread.id}>
      <div
        className="thread-file"
        onClick={(event) => {
          const target = event.target
          if (target instanceof Element && target.closest('a, .thread-show')) return
          setOpen((value) => !value)
        }}
      >
        <button type="button" className="thread-toggle" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}>
          <Icon name="fold" />
        </button>
        {onShow ? (
          <>
            <button type="button" className="file-link thread-show" title="Show these lines in the diff" onClick={onShow}>
              {label}
            </button>
            <a className="external thread-away" href={href} target="_blank" rel="noreferrer" title={`Open this diff on ${hostName}`}>
              {hostName}
            </a>
          </>
        ) : (
          <PrLink
            className={inReview ? 'file-link' : 'file-link external'}
            url={url}
            anchor={anchor}
            reviewKey={prKey}
            focus={{ kind: 'thread', id: thread.id }}
            title={inReview ? 'Show this thread on the review page' : `Open this diff on ${hostName}`}
            onOpen={leave}
          >
            {label}
          </PrLink>
        )}
        {thread.isOutdated ? <span className="pill">Outdated</span> : null}
        {thread.isResolved ? <span className="pill">Resolved{thread.resolvedBy ? ` by ${thread.resolvedBy}` : ''}</span> : null}
        {open ? null : (
          <span className="thread-count">
            {thread.comments.length} comment{thread.comments.length === 1 ? '' : 's'}
          </span>
        )}
      </div>
      <Fold open={open} keep>
        {thread.diffHunk ? <DiffHunk hunk={thread.diffHunk} /> : null}
        {thread.commentsTruncated ? <p className="faint">Earlier replies are hidden.</p> : null}
        <div className="thread-comments">
          {thread.comments.map((comment) => (
            <CommentView
              key={comment.id}
              bot={isBot(comment.author)}
              login={comment.author?.login ?? 'Someone'}
              avatarUrl={comment.author?.avatarUrl ?? null}
              createdAt={comment.createdAt}
              body={comment.body}
            />
          ))}
        </div>
        <ReplyForm
          shut={compact}
          pending={pending === 'reply'}
          disabled={pending !== null}
          error={error}
          onSubmit={async (body) => {
            if (lock.current) return false
            lock.current = true
            setPending('reply')
            setError(null)
            try {
              await onReply(thread.id, body)
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'Could not post the reply')
              throw caught
            } finally {
              lock.current = false
              setPending(null)
            }
          }}
          extra={
            <>
              <button type="button" className="ghost" onClick={() => void resolve()} disabled={pending !== null}>
                {pending === 'resolve' ? (thread.isResolved ? 'Unresolving' : 'Resolving') : thread.isResolved ? 'Unresolve' : 'Resolve'}
              </button>
              <FixWithCursor prKey={prKey} thread={thread} />
            </>
          }
        />
      </Fold>
    </article>
  )
}

/** Offered once there is more than one unresolved thread: one agent works through them all. */
function FixAllThreads({ prKey, detail }: { prKey: string; detail: FeedbackDetail }) {
  const { launch, pending, error } = useAgentLaunch()
  const name = useAgentName(pullKeyRepo(prKey))
  const unresolved = detail.threads.filter((thread) => !thread.isResolved).length
  if (unresolved < 2) return null
  const busy = pending !== null
  const more = detail.threadsTruncated ? '+' : ''
  return (
    <div className="fix-all">
      <p>
        {unresolved}
        {more} unresolved threads
      </p>
      <button
        type="button"
        className="primary"
        disabled={busy}
        aria-busy={busy}
        aria-label={`Fix all ${unresolved}${more} unresolved threads with ${name}`}
        onClick={() => void launch({ key: prKey }, { kind: 'threads' })}
      >
        {busy ? `Starting ${name}…` : `Fix all with ${name}`}
      </button>
      {error ? <p className="launch-error">{error}</p> : null}
    </div>
  )
}

function FixWithCursor({ prKey, thread }: { prKey: string; thread: FeedbackThread }) {
  const { launch, pending, error } = useAgentLaunch()
  const name = useAgentName(pullKeyRepo(prKey))
  const menuId = `thread-fix:${prKey}:${thread.id}`
  const open = useMenuOpen(menuId)
  const close = useMenuClose()
  const busy = pending !== null
  const place = locationLabel(thread)

  function run(prompt: string | null) {
    const request: AgentRequest = { kind: 'thread', thread: threadFix(thread), prompt }
    void launch({ key: prKey }, request).then((opened) => {
      if (opened) close()
    })
  }

  return (
    <>
      <div className="fix-thread">
        <div className="split-fix">
          <button
            type="button"
            className="primary"
            disabled={busy}
            aria-busy={busy}
            aria-label={`Fix ${place} with ${name}`}
            onClick={() => {
              close()
              run(null)
            }}
          >
            {busy && !open ? `Starting ${name}…` : `Fix with ${name}`}
          </button>
          <ClickCard
            id={menuId}
            className="primary caret"
            panelClassName="thread-fix"
            align="end"
            ariaLabel={`Fix ${place} with a prompt`}
            disabled={busy && !open}
            label="▾"
          >
            <FixPrompt name={name} busy={busy} error={error} onStart={run} />
          </ClickCard>
        </div>
      </div>
      {error && !open ? <p className="launch-error">{error}</p> : null}
    </>
  )
}

function FixPrompt({
  name,
  busy,
  error,
  onStart,
}: {
  /** Whatever starts the agent: Cursor, T3 Code. */
  name: string
  busy: boolean
  error: string | null
  onStart: (prompt: string) => void
}) {
  const [text, setText] = useState('')
  const ready = text.trim().length > 0 && text.length <= PROMPT_LIMIT

  return (
    <form
      className="pop-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || busy) return
        onStart(text.trim())
      }}
    >
      <PopHead title="Fix with a prompt" sub={`Added to the thread ${name} already gets`} />
      <PopBody>
        <MarkdownEditor
          ariaLabel={`Prompt for ${name}`}
          placeholder={`What should ${name} do with this thread?`}
          rows={4}
          autoFocus
          value={text}
          disabled={busy}
          maxLength={PROMPT_LIMIT}
          onChange={setText}
        />
        {error ? <p className="launch-error">{error}</p> : null}
      </PopBody>
      <PopFoot
        hint={
          <>
            <kbd>⌘↵</kbd> to start
          </>
        }
      >
        <button type="submit" className="primary" disabled={!ready || busy}>
          {busy ? `Starting ${name}…` : `Fix with ${name}`}
        </button>
      </PopFoot>
    </form>
  )
}

function NoteList({
  detail,
  notes: shownNotes,
  local,
  openNotes,
  onOpen,
  onReply,
  onLocal,
}: {
  detail: FeedbackDetail
  /** The notes to list, after the bot filter. */
  notes: FeedbackNote[]
  local: LocalResolutions
  openNotes: Set<string>
  onOpen: (id: string) => void
  onReply: (noteId: string, body: string) => Promise<void>
  onLocal: (noteId: string, resolved: boolean) => Promise<void>
}) {
  const viewer = useViewer()
  const notes = shownNotes.slice().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  // Only the newest note can be owed a reply, so it is the only one there is anything to resolve on.
  const owed = viewer ? (unansweredNote(detail.threads.map(asThread), detail.notes.map(asNote), viewer)?.id ?? null) : null
  return (
    <>
      {notes.map((note) => (
        <NoteCard
          key={note.id}
          note={note}
          here={note.id === owed && Object.hasOwn(local, note.id)}
          owed={note.id === owed}
          open={openNotes.has(note.id)}
          onOpen={() => onOpen(note.id)}
          onReply={onReply}
          onLocal={onLocal}
        />
      ))}
    </>
  )
}

function NoteCard({
  note,
  here,
  owed,
  open,
  onOpen,
  onReply,
  onLocal,
}: {
  note: FeedbackNote
  /** Resolved on this dashboard only. */
  here: boolean
  /** The note the viewer has not answered. */
  owed: boolean
  open: boolean
  onOpen: () => void
  onReply: (noteId: string, body: string) => Promise<void>
  onLocal: (noteId: string, resolved: boolean) => Promise<void>
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)
  const anchor = noteAnchor(note)
  const href = usePrHref(note.url ?? '', anchor)
  const hostName = linkHostName(href)
  const inReview = useReviewKey(note.url ?? '') !== null
  const leave = useContext(LeaveContext)
  async function resolveHere() {
    if (lock.current) return
    lock.current = true
    setPending(true)
    setError(null)
    try {
      await onLocal(note.id, !here)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update the comment')
    } finally {
      lock.current = false
      setPending(false)
    }
  }
  const hereButton = owed ? (
    <button type="button" className="ghost reply-toggle" title={HERE_HINT} onClick={() => void resolveHere()} disabled={pending}>
      {here ? 'Unresolve' : 'Resolve'}
    </button>
  ) : null
  return (
    <article className="thread-card" data-note={note.id}>
      <div className="thread-file">
        <span className="note-kind">{note.kind === 'review' ? 'Review' : 'Comment'}</span>
        {here ? (
          <span className="pill" title={HERE_HINT}>
            Resolved
          </span>
        ) : null}
        {note.url ? (
          <PrLink className={inReview ? 'note-away' : 'note-away external'} url={note.url} anchor={anchor} focus={{ kind: 'note', id: note.id }} onOpen={leave}>
            {inReview ? 'Show in review' : `View on ${hostName}`}
          </PrLink>
        ) : null}
      </div>
      <CommentView
        bot={isBot(note.author)}
        login={note.author?.login ?? 'Someone'}
        avatarUrl={note.author?.avatarUrl ?? null}
        createdAt={note.createdAt}
        body={note.body}
      />
      {open ? (
        <ReplyForm
          hint={replyHint(note)}
          pending={pending}
          disabled={pending}
          error={error}
          onSubmit={async (body) => {
            if (lock.current) return false
            lock.current = true
            setPending(true)
            setError(null)
            try {
              await onReply(note.id, body)
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'Could not post the reply')
              throw caught
            } finally {
              lock.current = false
              setPending(false)
            }
          }}
          extra={hereButton}
        />
      ) : (
        <div className="note-actions">
          <button type="button" className="ghost reply-toggle" onClick={onOpen}>
            Reply
          </button>
          {hereButton}
          {error ? <p className="launch-error">{error}</p> : null}
        </div>
      )}
    </article>
  )
}

function replyHint(note: FeedbackNote): string {
  const mention = note.author ? `mentions @${note.author.login}` : null
  const link = note.url ? 'links to the comment' : null
  const extra = [mention, link].filter((part): part is string => Boolean(part))
  if (extra.length === 0) return 'Posts a reply that quotes this comment.'
  return `Posts a reply that quotes this comment, ${extra.join(' and ')}.`
}

const REPLY_WORDS = { label: 'Reply', shut: 'Reply…', open: 'Write a reply. Markdown is supported.', send: 'Reply', sending: 'Replying' }

export function ReplyForm({
  hint,
  shut = false,
  pending,
  disabled,
  error,
  onSubmit,
  extra,
  words = REPLY_WORDS,
}: {
  hint?: string
  /** Starts as one line, and opens out once it is clicked into. */
  shut?: boolean
  pending: boolean
  disabled: boolean
  error: string | null
  // biome-ignore lint/suspicious/noConfusingVoidType: a handler that returns nothing has sent the reply, and false says it did not
  onSubmit: (body: string) => Promise<void | false>
  extra?: ReactNode
  words?: typeof REPLY_WORDS
}) {
  const [text, setText] = useState('')
  const [wide, setWide] = useState(!shut)
  const sending = useRef(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    const body = text.trim()
    if (!body || disabled || sending.current) return
    sending.current = true
    try {
      const posted = await onSubmit(body)
      if (posted !== false) setText('')
    } catch {
      // The caller records the message.
    } finally {
      sending.current = false
    }
  }
  return (
    <form className={wide ? 'reply-form' : 'reply-form shut'} onSubmit={(event) => void submit(event)}>
      <MarkdownEditor
        value={text}
        rows={wide ? 4 : 1}
        placeholder={wide ? words.open : words.shut}
        ariaLabel={words.label}
        disabled={disabled}
        onFocus={() => setWide(true)}
        onChange={setText}
      />
      {wide && hint ? <p className="faint reply-hint">{hint}</p> : null}
      {error ? <p className="launch-error">{error}</p> : null}
      <div className="thread-actions">
        <button type="submit" className="primary" disabled={disabled || text.trim().length === 0}>
          {pending ? words.sending : words.send}
        </button>
        {extra}
      </div>
    </form>
  )
}

/** Past this many lines or characters, a comment opens folded to its first few lines. */
const LONG_LINES = 16
const LONG_CHARS = 1200

function CommentView({
  login,
  avatarUrl,
  createdAt,
  body,
  bot = false,
}: {
  login: string
  avatarUrl: string | null
  createdAt: string
  body: string
  bot?: boolean
}) {
  const text = body.trim() ? body.replace(HTML_COMMENT, '') : ''
  const plain = displayBody(text)
  const long = plain.split('\n').length > LONG_LINES || plain.length > LONG_CHARS
  const [unfolded, setUnfolded] = useState(false)
  return (
    <div className="thread-comment">
      <div className="thread-meta">
        {avatarUrl ? <img className="avatar" src={avatarUrl} alt="" /> : <span className="avatar fallback">{login.slice(0, 1).toUpperCase()}</span>}
        <strong>{login}</strong>
        {bot ? (
          <span className="bot-tag" title={botLabel(login)}>
            bot
          </span>
        ) : null}
        {createdAt ? (
          <time dateTime={createdAt} title={formatExact(createdAt)}>
            {formatWhen(createdAt)}
          </time>
        ) : null}
      </div>
      {text ? (
        <div className={long && !unfolded ? 'comment-body folded' : 'comment-body'}>
          <Markdown text={text} />
        </div>
      ) : null}
      {long ? (
        <button type="button" className="ghost comment-fold" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
          {unfolded ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </div>
  )
}

function DiffHunk({ hunk }: { hunk: string }) {
  const lines = (hunk.endsWith('\n') ? hunk.slice(0, -1) : hunk).split('\n')
  return (
    <pre className="hunk">
      {lines.map((line, index) => (
        <div key={index} className={hunkKind(line)}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}

function hunkKind(line: string): string {
  if (line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('+++') || line.startsWith('---')) return 'meta'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'ctx'
}

const HTML_COMMENT = /<!--[\s\S]*?-->/g
const HTML_TAG =
  /<\/?(?:sub|sup|div|span|br|p|img|picture|source|a|b|i|em|strong|ul|ol|li|dl|dd|dt|details|summary|table|thead|tbody|tr|td|th|h[1-6]|code|pre|blockquote|hr|kbd|mark|small|center)(?:\s[^>\n]*)?\/?>/gi

/** A comment's text without its HTML, for searching it and measuring how long it is. */
export function displayBody(body: string): string {
  return body
    .replace(HTML_COMMENT, '')
    .replace(HTML_TAG, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&(?:apos|#39);/g, "'")
}

function locationLabel(thread: FeedbackThread): string {
  const path = thread.path ?? 'Discussion'
  if (thread.startLine && thread.line && thread.startLine !== thread.line) return `${path}:${thread.startLine}-${thread.line}`
  if (thread.line) return `${path}:${thread.line}`
  return path
}
