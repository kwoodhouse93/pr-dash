// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_FILTERS, DEFAULT_SORT, type LinearIssue } from '../src/shared/types.ts'
import { buildOutline, LOOSE_SECTION } from '../src/shared/view.ts'
import { MenuProvider } from '../src/web/menus.tsx'
import { PrTable } from '../src/web/table.tsx'
import { pullRequest } from './support/pull.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const issue = (identifier: string): LinearIssue[] => [{ identifier, title: identifier, url: null, projectId: null, projectName: null }]
const approved = [{ login: 'grace', human: true, state: 'APPROVED' as const, submittedAt: '2026-10-02T01:00:00Z' }]
// One stack of three: #1 and #2 close ENG-1, and #3 on top closes ENG-2.
const prs = [
  pullRequest(1, { reviewers: approved, linearIssues: issue('ENG-1') }),
  pullRequest(2, { baseRef: 'branch-1', reviewers: approved, linearIssues: issue('ENG-1') }),
  pullRequest(3, { baseRef: 'branch-2', reviewers: approved, linearIssues: issue('ENG-2') }),
]

describe('stack map', () => {
  let root: Root | null = null
  let toggled: string[] = []
  let sections: string[] = []
  let queued: string[] = []

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    toggled = []
    sections = []
    queued = []
    document.body.innerHTML = ''
  })

  async function render({ expandAll = true, collapsed = new Set<string>(), list = prs } = {}) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const outline = buildOutline(list, [], DEFAULT_FILTERS, DEFAULT_SORT)
    const ids = outline.looseIssues.flatMap((bucket) => bucket.stacks.map((block) => `${bucket.id}:${block.id}`))
    await act(async () => {
      root?.render(
        <MenuProvider>
          <PrTable
            mode="mine"
            outline={outline}
            sort={DEFAULT_SORT}
            initiatives={[]}
            prByKey={new Map(list.map((pr) => [pr.key, pr]))}
            showRepo={false}
            expanded={new Set(expandAll ? ids : [])}
            collapsed={collapsed}
            onSort={() => {}}
            onToggle={(id) => toggled.push(id)}
            onToggleSection={(id) => sections.push(id)}
            onAssign={async () => {}}
            onCreateAssigned={async () => {}}
            onMerge={async () => {}}
            onRetry={async () => {}}
            onStackMerge={async (key) => {
              queued.push(key)
            }}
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
    return outline
  }

  const chipOn = (number: number) => document.querySelector<HTMLButtonElement>(`tr[data-row="initech/frontend#${number}"] .stack-map`)
  const segments = (chip: HTMLElement) => [...chip.querySelectorAll('.seg')].map((seg) => (seg.classList.contains('out') ? 'out' : 'here'))

  it('puts the whole stack on every row, outlining what is listed in another section', async () => {
    await render()
    for (const number of [1, 2]) expect(segments(chipOn(number)!)).toEqual(['here', 'here', 'out'])
    expect(segments(chipOn(3)!)).toEqual(['out', 'out', 'here'])
  })

  it('leaves a stack that is listed whole without a map', async () => {
    await render({ list: prs.map((pr) => ({ ...pr, linearIssues: issue('ENG-1') })) })
    expect(document.querySelectorAll('tr[data-row]').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('.stack-map')).toHaveLength(0)
  })

  it('lists the stack top first and goes to a pull request in another section, opening what folds it', async () => {
    const outline = await render({ expandAll: false, collapsed: new Set(['loose:ENG-1']) })
    // ENG-2 holds only #3, so its row is a folded stack that stands for #3 alone.
    const chip = document.querySelector<HTMLButtonElement>('tr[data-keys="initech/frontend#3"] .stack-map')!
    await act(async () => chip.click())
    const rows = [...document.querySelectorAll('.stack-map-menu .stack-map-row')]
    expect(rows.map((row) => row.querySelector('.stack-map-number')?.textContent)).toEqual(['#3', '#2', '#1'])
    expect(rows[0]!.classList.contains('current')).toBe(true)
    await act(async () => (rows[2] as HTMLButtonElement).click())
    const eng1 = outline.looseIssues.find((bucket) => bucket.issueId === 'ENG-1')!
    expect(sections).toEqual(['loose:ENG-1'])
    expect(toggled).toEqual([`${eng1.id}:${eng1.stacks[0]!.id}`])
    expect(sections).not.toContain(LOOSE_SECTION)
  })

  it('merges from the top of what this section lists, down to the trunk', async () => {
    await render()
    await act(async () => chipOn(1)!.click())
    const merge = document.querySelector<HTMLButtonElement>('.stack-map-menu button[aria-label="Squash and merge #2 and the 1 below it"]')!
    expect(merge.textContent).toContain('Merge 2 pull requests')
    await act(async () => merge.click())
    expect(queued).toEqual(['initech/frontend#2'])
  })

  it('shows the pull requests a gap line stands for in place, dimmed, until it is pressed again', async () => {
    await render()
    const gap = () => [...document.querySelectorAll<HTMLButtonElement>('.gap-toggle')].find((button) => button.textContent?.includes('below'))!
    expect(gap().textContent).toBe('… 2 pull requests below · other issues')
    await act(async () => gap().click())
    expect(gap().getAttribute('aria-expanded')).toBe('true')
    expect(gap().textContent).toBe('Hide 2 pull requests below · other issues')
    expect([...document.querySelectorAll('tr.ghost')].map((row) => row.getAttribute('data-row'))).toEqual(['initech/frontend#2', 'initech/frontend#1'])
    await act(async () => gap().click())
    expect(document.querySelectorAll('tr.ghost')).toHaveLength(0)
  })
})
