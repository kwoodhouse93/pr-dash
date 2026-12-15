// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TrainLine, TrainsSnapshot } from '../src/shared/trains.ts'
import { cardState, cutLabel, ReleasesButton, ReleasesPage } from '../src/web/trains.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const now = Date.parse('2026-12-15T12:00:00Z')

const line: TrainLine = {
  repo: 'acme/api',
  name: 'api',
  live: { sha: 'a'.repeat(40), tag: 'v1.2.0', at: '2026-12-15T10:20:00Z' },
  current: {
    id: 7,
    tag: 'v1.3.0',
    sha: 'b'.repeat(40),
    url: 'https://github.com/acme/api/actions/runs/7',
    stage: 'waiting',
    startedAt: '2026-12-15T11:50:00Z',
    updatedAt: '2026-12-15T11:50:00Z',
    pulls: [
      { number: 12, title: 'Speed up search', sha: 'b'.repeat(40), author: 'ada' },
      { number: null, title: 'Bump a version', sha: 'c'.repeat(40), author: 'bot' },
    ],
    steps: [],
  },
  recent: [
    {
      id: 6,
      tag: 'v1.2.0',
      sha: 'a'.repeat(40),
      url: 'https://github.com/acme/api/actions/runs/6',
      stage: 'shipped',
      startedAt: '2026-12-15T10:00:00Z',
      updatedAt: '2026-12-15T10:20:00Z',
    },
  ],
  hold: { by: 'grace', reason: 'staging is down', at: '2026-12-15T11:30:00Z' },
  nextCut: '2026-12-15T14:00:00Z',
  unshipped: 3,
  error: null,
}

const trains: TrainsSnapshot = {
  source: 'acme/deploys/trains.json',
  lines: [line],
  shipping: [
    {
      key: 'acme/api#12',
      repo: 'acme/api',
      number: 12,
      title: 'Speed up search',
      url: 'https://github.com/acme/api/pull/12',
      mergedAt: '2026-12-15T11:00:00Z',
      status: 'waiting',
      train: 'v1.3.0',
      detail: null,
    },
    {
      key: 'acme/api#13',
      repo: 'acme/api',
      number: 13,
      title: 'Fix checkout',
      url: 'https://github.com/acme/api/pull/13',
      mergedAt: '2026-12-15T11:30:00Z',
      status: 'failed',
      train: null,
      detail: 'test / unit failure',
    },
  ],
  readAt: '2026-12-15T12:00:00Z',
  error: null,
}

describe('the Releases page', () => {
  let root: Root | null = null
  let host: HTMLDivElement

  function render(node: React.ReactNode) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(node))
  }

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    host.remove()
  })

  it('leads with one state for each repository and groups your pull requests by where they are', () => {
    render(<ReleasesPage trains={trains} now={now} onSettings={() => {}} />)
    const card = host.querySelector('.release-card')!
    expect(card.querySelector('.release-card-state')?.textContent).toBe('Held')
    expect(card.textContent).toContain('by grace: staging is down')
    expect(card.textContent).toContain('Next train held')
    const groups = [...host.querySelectorAll('.release-group h3')].map((heading) => heading.textContent)
    expect(groups).toEqual(['In a train 1', 'On staging 1'])
    expect(host.textContent).toContain('v1.3.0 · waiting for approval')
    expect(host.textContent).toContain('Failed: test / unit failure')
    expect(host.querySelector('.release-details')).toBeNull()
  })

  it('opens the train of a repository from its card, with history behind a toggle', () => {
    render(<ReleasesPage trains={trains} now={now} onSettings={() => {}} />)
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    const details = host.querySelector('.release-details')!
    expect(details.textContent).toContain('Speed up search')
    const commit = [...details.querySelectorAll('a')].find((link) => link.textContent?.includes('Bump a version'))
    expect(commit?.getAttribute('href')).toBe(`https://github.com/acme/api/commit/${'c'.repeat(40)}`)
    expect(details.textContent).not.toContain('Shipped')
    act(() => details.querySelector<HTMLButtonElement>('.release-toggle')!.click())
    expect(details.textContent).toContain('Shipped')
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    expect(host.querySelector('.release-details')).toBeNull()
  })

  it('points to Settings when no train config is set', () => {
    const onSettings = vi.fn()
    render(<ReleasesPage trains={{ ...trains, source: null, lines: [], shipping: [] }} now={now} onSettings={onSettings} />)
    expect(host.textContent).toContain('No release trains set up')
    act(() => host.querySelector<HTMLButtonElement>('button.primary')!.click())
    expect(onSettings).toHaveBeenCalledOnce()
  })

  it('marks the top bar button when one of your pull requests waits for approval', () => {
    render(<ReleasesButton trains={trains} pressed={false} onClick={() => {}} />)
    const button = host.querySelector('button')!
    expect(button.getAttribute('aria-label')).toBe('Releases · 1 of your pull requests wait for approval')
    expect(button.querySelector('.pip.waiting')).not.toBeNull()
  })
})

describe('cutLabel', () => {
  const morning = new Date(2026, 11, 15, 9, 0).getTime()

  it('says how long until a cut later today', () => {
    expect(cutLabel(new Date(2026, 11, 15, 11, 30).toISOString(), morning)).toMatch(/, in 2h 30m$/)
  })

  it('names the day of a cut on another day', () => {
    expect(cutLabel(new Date(2026, 11, 16, 10, 0).toISOString(), morning)).not.toContain(', in ')
  })
})

describe('cardState', () => {
  const quiet: TrainLine = { ...line, hold: null, current: null }
  const cases: { name: string; line: TrainLine; want: string }[] = [
    { name: 'an error comes first', line: { ...line, error: 'boom' }, want: 'Could not read' },
    { name: 'then a hold', line, want: 'Held' },
    { name: 'then a train waiting', line: { ...line, hold: null }, want: 'Waiting for approval' },
    { name: 'then one deploying', line: { ...line, hold: null, current: { ...line.current!, stage: 'deploying' } }, want: 'Deploying' },
    { name: 'nothing waiting for production', line: { ...quiet, unshipped: 0 }, want: 'Up to date' },
    { name: 'commits waiting for a train', line: quiet, want: 'No train running' },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      expect(cardState(tt.line).title).toBe(tt.want)
    })
  }
})
