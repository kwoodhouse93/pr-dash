// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { Check, PullRequest } from '../src/shared/types.ts'
import { About } from '../src/web/diff/about.tsx'
import { pullRequest } from './support/pull.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function check(name: string, conclusion: string | null, over: Partial<Check> = {}): Check {
  return {
    name,
    status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion,
    required: true,
    url: `https://github.com/initech/frontend/actions/runs/1/${name}`,
    workflowName: 'CI',
    workflowRunId: 1,
    startedAt: '2026-12-01T12:00:00Z',
    completedAt: conclusion ? '2026-12-01T12:05:00Z' : null,
    ...over,
  }
}

describe('About panel', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  function render(pr: PullRequest) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root?.render(<About pr={pr} description="" />))
  }

  const rows = (label: string) =>
    [...document.querySelectorAll(`section[aria-label="${label}"] .dv-about-rows > li`)].map((row) =>
      [...row.children].map((part) => part.textContent).join(' '),
    )

  it('lists who reviewed, who is still asked, and how many approvals are required', () => {
    render(
      pullRequest(7, {
        requiredApprovals: 2,
        reviewers: [{ login: 'grace', human: true, state: 'APPROVED', submittedAt: null }],
        requestedReviewers: [
          { name: 'linus', avatarUrl: null, team: false },
          { name: 'initech/payments', avatarUrl: null, team: true },
        ],
      }),
    )
    expect(document.querySelector('section[aria-label="Reviewers"] h3')?.textContent).toContain('1 of 2 required approvals')
    expect(rows('Reviewers')).toEqual(['G grace Approved', 'L linus Awaiting review', 'P initech/payments (team) Awaiting review'])
  })

  it('shows failing and running checks with links, and folds the passed ones', () => {
    render(pullRequest(7, { checks: [check('lint', 'SUCCESS'), check('test', 'FAILURE'), check('e2e', null)] }))
    expect(document.querySelector('section[aria-label="Checks"] h3')?.textContent).toContain('1 failed · 1 running · 1 passed')
    const open = [...document.querySelectorAll('section[aria-label="Checks"] > .dv-about-rows li')].map((row) => row.textContent)
    expect(open).toEqual([expect.stringContaining('test'), expect.stringContaining('e2e')])
    expect(document.querySelector<HTMLAnchorElement>('a[href$="/test"]')).not.toBeNull()
    const passed = document.querySelector('details.dv-about-passed')
    expect(passed?.hasAttribute('open')).toBe(false)
    expect(passed?.querySelector('summary')?.textContent).toBe('1 passed')
  })
})
