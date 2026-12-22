// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShipRow, TrainLine, TrainsSnapshot } from '../src/shared/trains.ts'
import { canCut, cardState, cutLabel, dayStops, needsYou, passedBy, ReleasesButton, ReleasesPage, shipWhen } from '../src/web/trains.tsx'
import { api } from '../src/web/api.ts'
import { readEvery, wentLive } from '../src/web/use-trains.ts'

vi.mock('../src/web/api.ts', () => ({ api: { approveTrain: vi.fn(), cutTrain: vi.fn(), holdTrains: vi.fn(), rerunChecks: vi.fn() } }))
vi.mock('../src/web/toasts.tsx', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }))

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
    canApprove: true,
  },
  next: null,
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
  day: null,
  holdUrl: 'https://github.com/acme/api/actions/workflows/release-hold.yml',
  holdChange: null,
  cutUrl: 'https://github.com/acme/api/actions/workflows/release-train-cut.yml',
  cut: null,
  rerunId: 11,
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
      detailUrl: null,
      job: null,
      since: null,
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
      detailUrl: 'https://github.com/acme/api/actions/runs/9/job/1',
      job: 'test / unit',
      since: null,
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
    render(<ReleasesPage viewer="ada" trains={trains} now={now} onSettings={() => {}} onTrains={() => {}} />)
    const card = host.querySelector('.release-card')!
    expect(card.querySelector('.release-card-state')?.textContent).toBe('Held')
    expect(card.textContent).toContain('by grace, 30m ago')
    expect(card.textContent).toContain('Next train held')
    const groups = [...host.querySelectorAll('.release-group h3')].map((heading) => heading.textContent)
    expect(groups).toEqual(['In a train 1', 'On staging 1'])
    expect(host.textContent).toContain('Waiting 10m for approval')
    expect(host.textContent).toContain('unit failed')
    expect(host.querySelector('.release-details')).toBeNull()
    expect(host.querySelector('[aria-label="Needs you"]')?.textContent).toContain('Review in GitHub')
  })

  it('says how old the trains are only while they are from before', () => {
    const page = (kept: boolean) => <ReleasesPage viewer="ada" trains={{ ...trains, kept }} now={now + 60 * 60_000} onSettings={() => {}} onTrains={() => {}} />
    render(page(true))
    expect(host.querySelector('.release-kept')?.textContent).toMatch(/^Last read 1h.*Checking GitHub/)
    act(() => root!.render(page(false)))
    expect(host.querySelector('.release-kept')).toBeNull()
  })

  it('draws today on a card when the repository has slots today', () => {
    const day = { slots: ['2026-12-15T10:00:00Z', '2026-12-15T14:00:00Z'], runs: [{ tag: 'v1.2.0', stage: 'shipped' as const, at: '2026-12-15T10:00:30Z' }] }
    render(<ReleasesPage viewer="ada" trains={{ ...trains, lines: [{ ...line, day }] }} now={now} onSettings={() => {}} onTrains={() => {}} />)
    expect(host.querySelector('.release-day')?.getAttribute('aria-label')).toBe('Today: 2 trains scheduled or run, 1 shipped')
    expect(host.querySelectorAll('.release-day-stop')).toHaveLength(2)
  })

  it('opens the train of a repository from its card, with history behind a toggle', () => {
    render(<ReleasesPage viewer="ada" trains={trains} now={now} onSettings={() => {}} onTrains={() => {}} />)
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

  const next = {
    ready: [
      { number: 14, title: 'Cache the rates', sha: 'd'.repeat(40), author: 'ada' },
      { number: 15, title: 'Trim the logs', sha: 'e'.repeat(40), author: 'grace' },
    ],
    staging: [
      {
        number: 16,
        title: 'Retry webhooks',
        sha: 'f'.repeat(40),
        author: 'ada',
        check: { state: 'failed' as const, reason: 'test / unit failure', job: 'test / unit', url: 'https://github.com/acme/api/actions/runs/16', since: null },
      },
    ],
  }
  const openCard = (over: Partial<TrainLine>) => {
    render(<ReleasesPage viewer="ada" trains={{ ...trains, lines: [{ ...line, ...over }] }} now={now} onSettings={() => {}} onTrains={() => {}} />)
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    return host.querySelector('.release-details')!
  }
  const rowsOf = (details: Element) => [...details.querySelectorAll('.queue-row')].map((row) => row.textContent)

  it('lists what the next train carries when none is running, marking yours and what is still on staging', () => {
    const details = openCard({ current: null, hold: null, next })
    expect(details.querySelector('h2')?.textContent).toContain(', in 2h 0m · 2 changes, 1 yours')
    expect(rowsOf(details)).toEqual(['#14Cache the ratesYou', '#15Trim the logsgrace', '#16Retry webhooksunit failedYou'])
    expect(details.querySelector('h3')?.textContent).toBe('On staging 1')
  })

  it.each([
    { name: 'trains are held', over: { next }, want: 'held · 2 changes, 1 yours' },
    { name: 'nothing has passed staging', over: { hold: null, nextCut: null, next: { ...next, ready: [] } }, want: 'nothing ready yet' },
  ])('says so in place of the time or count when $name', ({ over, want }) => {
    expect(openCard({ current: null, ...over }).querySelector('h2 span')?.textContent).toBe(want)
  })

  it.each([
    { name: 'everything is live', next: { ready: [], staging: [] } },
    { name: 'the commits could not be listed', next: null },
  ])('says no train is under way when $name', ({ next: empty }) => {
    expect(openCard({ current: null, next: empty }).textContent).toContain('No train is waiting or deploying.')
  })

  it('keeps the next train folded under the one that is running', () => {
    const details = openCard({ next })
    expect(rowsOf(details)).toEqual(['#12Speed up searchYou', 'cccccccBump a versionbot'])
    const toggle = details.querySelector<HTMLButtonElement>('.release-toggle')!
    expect(toggle.textContent).toBe('Next train (2) · 1 on staging')
    act(() => toggle.click())
    expect(rowsOf(details)).toHaveLength(5)
  })

  it('points to Settings when no train config is set', () => {
    const onSettings = vi.fn()
    render(<ReleasesPage viewer="ada" trains={{ ...trains, source: null, lines: [], shipping: [] }} now={now} onSettings={onSettings} onTrains={() => {}} />)
    expect(host.textContent).toContain('No release trains set up')
    act(() => host.querySelector<HTMLButtonElement>('button.primary')!.click())
    expect(onSettings).toHaveBeenCalledOnce()
  })

  function typeReason(text: string) {
    const field = host.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function submit() {
    await act(async () => {
      host.querySelector('form.release-dialog')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }

  it('offers approve, reject and lifting the hold for a waiting, held train you may approve', () => {
    render(<ReleasesPage viewer="ada" trains={trains} now={now} onSettings={() => {}} onTrains={() => {}} />)
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    const hold = host.querySelector('.release-hold')!
    expect(hold.textContent).toContain('Held by grace 30m ago')
    expect(hold.textContent).toContain('staging is down')
    expect(hold.querySelector('button')?.textContent).toBe('Lift hold')
    expect([...host.querySelectorAll('.release-actions button')].map((button) => button.textContent)).toEqual(['Approve', 'Reject'])
  })

  it('approves a train only after showing its changes, and takes the trains GitHub returns', async () => {
    const after = { ...trains, readAt: '2026-12-15T12:01:00Z' }
    vi.mocked(api.approveTrain).mockResolvedValue(after)
    const onTrains = vi.fn()
    render(<ReleasesPage viewer="ada" trains={trains} now={now} onSettings={() => {}} onTrains={onTrains} />)
    const approve = [...host.querySelectorAll<HTMLButtonElement>('.release-need button')].find((button) => button.textContent === 'Approve')!
    act(() => approve.click())
    const dialog = host.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Approve v1.3.0?')
    expect(dialog.textContent).toContain('Deploys 2 api changes to production.')
    expect(dialog.textContent).toContain('#12 Speed up search')
    expect(api.approveTrain).not.toHaveBeenCalled()
    typeReason('Looks good')
    await submit()
    expect(api.approveTrain).toHaveBeenCalledWith('acme/api', 7, 'approved', 'Looks good')
    expect(onTrains).toHaveBeenCalledWith(after)
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('keeps the dialog open with GitHub\u2019s reason when it refuses', async () => {
    vi.mocked(api.holdTrains).mockRejectedValue(new Error('Resource not accessible by integration'))
    render(<ReleasesPage viewer="ada" trains={trains} now={now} onSettings={() => {}} onTrains={() => {}} />)
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    act(() => host.querySelector<HTMLButtonElement>('.release-hold button')!.click())
    const dialog = host.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('staging is downHeld by grace, 30m ago')
    expect(dialog.querySelector('a')?.getAttribute('href')).toBe(line.holdUrl)
    await submit()
    expect(api.holdTrains).toHaveBeenCalledWith('acme/api', 'release', '')
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Resource not accessible by integration')
  })

  it('needs a reason before it holds trains', async () => {
    vi.mocked(api.holdTrains).mockResolvedValue(trains)
    render(
      <ReleasesPage viewer="ada" trains={{ ...trains, lines: [{ ...line, hold: null, current: null }] }} now={now} onSettings={() => {}} onTrains={() => {}} />,
    )
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    act(() => [...host.querySelectorAll<HTMLButtonElement>('.release-actions button')].find((button) => button.textContent === 'Hold trains')!.click())
    const confirm = () => host.querySelector<HTMLButtonElement>('.release-dialog button[type="submit"]')!
    expect(confirm().disabled).toBe(true)
    typeReason('Database upgrade')
    expect(confirm().disabled).toBe(false)
    await submit()
    expect(api.holdTrains).toHaveBeenCalledWith('acme/api', 'set', 'Database upgrade')
  })

  it('cuts a train only after showing what is ready and which waiting train it replaces', async () => {
    vi.mocked(api.cutTrain).mockResolvedValue(trains)
    const details = openCard({ hold: null, next })
    const cut = [...details.querySelectorAll<HTMLButtonElement>('.release-actions button')].find((button) => button.textContent === 'Cut train now')!
    act(() => cut.click())
    const dialog = host.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('It replaces v1.3.0, which is waiting for approval, and carries its 2 changes too.')
    expect([...dialog.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['#14 Cache the rates ada', '#15 Trim the logs grace'])
    expect(dialog.querySelector('a')?.getAttribute('href')).toBe(line.cutUrl)
    expect(api.cutTrain).not.toHaveBeenCalled()
    await submit()
    expect(api.cutTrain).toHaveBeenCalledWith('acme/api')
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('links to the run in place of the button while a train is being cut', () => {
    const details = openCard({ hold: null, next, cut: cut('cutting') })
    expect(details.querySelector('.release-actions a')?.getAttribute('href')).toBe(cut('cutting').url)
    expect(details.querySelector('.release-actions')?.textContent).not.toContain('Cut train now')
  })

  it('keeps asking about the train a dialog opened with, and says when that one no longer waits', () => {
    render(<ReleasesPage viewer="ada" trains={trains} now={now} onSettings={() => {}} onTrains={() => {}} />)
    act(() => host.querySelector<HTMLButtonElement>('.release-need button')!.click())
    const newer = { ...line.current!, id: 8, tag: 'v1.4.0', pulls: [] }
    act(() =>
      root!.render(
        <ReleasesPage viewer="ada" trains={{ ...trains, lines: [{ ...line, current: newer }] }} now={now} onSettings={() => {}} onTrains={() => {}} />,
      ),
    )
    const dialog = host.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Approve v1.3.0?')
    expect(dialog.textContent).toContain('#12 Speed up search')
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('v1.3.0 is no longer waiting for approval.')
    expect(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true)
  })

  it('runs the newest commit’s failed checks again from a failing job’s line, with no dialog', async () => {
    vi.mocked(api.rerunChecks).mockResolvedValue(trains)
    render(<ReleasesPage viewer="ada" trains={trains} now={now} onSettings={() => {}} onTrains={() => {}} />)
    const rerun = [...host.querySelectorAll<HTMLButtonElement>('.release-need button')].find((button) => button.textContent === 'Run again')!
    await act(async () => rerun.click())
    expect(api.rerunChecks).toHaveBeenCalledWith('acme/api', 11)
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('offers no approval when GitHub says you may not approve', () => {
    const current = { ...line.current!, canApprove: false }
    render(
      <ReleasesPage viewer="ada" trains={{ ...trains, lines: [{ ...line, current, holdUrl: null }] }} now={now} onSettings={() => {}} onTrains={() => {}} />,
    )
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    expect(host.querySelector('.release-actions')).toBeNull()
    expect([...host.querySelectorAll('.release-need button')].map((button) => button.textContent)).toEqual(['Run again'])
  })

  it('offers no second hold or lift while GitHub is at the first', () => {
    const holdChange = { action: 'release' as const, at: '2026-12-15T11:59:50Z', late: false }
    render(
      <ReleasesPage viewer="ada" trains={{ ...trains, lines: [{ ...line, current: null, holdChange }] }} now={now} onSettings={() => {}} onTrains={() => {}} />,
    )
    act(() => host.querySelector<HTMLButtonElement>('.release-card')!.click())
    expect(host.querySelector('.release-card-state')?.textContent).toBe('Lifting hold')
    expect(host.querySelector('.release-hold')?.textContent).toContain('Lifting hold Waiting for GitHub')
    expect(host.querySelector('.release-details button.release-need-action')).toBeNull()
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

const change = (action: 'set' | 'release', late: boolean) => ({ action, at: '2026-12-15T11:58:00Z', late })

const cut = (state: 'cutting' | 'none' | 'failed') => ({ state, at: '2026-12-15T11:58:00Z', url: 'https://github.com/acme/api/actions/runs/555' })

describe('canCut', () => {
  const ready = { number: 14, title: 'Cache the rates', sha: 'd'.repeat(40), author: 'ada' }
  const open: TrainLine = { ...line, hold: null, next: { ready: [ready], staging: [] } }
  const cases: { name: string; line: TrainLine; want: boolean }[] = [
    { name: 'something is ready', line: open, want: true },
    { name: 'the last cut started no train', line: { ...open, cut: cut('none') }, want: true },
    { name: 'the commits could not be listed', line: { ...open, next: null }, want: true },
    { name: 'nothing is ready', line: { ...open, next: { ready: [], staging: [] } }, want: false },
    { name: 'everything is live', line: { ...open, next: null, unshipped: 0 }, want: false },
    { name: 'trains are held', line: { ...open, hold: line.hold }, want: false },
    { name: 'a hold is being set', line: { ...open, holdChange: change('set', false) }, want: false },
    { name: 'a train is being cut', line: { ...open, cut: cut('cutting') }, want: false },
    { name: 'the config names no cut workflow', line: { ...open, cutUrl: null }, want: false },
  ]
  for (const tt of cases) {
    it(`is ${tt.want} when ${tt.name}`, () => {
      expect(canCut(tt.line)).toBe(tt.want)
    })
  }
})

describe('passedBy a cut', () => {
  const open: TrainLine = { ...line, hold: null }
  const cases: { name: string; latest: Partial<TrainLine>; want: string | null }[] = [
    { name: 'nothing changed', latest: {}, want: null },
    { name: 'the waiting train went', latest: { current: null }, want: null },
    { name: 'trains were held', latest: { hold: line.hold }, want: 'api trains are held.' },
    { name: 'someone else is cutting', latest: { cut: cut('cutting') }, want: 'A train for api is already being cut.' },
    { name: 'a train was cut', latest: { current: { ...line.current!, id: 8, tag: 'v1.4.0' } }, want: 'v1.4.0 has just been cut.' },
  ]
  for (const tt of cases) {
    it(`is ${tt.want ?? 'nothing'} when ${tt.name}`, () => {
      expect(passedBy({ kind: 'cut', repo: line.repo }, open, { ...trains, lines: [{ ...open, ...tt.latest }] })).toBe(tt.want)
    })
  }
})

describe('cardState', () => {
  const quiet: TrainLine = { ...line, hold: null, current: null }
  const cases: { name: string; line: TrainLine; want: string; dot: string }[] = [
    { name: 'an error comes first', line: { ...line, error: 'boom' }, want: 'Could not read', dot: 'failed' },
    { name: 'then a hold being set', line: { ...quiet, holdChange: change('set', false) }, want: 'Holding', dot: 'live' },
    { name: 'or lifted', line: { ...line, holdChange: change('release', false) }, want: 'Lifting hold', dot: 'live' },
    { name: 'but not once that is late', line: { ...line, holdChange: change('release', true) }, want: 'Held', dot: 'failed' },
    { name: 'then a hold', line, want: 'Held', dot: 'failed' },
    { name: 'then a train being cut', line: { ...line, hold: null, cut: cut('cutting') }, want: 'Cutting a train', dot: 'live' },
    { name: 'then a train waiting', line: { ...line, hold: null }, want: 'Waiting for approval', dot: 'live' },
    { name: 'then one deploying', line: { ...line, hold: null, current: { ...line.current!, stage: 'deploying' } }, want: 'Deploying', dot: 'live' },
    {
      name: 'which a cut does not hide',
      line: { ...line, hold: null, cut: cut('cutting'), current: { ...line.current!, stage: 'deploying' } },
      want: 'Deploying',
      dot: 'live',
    },
    { name: 'nothing waiting for production, the only green', line: { ...quiet, unshipped: 0 }, want: 'Up to date', dot: 'done' },
    { name: 'commits waiting for a train, hollow', line: quiet, want: 'No train running', dot: '' },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      expect(cardState(tt.line, now)).toMatchObject({ title: tt.want, dot: tt.dot })
    })
  }
})

describe('needsYou', () => {
  it('asks for approval of a train with your work in it, and points at a failed staging job', () => {
    const needs = needsYou(trains, Date.parse('2026-12-15T12:10:00Z'))
    expect(needs.map((need) => [need.text, need.detail, need.href])).toEqual([
      ['v1.3.0 has waited 20m for approval', 'api · #12 is yours', 'https://github.com/acme/api/actions/runs/7'],
      ['test / unit is failing on api', 'Holding back #13', 'https://github.com/acme/api/actions/runs/9/job/1'],
    ])
  })

  it('gives one line to a failing job that holds back several of yours, linking the newest', () => {
    const failed = trains.shipping[1]!
    const older = { ...failed, key: 'acme/api#11', number: 11, mergedAt: '2026-12-15T07:00:00Z', detailUrl: 'https://github.com/acme/api/actions/runs/8/job/1' }
    const needs = needsYou({ ...trains, lines: [{ ...line, hold: null, current: null }], shipping: [older, failed] }, now)
    expect(needs.map((need) => [need.text, need.detail, need.href, need.action])).toEqual([
      ['test / unit is failing on api', 'Holding back 2 of yours: #13, #11', failed.detailUrl, 'Open the latest job'],
    ])
  })

  it('says a hold keeps yours back when one of yours is ready', () => {
    const ready = { ...trains.shipping[0]!, status: 'ready' as const, train: null }
    const needs = needsYou({ ...trains, lines: [{ ...line, current: null }], shipping: [ready] }, now)
    expect(needs.map((need) => need.text)).toEqual(['api trains are held'])
    expect(needs[0]?.detail).toBe('#12 of yours waits · staging is down')
  })

  it('says when a hold asked for has not been set in time, with the workflow to look at', () => {
    const needs = needsYou({ ...trains, lines: [{ ...line, hold: null, current: null, holdChange: change('set', true) }], shipping: [] }, now)
    expect(needs.map((need) => [need.text, need.detail, need.href])).toEqual([
      ['api trains are not held yet', 'Asked 2m ago. The hold workflow may have failed.', line.holdUrl],
    ])
  })

  it.each([
    { state: 'none' as const, want: 'No api train was cut' },
    { state: 'failed' as const, want: 'The api train could not be cut' },
  ])('says "$want", with the run to look at', ({ state, want }) => {
    const needs = needsYou({ ...trains, lines: [{ ...line, hold: null, current: null, cut: cut(state) }], shipping: [] }, now)
    expect(needs.map((need) => [need.text, need.href])).toEqual([[want, cut(state).url]])
  })

  it('offers no rerun when the newest commit has not failed', () => {
    const needs = needsYou({ ...trains, lines: [{ ...line, hold: null, current: null, rerunId: null }], shipping: [trains.shipping[1]!] }, now)
    expect(needs.map((need) => need.ask)).toEqual([null])
  })

  it('has nothing to say when nothing waits on you', () => {
    expect(needsYou({ ...trains, lines: [{ ...line, hold: null, current: null }], shipping: [] }, now)).toEqual([])
  })
})

describe('shipWhen', () => {
  const row = trains.shipping[0]!
  const quiet: TrainLine = { ...line, hold: null, current: null }
  const at = Date.parse('2026-12-15T12:10:00Z')
  const cases: { name: string; row: ShipRow; line: TrainLine | null; want: string }[] = [
    { name: 'waiting in a train, for how long', row, line, want: 'Waiting 20m for approval' },
    {
      name: 'deploying, with its steps',
      row: { ...row, status: 'deploying' },
      line: {
        ...line,
        current: {
          ...line.current!,
          stage: 'deploying',
          steps: [
            { title: 'API', state: 'done', url: null, startedAt: null, finishedAt: null },
            { title: 'Worker', state: 'running', url: null, startedAt: null, finishedAt: null },
          ],
        },
      },
      want: 'Deploying, 1 of 2 steps',
    },
    { name: 'ready, with the next cut', row: { ...row, status: 'ready', train: null }, line: quiet, want: `Ships at ${cutLabel(line.nextCut!, at)}` },
    { name: 'ready behind a hold', row: { ...row, status: 'ready', train: null }, line, want: 'Waits for the hold to lift' },
    { name: 'checking on staging', row: { ...row, status: 'verifying', train: null, since: '2026-12-15T12:04:00Z' }, line: quiet, want: 'Checks running, 6m' },
    { name: 'failed staging, by the last part of the job name', row: trains.shipping[1]!, line: quiet, want: 'unit failed' },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      expect(shipWhen(tt.row, tt.line, at).text).toBe(tt.want)
    })
  }
})

describe('dayStops', () => {
  const at = (time: string) => `2026-12-15T${time}:00Z`
  const day = {
    slots: [at('10:00'), at('12:00'), at('14:00'), at('16:00')],
    runs: [
      { tag: 'r1', stage: 'shipped' as const, at: at('10:05') },
      { tag: 'r2', stage: 'cancelled' as const, at: at('13:05') },
      { tag: 'r3', stage: 'waiting' as const, at: at('14:02') },
    ],
  }
  const stops = dayStops(day, at('16:00'), Date.parse(at('15:00')))

  it('puts a train in the slot it started in, and gives one that ran off schedule its own stop', () => {
    expect(stops.map((stop) => [stop.at.slice(11, 16), stop.tag])).toEqual([
      ['10:00', 'r1'],
      ['12:00', null],
      ['13:05', 'r2'],
      ['14:00', 'r3'],
      ['16:00', null],
    ])
  })

  it('marks which stops have passed and which cut comes next', () => {
    expect(stops.map((stop) => stop.past)).toEqual([true, true, true, true, false])
    expect(stops.map((stop) => stop.next)).toEqual([false, false, false, false, true])
  })

  it('marks no stop next while trains are held', () => {
    expect(dayStops(day, null, Date.parse(at('15:00'))).some((stop) => stop.next)).toBe(false)
  })
})

describe('passedBy', () => {
  const hold = { kind: 'hold' as const, repo: line.repo }
  const approve = { kind: 'approve' as const, repo: line.repo }
  const lift = { kind: 'lift' as const, repo: line.repo }
  const cases: { name: string; ask: Parameters<typeof passedBy>[0]; latest: TrainLine[]; want: string | null }[] = [
    { name: 'the train still waits', ask: approve, latest: [line], want: null },
    {
      name: 'the train went ahead',
      ask: approve,
      latest: [{ ...line, current: { ...line.current!, stage: 'deploying' } }],
      want: 'v1.3.0 is no longer waiting for approval.',
    },
    { name: 'the train is gone', ask: approve, latest: [{ ...line, current: null }], want: 'v1.3.0 is no longer waiting for approval.' },
    { name: 'the repository could not be read', ask: approve, latest: [{ ...line, current: null, error: 'boom' }], want: null },
    { name: 'someone else held trains first', ask: hold, latest: [line], want: 'api trains are already held.' },
    { name: 'someone else lifted the hold first', ask: lift, latest: [{ ...line, hold: null }], want: 'The hold has already been lifted.' },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      expect(passedBy(tt.ask, line, { ...trains, lines: tt.latest })).toBe(tt.want)
    })
  }
})

describe('readEvery', () => {
  const quiet: TrainLine = { ...line, current: null }
  const cases: { name: string; line: TrainLine; shown: boolean; want: number }[] = [
    { name: 'a hold is changing', line: { ...quiet, holdChange: change('set', false) }, shown: true, want: 3_000 },
    { name: 'a hold is late', line: { ...quiet, holdChange: change('set', true) }, shown: true, want: 30_000 },
    { name: 'a train is being cut', line: { ...quiet, cut: cut('cutting') }, shown: true, want: 3_000 },
    { name: 'a cut started no train', line: { ...quiet, cut: cut('none') }, shown: true, want: 30_000 },
    { name: 'a train deploys', line: { ...line, current: { ...line.current!, stage: 'deploying' } }, shown: false, want: 10_000 },
    { name: 'the page is open', line: quiet, shown: true, want: 30_000 },
    { name: 'the page is closed', line: quiet, shown: false, want: 120_000 },
  ]
  for (const tt of cases) {
    it(`is ${tt.want / 1000}s when ${tt.name}`, () => {
      expect(readEvery({ ...trains, lines: [tt.line] }, tt.shown)).toBe(tt.want)
    })
  }
})

describe('wentLive', () => {
  const at = (status: ShipRow['status']): TrainsSnapshot => ({ ...trains, shipping: [{ ...trains.shipping[0]!, status }] })

  it('names a pull request that was on its way and is now live', () => {
    expect(wentLive(at('deploying'), at('live')).map((row) => row.number)).toEqual([12])
  })

  it('says nothing on the first read, for one already live, or for one whose place was not known', () => {
    expect(wentLive(null, at('live'))).toEqual([])
    expect(wentLive(at('live'), at('live'))).toEqual([])
    expect(wentLive(at('unknown'), at('live'))).toEqual([])
  })
})
