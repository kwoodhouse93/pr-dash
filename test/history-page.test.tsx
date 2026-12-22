// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DayRecord } from '../src/server/history.ts'
import { historyDay } from '../src/server/routes/history.ts'
import type { HistoryDays, HistorySession } from '../src/shared/history.ts'
import type { MachineListing } from '../src/shared/machine-list.ts'
import { api } from '../src/web/api.ts'
import { daySummary, HistoryPage, hourLines, usagePath } from '../src/web/history.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const HOUR = 60 * 60_000
const FROM = new Date(2026, 10, 30).getTime()
const machines = [
  { id: 'local', name: 'This Mac' },
  { id: 'devbox', name: 'devbox' },
] as MachineListing[]

type Placed = HistorySession & { machine: string | null }
const session = (over: Partial<Placed> = {}): Placed => ({
  key: 'a',
  source: 't3',
  title: 'Tidy the ledger',
  machine: 'devbox',
  repo: 'acme/app',
  number: 7,
  working: 60,
  waiting: 30,
  spans: [
    { from: FROM + 9 * HOUR, to: FROM + 10 * HOUR, doing: 'working' },
    { from: FROM + 10 * HOUR, to: FROM + 10.5 * HOUR, doing: 'waiting' },
  ],
  startedAt: FROM + 9 * HOUR,
  reportedCostUsd: null,
  tokens: null,
  ...over,
})
const idle = session({ key: 'idle', working: 0, waiting: 0, spans: [{ from: FROM, to: FROM + HOUR, doing: 'idle' }] })
const cloud = session({ key: 'cloud', source: 'inspect', title: 'Look for the flake', machine: null, waiting: 0, spans: [], working: 0, reportedCostUsd: 1.36 })
const record = (sessions: Placed[]): DayRecord => ({
  from: FROM,
  to: FROM + 24 * HOUR,
  usage: new Map([['local', [{ at: FROM + 9 * HOUR, cpu: 0.5, memory: 0.25 }]]]),
  sessions,
})

describe('a day by place', () => {
  it('puts each session under its machine, then the cloud and what is not known, and only counts the idle', () => {
    const day = historyDay(
      '2026-11-30',
      record([cloud, session(), idle, session({ key: 'gone', machine: 'old-box' }), session({ key: 'lost', machine: null })]),
      machines,
    )
    expect(day.places.map((place) => [place.name, place.sessions.map((item) => item.key)])).toEqual([
      ['This Mac', []],
      ['devbox', ['a']],
      ['old-box', ['gone']],
      ['Cloud', ['cloud']],
      ['Machine not known', ['lost']],
    ])
    expect(day.idle).toBe(1)
  })
})

describe('the history page', () => {
  let root: Root
  const host = document.createElement('div')
  afterEach(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
  })
  async function show(days: HistoryDays) {
    vi.spyOn(api, 'history').mockResolvedValue(days)
    const read = vi.spyOn(api, 'historyDay').mockImplementation(async (day) => historyDay(day, record([session(), cloud, idle]), machines))
    root = createRoot(host)
    await act(async () => root.render(<HistoryPage />))
    return read
  }
  const days: HistoryDays = {
    since: '2026-11-29',
    days: [
      { day: '2026-11-29', sessions: 1, working: 30, waiting: 0 },
      { day: '2026-11-30', sessions: 1, working: 60, waiting: 30 },
    ],
  }

  it('opens at the last day and goes to one that is picked', async () => {
    const read = await show(days)
    expect(read).toHaveBeenLastCalledWith('2026-11-30')
    expect(host.textContent).toContain('Today, Monday')
    expect(host.textContent).toContain('1 more was open without working.')
    expect(host.textContent).toContain('$1.36')
    expect(host.querySelector('.history-session [role="img"]')?.getAttribute('aria-label')).toBe('09:00 to 10:30: worked for 1h 0m, waited for you for 30m')
    await act(async () => host.querySelector<HTMLButtonElement>('button.act-col')!.click())
    expect(read).toHaveBeenLastCalledWith('2026-11-29')
    expect(host.querySelector('button.act-col')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('says so when nothing is on record, and asks for no day', async () => {
    const read = await show({ ...days, since: null })
    expect(host.textContent).toContain('Nothing on record yet')
    expect(read).not.toHaveBeenCalled()
  })
})

describe('drawing it', () => {
  it('keeps the hours axis whole and short', () => {
    expect(hourLines(0)).toEqual([0, 60])
    expect(hourLines(150)).toEqual([0, 60, 120, 180])
    expect(hourLines(14 * 60)).toEqual([0, 240, 480, 720, 960])
  })

  it('breaks a machine’s line where it was not heard from', () => {
    const at = (minutes: number) => ({ at: minutes * 60_000, cpu: 0.5, memory: 0 })
    expect(usagePath([at(0), at(5), at(60)], (point) => point.cpu, 0, 24 * HOUR).match(/M/g)).toHaveLength(2)
  })

  it('sums the day up', () => {
    expect(daySummary(historyDay('2026-11-30', record([session(), session({ key: 'b' })]), machines))).toBe(
      '2 sessions worked for 2h 0m between them and waited for you for 1h 0m.',
    )
    expect(daySummary(historyDay('2026-11-30', record([]), machines))).toBe('No agents worked.')
  })
})
