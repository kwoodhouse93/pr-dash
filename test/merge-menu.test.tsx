// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { StackMethod } from '../src/shared/queue.ts'
import { DEFAULT_FILTERS, DEFAULT_SORT } from '../src/shared/types.ts'
import { buildOutline } from '../src/shared/view.ts'
import { MenuProvider } from '../src/web/menus.tsx'
import { PrTable } from '../src/web/table.tsx'
import { pullRequest } from './support/pull.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const approved = [{ login: 'grace', human: true, state: 'APPROVED' as const, submittedAt: '2026-10-02T01:00:00Z' }]
const stack = [pullRequest(1, { reviewers: approved }), pullRequest(2, { baseRef: 'branch-1', reviewers: approved })]
const single = [pullRequest(7, { reviewers: approved })]

describe('merge buttons', () => {
  let root: Root | null = null
  let queued: [string, StackMethod | undefined][] = []

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    queued = []
    document.body.innerHTML = ''
  })

  async function render(stackMethod: StackMethod, prs = stack) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const outline = buildOutline(prs, [], DEFAULT_FILTERS, DEFAULT_SORT)
    const ids = [...(outline.unassigned?.stacks ?? []), ...(outline.unassigned?.singles ?? [])].map((block) => block.id)
    await act(async () => {
      root?.render(
        <MenuProvider>
          <PrTable
            mode="mine"
            outline={outline}
            sort={DEFAULT_SORT}
            initiatives={[]}
            prByKey={new Map(prs.map((pr) => [pr.key, pr]))}
            showRepo={false}
            expanded={new Set(ids)}
            collapsed={new Set()}
            onSort={() => {}}
            onToggle={() => {}}
            onToggleSection={() => {}}
            onAssign={async () => {}}
            onCreateAssigned={async () => {}}
            onMerge={async (key, method) => {
              queued.push([key, method])
            }}
            onRetry={async () => {}}
            onStackMerge={async (key, method) => {
              queued.push([key, method])
            }}
            stackMethod={stackMethod}
            onMarkReady={async () => {}}
            queueByKey={new Map()}
            holds={new Map()}
            onRerun={async () => ''}
            onStartAgent={async () => ({ url: 'https://example.test' })}
            onRebase={async () => {}}
            flat={new Set()}
            onToggleFlat={() => {}}
            onRefreshPr={async () => {}}
            linearConfigured={false}
            onUpdateIssue={async () => {}}
            onLinkIssue={async () => {}}
            viewer={null}
            onFeedback={() => {}}
          />
        </MenuProvider>,
      )
    })
  }

  const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

  it('queues the stack the default way from the Merge button', async () => {
    await render('skip-rebase')
    const merge = button('Squash and merge #2 and 1 below')
    expect(merge?.title).toBe('Skip rebases')
    await act(async () => merge!.click())
    expect(queued).toEqual([['initech/frontend#2', 'skip-rebase']])
  })

  it('queues one merge another way from the arrow beside it', async () => {
    await render('one-at-a-time')
    await act(async () => button('Choose how to merge #2 and 1 below')!.click())
    const items = [...document.querySelectorAll<HTMLButtonElement>('.stack-method-menu [role="menuitem"]')]
    expect(items.map((item) => item.querySelector('.stack-method-name')?.textContent)).toEqual(['One at a timedefault', 'Skip rebases', 'Top-down'])
    await act(async () => items[2]!.click())
    expect(queued).toEqual([['initech/frontend#2', 'top-down']])
  })

  it('merges a single pull request as it stands when stacks skip rebases', async () => {
    await render('skip-rebase', single)
    const merge = button('Squash and merge #7')
    expect(merge?.title).toBe('As it stands')
    await act(async () => merge!.click())
    expect(queued).toEqual([['initech/frontend#7', 'skip-rebase']])
  })

  it('offers a single pull request the update choice but not top-down', async () => {
    await render('top-down', single)
    await act(async () => button('Choose how to merge #7')!.click())
    const items = [...document.querySelectorAll<HTMLButtonElement>('.stack-method-menu [role="menuitem"]')]
    expect(items.map((item) => item.querySelector('.stack-method-name')?.textContent)).toEqual(['Update first', 'As it standsdefault'])
    await act(async () => items[0]!.click())
    expect(queued).toEqual([['initech/frontend#7', 'one-at-a-time']])
  })
})
