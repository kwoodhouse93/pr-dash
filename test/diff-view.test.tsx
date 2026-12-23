// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FeedbackPayload } from '../src/shared/feedback.ts'
import type { CodeTour } from '../src/shared/tour.ts'
import { api } from '../src/web/api.ts'
import { firstToReview, shortTitle } from '../src/web/diff/stack-strip.tsx'
import { DiffView } from '../src/web/diff/view.tsx'
import { FeedbackProvider } from '../src/web/feedback.tsx'
import { MenuProvider } from '../src/web/menus.tsx'
import { pullRequest } from './support/pull.ts'
import { editorField, typeInto } from './support/editor.ts'

vi.mock('../src/web/api.ts', () => ({
  api: { pullDiff: vi.fn(), pullFeedback: vi.fn(), submitReview: vi.fn(), fileText: vi.fn(), tour: vi.fn() },
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SHA = 'b'.repeat(40)

const feedback: FeedbackPayload = {
  counts: {
    threadCount: 0,
    unresolvedCount: 0,
    awaitingYouCount: 0,
    unreadCount: 0,
    resolvedUnreadCount: 0,
    awaitingThreadUrl: null,
    unresolvedThreadUrl: null,
    unreadThreadUrl: null,
    resolvedUnreadThreadUrl: null,
    commentAwaitingCount: 0,
    reviewCommentAwaitingCount: 0,
    threadsTruncated: false,
  },
  local: {},
  detail: { pullId: 'pr-7', title: 'Change 7', url: 'https://github.com/initech/frontend/pull/7', number: 7, threadsTruncated: false, notes: [], threads: [] },
}

describe('review page', () => {
  let root: Root | null = null
  const reviewed = vi.fn(async () => {})

  beforeEach(() => {
    localStorage.clear()
    reviewed.mockClear()
    vi.mocked(api.submitReview).mockReset().mockResolvedValue({ ok: true })
    vi.mocked(api.pullFeedback).mockResolvedValue(feedback)
    vi.mocked(api.pullDiff).mockResolvedValue({
      headSha: SHA,
      description: 'Swaps **old** for new.',
      filesTruncated: false,
      files: [
        { path: 'src/cart.ts', previousPath: null, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,2 +1,2 @@\n keep\n-old\n+new' },
        { path: 'logo.png', previousPath: null, status: 'added', additions: 0, deletions: 0, patch: null },
      ],
    })
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  async function render(viewer: string, extra: Partial<ComponentProps<typeof DiffView>> = {}) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <MenuProvider>
          <FeedbackProvider viewer={viewer} onCounts={() => {}}>
            <DiffView pr={pullRequest(7, { author: 'grace' })} onClose={() => {}} onReviewed={reviewed} {...extra} />
          </FeedbackProvider>
        </MenuProvider>,
      )
    })
  }

  async function click(element: Element | null | undefined) {
    await act(async () => {
      ;(element as HTMLElement).click()
    })
  }

  async function type(field: Element | null | undefined, text: string) {
    await act(async () => typeInto(field, text))
  }

  async function key(target: Element | Window, name: string) {
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
    })
  }

  function button(name: string): HTMLButtonElement | undefined {
    return [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)
  }

  it('shows each changed line, and says when GitHub sends no diff', async () => {
    await render('ada')
    const code = [...document.querySelectorAll('.dv-table.unified .dv-code')].map((cell) => cell.textContent)
    expect(code).toEqual(['keep', 'old', 'new'])
    const signs = [...document.querySelectorAll('.dv-table.unified .dv-sign')].map((cell) => cell.textContent)
    expect(signs).toEqual(['', '−', '+'])
    expect(document.querySelector('[aria-label="logo.png"]')?.textContent).toContain('binary or the diff is too large')
  })

  it('links to the pull request on GitHub', async () => {
    await render('ada')
    const link = document.querySelector<HTMLAnchorElement>('a[aria-label="Open on GitHub"]')
    expect(link?.getAttribute('href')).toBe(pullRequest(7).url)
    expect(link?.target).toBe('_blank')
  })

  it('opens a pull request you have not reviewed on its description, and one you have on its comments', async () => {
    await render('ada')
    const about = document.querySelector('#dv-panel-about') as HTMLElement
    expect(about.hidden).toBe(false)
    expect(about.querySelector('.md strong')?.textContent).toBe('old')
    expect(about.textContent).toContain('grace')

    act(() => root?.unmount())
    localStorage.clear()
    vi.mocked(api.pullDiff).mockResolvedValue({ headSha: SHA, description: '  ', filesTruncated: false, files: [] })
    await render('ada', { pr: pullRequest(7, { author: 'grace', viewerReviewedAt: '2026-12-01T00:00:00Z' }) })
    expect(document.querySelector('aside[aria-label="Pull request"]')).toBeNull()

    await click(document.querySelector('[aria-label="Show the description"]'))
    expect(document.querySelector('#dv-panel-about')?.textContent).toContain('No description.')
    await key(window, 'c')
    expect((document.querySelector('#dv-panel-about') as HTMLElement).hidden).toBe(true)
    expect((document.querySelector('#dv-panel-comments') as HTMLElement).hidden).toBe(false)
  })

  it('sets removed lines beside the lines that replaced them', async () => {
    localStorage.setItem('pr-dash:diff-prefs', JSON.stringify({ layout: 'split', tree: true }))
    await render('ada')
    const rows = [...document.querySelectorAll('.dv-table.split .dv-row')].map((row) =>
      [...row.querySelectorAll('.dv-code')].map((cell) => (cell.classList.contains('dv-none') ? null : cell.textContent)),
    )
    expect(rows).toEqual([
      ['keep', 'keep'],
      ['old', 'new'],
    ])
  })

  it('opens the unchanged lines between and after hunks from the file at the head commit', async () => {
    const lines = Array.from({ length: 60 }, (_, at) => `line ${at + 1}`)
    vi.mocked(api.fileText).mockResolvedValue({ text: `${lines.join('\n')}\n` })
    vi.mocked(api.pullDiff).mockResolvedValue({
      headSha: SHA,
      description: '',
      filesTruncated: false,
      files: [
        { path: 'src/cart.ts', previousPath: null, status: 'modified', additions: 1, deletions: 1, patch: '@@ -30,2 +30,2 @@\n line 30\n-old\n+line 31' },
      ],
    })
    await render('ada')
    const code = () => [...document.querySelectorAll('.dv-table .dv-code')].map((cell) => cell.textContent)
    const numbers = () => [...document.querySelectorAll('.dv-shown .dv-n')].map((cell) => cell.textContent)

    await click(document.querySelector('[aria-label="Show more lines above this change"]'))
    expect(api.fileText).toHaveBeenCalledWith(pullRequest(7).key, 'src/cart.ts', SHA)
    expect(code().slice(0, 2)).toEqual(['line 10', 'line 11'])
    expect(code()).toHaveLength(23)

    await click(document.querySelector('[aria-label="Show 9 hidden lines"]'))
    expect(code()[0]).toBe('line 1')
    expect(numbers().slice(0, 2)).toEqual(['1', '1'])

    await click(document.querySelector('[aria-label="Show more lines below the change above"]'))
    expect(code().slice(-2)).toEqual(['line 50', 'line 51'])
    await click(document.querySelector('[aria-label="Show 9 hidden lines"]'))
    expect(code().at(-1)).toBe('line 60')
    expect(document.querySelector('.dv-expand-button')).toBeNull()
  })

  it('comes back to a half-written comment with Back, and opens clean otherwise', async () => {
    await render('ada')
    await click(document.querySelector('[aria-label="Comment on src/cart.ts line 1"]'))
    await type(editorField('Comment'), 'Is this still')
    act(() => root?.unmount())

    await render('ada', { resumed: true })
    expect(document.querySelector('.dv-composer')?.textContent).toContain('Is this still')
    act(() => root?.unmount())

    await render('ada')
    expect(document.querySelector('.dv-composer')).toBeNull()
  })

  it('picks the lines a comment covers by dragging from the + button, and opens the box on release', async () => {
    await render('ada')
    const plus = document.querySelector('[aria-label="Comment on src/cart.ts line 1"]')
    const target = [...document.querySelectorAll('.dv-code')].find((cell) => cell.textContent === 'new')
    await act(async () => {
      plus?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }))
    })
    await act(async () => {
      plus?.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerId: 1, relatedTarget: target }))
    })
    expect(document.querySelectorAll('.dv-code.picked')).toHaveLength(2)
    expect(document.querySelector('.dv-composer')).toBeNull()
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))
    })
    expect(document.querySelector('.dv-composer')?.textContent).toContain('Comment on lines 1–2')
  })

  it('folds a file once it is marked viewed, and counts it', async () => {
    await render('ada')
    const section = document.querySelector('[aria-label="src/cart.ts"]')
    await click(section?.querySelector('.dv-viewed input'))
    expect(section?.querySelector('.dv-table')).toBeNull()
    expect(document.querySelector('.dv-progress')?.textContent).toBe('1/2 viewed')
    expect(document.querySelector('.dv-tree-file.seen')?.textContent).toContain('cart.ts')
  })

  it('collects line comments into a review and approves with them', async () => {
    await render('ada')
    await click(document.querySelector('button[aria-label="Comment on src/cart.ts old line 2"]'))
    await type(editorField('Comment'), 'Why drop this?')
    await click(button('Add to review'))
    expect(document.querySelector('.dv-draft')?.textContent).toContain('Why drop this?')
    expect(document.querySelector('.dv-review-count')?.textContent).toBe('1')

    await click(document.querySelector('.dv-review-toggle'))
    await click(document.querySelector('input[value="APPROVE"]'))
    await click(button('Submit'))

    expect(api.submitReview).toHaveBeenCalledWith({
      key: 'initech/frontend#7',
      commitId: SHA,
      event: 'APPROVE',
      body: '',
      comments: [expect.objectContaining({ path: 'src/cart.ts', side: 'LEFT', line: 2, startLine: null, body: 'Why drop this?' })],
    })
    expect(reviewed).toHaveBeenCalled()
    expect(localStorage.getItem('pr-dash:review-draft:initech/frontend#7')).toBeNull()
  })

  it('opens Finish review with R and picks the event with the next key, typing anything after it', async () => {
    await render('ada')
    const chosen = () => document.querySelector<HTMLInputElement>('input[name="review-event"]:checked')?.value
    const summary = () => editorField('Review summary')!

    await key(window, 'r')
    expect(chosen()).toBe('COMMENT')
    await key(summary(), 'n')
    expect(chosen()).toBe('REQUEST_CHANGES')
    await key(summary(), 'a')
    expect(chosen()).toBe('REQUEST_CHANGES')

    await key(window, 'Escape')
    await click(document.querySelector('.dv-review-toggle'))
    await key(summary(), 'a')
    expect(chosen()).toBe('COMMENT')
  })

  it('hides and shows the file tree with F', async () => {
    await render('ada')
    expect(document.querySelector('.dv-side')).not.toBeNull()
    await key(window, 'f')
    expect(document.querySelector('.dv-side')).toBeNull()
    await key(window, 'f')
    expect(document.querySelector('.dv-side')).not.toBeNull()
  })

  describe('side panels', () => {
    const withThread: FeedbackPayload = {
      ...feedback,
      counts: { ...feedback.counts, threadCount: 1, unresolvedCount: 1 },
      detail: {
        ...feedback.detail,
        threads: [
          {
            id: 't1',
            isResolved: false,
            isOutdated: false,
            resolvedBy: null,
            path: 'src/cart.ts',
            line: 2,
            startLine: null,
            url: null,
            diffHunk: null,
            commentsTruncated: false,
            comments: [
              {
                id: 'c1',
                author: { __typename: 'User', login: 'grace', avatarUrl: null },
                createdAt: '2026-12-01T12:00:00Z',
                body: 'Is new right here?',
                url: null,
                diffHunk: null,
              },
            ],
          },
        ],
      },
    }

    function prefs(): Record<string, unknown> {
      return JSON.parse(localStorage.getItem('pr-dash:diff-prefs') ?? '{}')
    }

    // Reviewed already, so the page does not open on the description by itself.
    const seen = { pr: pullRequest(7, { author: 'grace', viewerReviewedAt: '2026-12-01T00:00:00Z' }) }

    it('opens the comments beside the diff from the bar or C, loaded once with the diff, and remembers it', async () => {
      vi.mocked(api.pullFeedback).mockClear().mockResolvedValue(withThread)
      await render('ada', seen)
      const panel = () => document.querySelector('aside[aria-label="Pull request"]')
      const toggle = document.querySelector('[aria-label="Show comments"]')
      expect(toggle?.textContent).toBe('1')
      expect(panel()).toBeNull()

      await click(toggle)
      expect(panel()?.textContent).toContain('Is new right here?')
      expect(document.querySelector('.drawer-back')).toBeNull()
      expect(api.pullFeedback).toHaveBeenCalledTimes(1)
      expect(prefs().talk).toBe(true)

      vi.useFakeTimers()
      try {
        await key(window, 'c')
        await act(async () => {
          vi.runAllTimers()
        })
      } finally {
        vi.useRealTimers()
      }
      expect(panel()).toBeNull()
      expect(prefs().talk).toBe(false)
    })

    it('takes you from a thread in the comments to its lines in the diff', async () => {
      vi.mocked(api.pullFeedback).mockResolvedValue(withThread)
      localStorage.setItem('pr-dash:diff-prefs', JSON.stringify({ layout: 'unified', tree: true, talk: true }))
      await render('ada', seen)
      const inDiff = document.querySelector('.dv-main [data-thread="t1"]') as HTMLElement
      const scrolled = vi.fn()
      inDiff.scrollIntoView = scrolled

      const show = document.querySelector('#dv-panel-comments .thread-show')
      expect(show?.textContent).toBe('src/cart.ts:2')
      await click(show)
      await act(async () => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      })
      expect(scrolled).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })
      expect(document.querySelector('.dv-tree-file.active')?.textContent).toContain('cart.ts')
    })

    it('resizes the file tree and the comments with the arrow keys, within limits, and resets on double click', async () => {
      localStorage.setItem('pr-dash:diff-prefs', JSON.stringify({ layout: 'unified', tree: true, talk: true, treeWidth: 9000, talkWidth: 400 }))
      await render('ada', seen)
      const tree = document.querySelector('[aria-label="Resize the file tree"]')
      const talk = document.querySelector('[aria-label="Resize the side panel"]')
      expect(tree?.getAttribute('aria-valuenow')).toBe('520')

      await key(tree!, 'ArrowLeft')
      expect(prefs().treeWidth).toBe(504)
      expect((document.querySelector('.dv-side') as HTMLElement).style.width).toBe('504px')

      // The comments sit on the right, so the handle on their left edge widens them as it moves left.
      await key(talk!, 'ArrowLeft')
      expect(prefs().talkWidth).toBe(416)

      await act(async () => {
        tree?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      })
      expect(prefs().treeWidth).toBe(272)
    })
  })

  describe('in a stack', () => {
    const stack = [
      pullRequest(6, { author: 'grace', headRef: 'six', viewerReviewedAt: '2026-12-01T10:00:00Z', committedAt: '2026-12-01T09:00:00Z' }),
      pullRequest(7, { author: 'grace', baseRef: 'six', headRef: 'seven' }),
      pullRequest(8, { author: 'grace', baseRef: 'seven', headRef: 'eight', viewerReviewedAt: '2026-12-01T10:00:00Z', committedAt: '2026-12-02T09:00:00Z' }),
    ]

    it('shows where the pull request sits and how far each one is reviewed', async () => {
      await render('ada', { stack, onOpen: vi.fn() })
      const steps = [...document.querySelectorAll('.dv-stack-pr')].map((step) => [
        step.querySelector('.dv-stack-number')?.textContent,
        step.querySelector('.dv-stack-mark')?.getAttribute('aria-label'),
        step.getAttribute('aria-current'),
      ])
      expect(steps).toEqual([
        ['#6', 'Reviewed', null],
        ['#7', 'Not reviewed', 'page'],
        ['#8', 'Pushed to since your review', null],
      ])
    })

    it('counts comments not yet sent on each pull request, and reminds of them on closing', async () => {
      localStorage.setItem(
        'pr-dash:review-draft:initech/frontend#8',
        JSON.stringify({ headSha: SHA, body: '', comments: [{ id: 'x', path: 'a.ts', side: 'RIGHT', line: 1, startLine: null, body: 'Later' }] }),
      )
      await render('ada', { stack, onOpen: vi.fn() })
      const counts = [...document.querySelectorAll('.dv-stack-pr')].map((step) => step.querySelector('.dv-stack-pending')?.textContent ?? null)
      expect(counts).toEqual([null, null, '1'])
    })

    it('lists pull requests under the stack that are not on the lists, as links to GitHub', async () => {
      const below = [
        {
          key: 'initech/frontend#5',
          number: 5,
          title: 'feat(core): five',
          url: 'https://github.com/initech/frontend/pull/5',
          author: 'grace',
          isDraft: false,
          baseRef: 'main',
          headRef: 'five',
        },
      ]
      const onTop = stack.map((pr, at) => (at === 0 ? { ...pr, baseRef: 'five' } : pr))
      await render('ada', { stack: onTop, below, onOpen: vi.fn() })
      const outside = document.querySelector<HTMLAnchorElement>('a.dv-stack-pr.outside')
      expect(outside?.href).toBe('https://github.com/initech/frontend/pull/5')
      expect(outside?.textContent).toContain('five')
      expect(document.querySelector('.dv-stack-gap')).toBeNull()
    })

    it('gives each pull request its CI, reviews, threads and size, and colours it as the list does', async () => {
      const broken = stack.map((pr, at) => (at === 2 ? { ...pr, ci: 'red' as const, unresolvedCount: 3, changesRequested: true } : pr))
      await render('ada', { stack: broken, onOpen: vi.fn() })
      const top = document.querySelectorAll('.dv-stack-pr')[2]
      expect(top?.classList.contains('seg-broken')).toBe(true)
      expect([...(top?.querySelectorAll('.dv-fact') ?? [])].map((fact) => fact.textContent)).toEqual(['CI', 'Changes requested', '3', '+1−0'])
      expect(top?.querySelector('.dv-fact')?.classList.contains('ci-red')).toBe(true)
    })

    it('moves down and up the stack with [ and ]', async () => {
      const onOpen = vi.fn()
      await render('ada', { stack, onOpen })
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }))
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ']' }))
      })
      expect(onOpen.mock.calls).toEqual([['initech/frontend#6'], ['initech/frontend#8']])
    })

    it('opens the pull request stacked above once a review is sent', async () => {
      const onOpen = vi.fn()
      await render('ada', { stack, onOpen })
      await click(document.querySelector('.dv-review-toggle'))
      await click(document.querySelector('input[value="APPROVE"]'))
      await click(button('Submit & view next'))
      expect(api.submitReview).toHaveBeenCalledWith(expect.objectContaining({ key: 'initech/frontend#7', event: 'APPROVE' }))
      expect(onOpen).toHaveBeenCalledWith('initech/frontend#8')
      expect(reviewed).toHaveBeenCalled()
    })

    it('sends with ⌘↵ and sends then opens the next with ⌘⇧↵', async () => {
      const onOpen = vi.fn()
      await render('ada', { stack, onOpen })
      await click(document.querySelector('.dv-review-toggle'))
      await click(document.querySelector('input[value="APPROVE"]'))
      const summary = editorField('Review summary')
      await act(async () => {
        summary?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, shiftKey: true, bubbles: true }))
      })
      await act(async () => {})
      expect(api.submitReview).toHaveBeenCalledTimes(1)
      expect(onOpen).toHaveBeenCalledWith('initech/frontend#8')
    })

    it.each([
      { title: "feat(transfer): a sale's carry estimate", want: "a sale's carry estimate" },
      { title: 'fix!: stop double charging', want: 'stop double charging' },
      { title: 'Show the prorated amount', want: 'Show the prorated amount' },
    ])('shortens "$title" for the strip', ({ title, want }) => {
      expect(shortTitle(title)).toBe(want)
    })

    it('starts a stack review at the lowest pull request still waiting on you', () => {
      expect(firstToReview(stack, 'ada')?.number).toBe(7)
      const done = stack.map((pr) => ({ ...pr, viewerReviewedAt: '2026-12-03T00:00:00Z', committedAt: '2026-12-01T00:00:00Z' }))
      expect(firstToReview(done, 'ada')?.number).toBe(6)
      expect(firstToReview(stack, 'grace')?.number).toBe(6)
    })

    it('shows no stack for a pull request on its own', async () => {
      await render('ada', { stack: [], onOpen: vi.fn() })
      expect(document.querySelector('.dv-stack')).toBeNull()
    })
  })

  it('folds whitespace-only changes away with W', async () => {
    vi.mocked(api.pullDiff).mockResolvedValue({
      headSha: SHA,
      description: '',
      filesTruncated: false,
      files: [{ path: 'src/cart.ts', previousPath: null, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,1 +1,1 @@\n-  total()\n+    total()' }],
    })
    await render('ada')
    expect(document.querySelectorAll('.dv-code.dv-del, .dv-code.dv-add').length).toBeGreaterThan(0)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }))
    })
    expect(document.querySelectorAll('.dv-code.dv-del, .dv-code.dv-add')).toHaveLength(0)
    expect(document.querySelector('.dv-none')?.textContent).toBe('Only whitespace changed in this file.')
    expect(JSON.parse(localStorage.getItem('pr-dash:diff-prefs') ?? '{}').whitespace).toBe(false)
  })

  it('keeps drafts written on an earlier commit out of the review', async () => {
    localStorage.setItem(
      'pr-dash:review-draft:initech/frontend#7',
      JSON.stringify({
        headSha: 'c'.repeat(40),
        body: '',
        comments: [{ id: 'x', path: 'src/cart.ts', side: 'RIGHT', line: 2, startLine: null, body: 'Old note' }],
      }),
    )
    await render('ada')
    expect(document.querySelector('.dv-stale')?.textContent).toContain('1 pending comment was written before the branch moved on')
    expect(document.querySelector('.dv-review-count')).toBeNull()
    await click(button('Discard it'))
    expect(document.querySelector('.dv-stale')).toBeNull()
  })

  describe('find', () => {
    async function find(text: string) {
      const field = document.querySelector<HTMLInputElement>('.dv-find input')!
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        set?.call(field, text)
        field.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise((done) => setTimeout(done, 150))
      })
    }
    const count = () => document.querySelector('.dv-find-count')?.textContent

    async function press(init: KeyboardEventInit, target: Element | Window = window) {
      await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      })
    }

    it('opens with ⌘F, counts code, paths and comments, and opens the folded file a match is in', async () => {
      vi.mocked(api.pullFeedback).mockResolvedValue({
        ...feedback,
        detail: {
          ...feedback.detail,
          threads: [
            {
              id: 'th1',
              isResolved: false,
              isOutdated: false,
              resolvedBy: null,
              path: 'src/cart.ts',
              line: 2,
              startLine: null,
              diffSide: 'RIGHT',
              url: null,
              diffHunk: null,
              commentsTruncated: false,
              comments: [{ id: 'c1', author: null, createdAt: '', body: 'Is New right here?', url: null, diffHunk: null }],
            },
          ],
        },
      })
      vi.mocked(api.pullDiff).mockResolvedValue({
        headSha: SHA,
        description: '',
        filesTruncated: false,
        files: [
          { path: 'src/cart.ts', previousPath: null, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,2 +1,2 @@\n keep\n-old\n+new' },
          { path: 'src/new-thing.ts', previousPath: null, status: 'removed', additions: 0, deletions: 1, patch: '@@ -1 +0,0 @@\n-const renewed = 1' },
        ],
      })
      await render('ada')
      expect(document.querySelector('[aria-label="src/new-thing.ts"] .dv-table')).toBeNull()

      const opened = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
      await act(async () => {
        window.dispatchEvent(opened)
      })
      expect(opened.defaultPrevented).toBe(true)
      expect(document.querySelector('.dv-find input')).not.toBeNull()

      // "new" on the added line, in the comment, in the deleted file's path and in its code. Nothing is laid out here,
      // so the last file counts as the one being read, and the search starts at its first match.
      await find('new')
      expect(count()).toBe('3 of 4')
      await press({ key: 'Enter' }, document.querySelector('.dv-find input')!)
      expect(count()).toBe('4 of 4')
      expect(document.querySelector('[aria-label="src/new-thing.ts"] .dv-table')).not.toBeNull()
      await press({ key: 'g', metaKey: true })
      expect(count()).toBe('1 of 4')
      await press({ key: 'g', metaKey: true, shiftKey: true })
      expect(count()).toBe('4 of 4')
      await press({ key: 'Enter', shiftKey: true }, document.querySelector('.dv-find input')!)
      expect(count()).toBe('3 of 4')

      await click(document.querySelector('.dv-find-case'))
      await find('New')
      expect(count()).toBe('1 of 1')
      expect(JSON.parse(localStorage.getItem('pr-dash:diff-prefs') ?? '{}').matchCase).toBe(true)
      await find('nothing like it')
      expect(count()).toBe('No results')
    })

    it('closes with Escape before the page does', async () => {
      const closed = vi.fn()
      await render('ada', { onClose: closed })
      await click(document.querySelector('[aria-label="Find in the changes"]'))
      await find('keep')
      await press({ key: 'Escape' }, document.querySelector('.dv-find input')!)
      expect(document.querySelector('.dv-find')).toBeNull()
      expect(closed).not.toHaveBeenCalled()
      await press({ key: 'f', ctrlKey: true })
      expect(document.querySelector<HTMLInputElement>('.dv-find input')?.value).toBe('keep')
    })
  })

  it('offers only comments on your own pull request', async () => {
    await render('grace')
    await click(document.querySelector('.dv-review-toggle'))
    expect(document.querySelector('input[value="APPROVE"]')).toBeNull()
    expect(button('Submit')?.disabled).toBe(true)
  })

  it('walks the tour an agent wrote: files in its order, a card on each step, and a comment from one', async () => {
    localStorage.setItem('pr-dash:diff-prefs', JSON.stringify({ layout: 'unified', tree: true }))
    const tour = {
      headSha: SHA,
      summary: 'Swaps old for new.',
      files: [
        { path: 'logo.png', what: 'The new logo.', skim: true },
        { path: 'src/cart.ts', what: 'Where the cart reads its value.', skim: false },
      ],
      steps: [{ path: 'src/cart.ts', side: 'RIGHT', startLine: null, line: 2, title: 'The new value', body: 'Read from the **server**.' }],
    }
    const session = {
      provider: 't3' as const,
      agentId: 'tour-7',
      runId: 'run',
      kind: 'tour' as const,
      prompt: null,
      status: 'finished' as const,
      result: 'Done.',
      branch: null,
      environmentId: null,
      url: null,
      unreachableSince: null,
      createdAt: '2026-12-09T10:00:00Z',
      updatedAt: '2026-12-09T10:05:00Z',
    }
    vi.mocked(api.tour).mockResolvedValue({ tour: tour as CodeTour })
    const meta = { agentId: 'tour-7', writtenAt: '2026-12-09T10:05:00Z' }
    await render('ada', { pr: pullRequest(7, { author: 'grace', agentSessions: [session], tour: meta }) })
    expect(api.tour).toHaveBeenCalledWith(pullRequest(7).key)

    // Not yet reviewed, so it opens on the tour.
    expect((document.querySelector('#dv-panel-tour') as HTMLElement).hidden).toBe(false)
    expect(document.querySelector('#dv-panel-tour')?.textContent).toContain('Swaps old for new.')
    expect([...document.querySelectorAll('.dv-tour-files .dv-tree-label')].map((item) => item.textContent)).toEqual(['src/cart.ts', 'logo.png'])
    expect([...document.querySelectorAll('.dv-file')].map((item) => item.getAttribute('data-path'))).toEqual(['src/cart.ts', 'logo.png'])
    expect(document.querySelector('[data-path="src/cart.ts"] .dv-file-what')?.textContent).toBe('Where the cart reads its value.')

    const card = document.querySelector('.dv-main [data-step="step-1"]') as HTMLElement
    card.scrollIntoView = vi.fn()
    expect(card.querySelector('.md strong')?.textContent).toBe('server')
    await key(window, 'n')
    await act(async () => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    expect(card.classList.contains('current')).toBe(true)
    expect(card.scrollIntoView).toHaveBeenCalled()
    expect(document.querySelectorAll('.dv-gut.toured')).toHaveLength(1)

    await click(button('Comment on this'))
    expect(document.querySelector('.dv-composer')?.textContent).toContain('Comment on line 2')
  })
})
