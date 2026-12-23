// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { FleetDay, FleetMachine } from '../src/shared/fleet.ts'
import { api } from '../src/web/api.ts'
import { FleetPage, hoursShown, timeSaid, worstDay } from '../src/web/fleet.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const HOUR = 60 * 60_000
const MONDAY = new Date(2026, 10, 30).getTime()
const day = (index: number, spent: number, lost: number): FleetDay => ({
  day: `2026-11-${30 + index}`,
  from: MONDAY + index * 24 * HOUR,
  spent: spent * HOUR,
  lost: lost * HOUR,
  busy: Array.from({ length: 288 }, (_, step) => (step >= 126 && step < 130 ? 3 : 0)),
})
const machine = (over: Partial<FleetMachine> = {}): FleetMachine => ({
  id: 'box',
  name: 'devbox',
  days: [day(0, 20, 12), day(1, 5, 0)],
  slowed: [{ kind: 'Go tests', project: 'api', alone: { jobs: 20, ms: 47_000 }, one: null, more: { jobs: 9, ms: 156_000 }, lost: 12 * HOUR }],
  fixes: [
    { id: 'second', saved: 6.2 * HOUR },
    { id: 'turns', atOnce: 3, saved: 0 },
  ],
  price: { perHour: 0.5, currency: 'USD' },
  ...over,
})

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})
async function show(machines: FleetMachine[]) {
  vi.spyOn(api, 'fleet').mockResolvedValue({ machines })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(<FleetPage />))
  return () => document.body.textContent!
}

it('shows what was lost, on the worst day first, and what would win it back', async () => {
  const text = await show([machine()])
  for (const words of ['12h lost of 25h', 'Monday 30 November', '47s → 2m 36s', 'A second machine6h back+$0.50/h', 'Heavy jobs taking turnsNo gainFree'])
    expect(text()).toContain(words)
  await act(async () => document.querySelectorAll<HTMLButtonElement>('button.act-col')[1]!.click())
  expect(text()).toContain('Tuesday 1 December')
})

it('shows one machine at a time, and leaves out what is not known of it', async () => {
  const text = await show([machine(), machine({ id: 'mac', name: 'Mac', slowed: [], fixes: [] })])
  expect(text()).toContain('What slows down')
  await act(async () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Mac')!.click())
  expect(text()).not.toContain('What slows down')
  expect(text()).not.toContain('What would help')
})

it('says so when nothing has run', async () => {
  expect((await show([]))()).toContain('Nothing heavy has run yet')
})

it('opens on the last day with anything on it when none lost time', () => {
  expect(worstDay([day(0, 3, 0), day(1, 2, 0), day(2, 0, 0)]).from).toBe(MONDAY + 24 * HOUR)
})

it('shows the hours something ran in, six at least and never past midnight', () => {
  const busy = (...steps: number[]) => Array.from({ length: 288 }, (_, step) => (steps.includes(step) ? 1 : 0))
  expect(hoursShown(busy(126, 129))).toEqual([120, 192])
  expect(hoursShown(busy(100, 250))).toEqual([96, 252])
  expect(hoursShown(busy(280))).toEqual([216, 288])
  expect(hoursShown(busy())).toEqual([0, 288])
})

it('says a time to the second while that matters', () => {
  expect([47_000, 156_000, 1_500_000].map(timeSaid)).toEqual(['47s', '2m 36s', '25m'])
})
