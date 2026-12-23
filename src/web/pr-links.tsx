import { createContext, type MouseEvent, type ReactNode, useContext } from 'react'
import { graphitePrUrl } from './format.ts'
import { bringForward } from './desktop-window.ts'

/**
 * Where title, queue, and feedback links open. The Open column stays both hosts.
 * `dash` opens a table title on the review page here; links with nowhere here to go open on GitHub.
 */
export type PrLinkHost = 'dash' | 'github' | 'graphite'

/**
 * Graphite's own permalink, taken from the app client.
 * Review threads and inline comments use the changes tab; conversation comments
 * and review summaries use the activity tab. The id is GitHub's GraphQL node id
 * (`PRRT_…`, `PRRC_…`, `IC_…`, `PRR_…`), not the numeric id in a GitHub hash.
 */
export type GraphiteAnchor = { kind: 'thread' | 'comment' | 'discussion' | 'review'; id: string }

const GITHUB_PULL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/
const GITHUB_COMMENT_HASH = /^(?:discussion_r\d+|issuecomment-\d+|pullrequestreview-\d+|r\d+)$/

const PrLinksContext = createContext<PrLinkHost>('dash')

export function PrLinksProvider({ host, children }: { host: PrLinkHost; children: ReactNode }) {
  return <PrLinksContext.Provider value={host}>{children}</PrLinksContext.Provider>
}

export function usePrLinkHost(): PrLinkHost {
  return useContext(PrLinksContext)
}

export function usePrHref(githubUrl: string, anchor?: GraphiteAnchor | null): string {
  return prHref(githubUrl, usePrLinkHost(), anchor)
}

export function prHref(githubUrl: string, host: PrLinkHost, anchor?: GraphiteAnchor | null): string {
  if (host !== 'graphite') return githubUrl
  const pull = parseGithubPull(githubUrl)
  if (!pull) return githubUrl
  const base = graphitePrUrl(`${pull.owner}/${pull.repo}`, Number(pull.number))
  const hash = anchorHash(anchor)
  if (hash) {
    const tab = anchor?.kind === 'thread' || anchor?.kind === 'comment' ? 'changes' : 'activity'
    return `${base}/${tab}#${hash}`
  }
  if (pull.hash && GITHUB_COMMENT_HASH.test(pull.hash)) return githubUrl
  if (pull.hash) return githubUrl
  return base
}

/** Latest inline reply, so the Graphite link lands where the GitHub comment hash would. */
export function threadAnchor(thread: { id: string; comments: { id: string }[] }): GraphiteAnchor | null {
  for (let index = thread.comments.length - 1; index >= 0; index -= 1) {
    const id = thread.comments[index]?.id
    if (id) return { kind: 'comment', id }
  }
  return thread.id ? { kind: 'thread', id: thread.id } : null
}

export function noteAnchor(note: { id: string; kind: 'comment' | 'review' }): GraphiteAnchor | null {
  if (!note.id) return null
  return note.kind === 'review' ? { kind: 'review', id: note.id } : { kind: 'discussion', id: note.id }
}

export function linkHostName(href: string): 'GitHub' | 'Graphite' {
  return href.startsWith('https://app.graphite.com/') ? 'Graphite' : 'GitHub'
}

function parseGithubPull(url: string): { owner: string; repo: string; number: string; hash: string } | null {
  const match = GITHUB_PULL.exec(url)
  if (!match) return null
  const hash = new URL(url).hash.replace(/^#/, '')
  return { owner: match[1]!, repo: match[2]!, number: match[3]!, hash }
}

function anchorHash(anchor: GraphiteAnchor | null | undefined): string | null {
  const id = anchor?.id
  if (!anchor || !id) return null
  const prefix = anchor.kind === 'thread' ? 'thread' : anchor.kind === 'comment' ? 'comment' : anchor.kind === 'discussion' ? 'discussion' : 'review'
  return `${prefix}-${encodeURIComponent(id)}`
}

/** `owner/repo#123` for a pull request's GitHub URL, or null when the URL is not one. */
export function pullKeyOf(url: string): string | null {
  const match = GITHUB_PULL.exec(url)
  return match ? `${match[1]}/${match[2]}#${match[3]}` : null
}

/** A thread or a conversation comment for the review page to show once it has loaded. */
export type ReviewFocus = { kind: 'thread' | 'note'; id: string }

type ReviewOpener = {
  open: (key: string, focus?: ReviewFocus) => void
  /** The pull request on the review page now, whose own links go to the host instead of opening it again. */
  shown: string | null
  /** Puts the review page away, if it is open, for whatever is under it. */
  close: () => void
}

/** Set by the review page's provider. */
export const OpenReviewContext = createContext<ReviewOpener>({ open: () => {}, shown: null, close: () => {} })

/**
 * Opens a page from the rail or the status bar. In the desktop app they show round a tab, so the dashboard may be behind
 * it, and a review may be open over the page, which nothing on the rail could reach otherwise.
 */
export function useOpenFromFrame<Page>(onPage: (page: Page) => void): (page: Page) => void {
  const review = useContext(OpenReviewContext)
  return (page) => {
    // One still being read has yet to show, and would come up over the page.
    review.close()
    onPage(page)
    bringForward()
  }
}

/** Opens a pull request on the review page, by its key, whether or not it is on a list. */
export function useOpenReview(): ReviewOpener['open'] {
  return useContext(OpenReviewContext).open
}

/** The key a plain click on this link opens on the review page, or null when it goes to the host. */
export function useReviewKey(url: string, reviewKey?: string): string | null {
  const host = usePrLinkHost()
  const { shown } = useContext(OpenReviewContext)
  const key = host === 'dash' ? (reviewKey ?? pullKeyOf(url)) : null
  return key && key !== shown ? key : null
}

/**
 * A link to a pull request. Set to open here, a plain click opens the review page and a new-tab click still opens
 * GitHub; otherwise it opens on the chosen host. `onOpen` runs after the review page is asked for, so a drawer can close.
 */
export function PrLink({
  url,
  anchor,
  focus,
  className,
  title,
  reviewKey,
  onOpen,
  children,
}: {
  url: string
  /** The pull request to review when it is not the one `url` names, as for a stack's first one waiting. */
  reviewKey?: string
  anchor?: GraphiteAnchor | null
  focus?: ReviewFocus
  className?: string
  title?: string
  onOpen?: () => void
  children: ReactNode
}) {
  const host = usePrLinkHost()
  const { open } = useContext(OpenReviewContext)
  const key = useReviewKey(url, reviewKey)
  return (
    <a
      className={className}
      href={prHref(url, host, anchor)}
      target="_blank"
      rel="noreferrer"
      title={title}
      onClick={(event: MouseEvent) => {
        if (!key || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        open(key, focus)
        onOpen?.()
      }}
    >
      {children}
    </a>
  )
}
