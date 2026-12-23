import { expect, it } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { openHistory } from '../src/server/history.ts'
import { FLEET_DAYS } from '../src/server/routes/fleet.ts'
import { BUSY_STEP_MS, busiest, company, type Curve, type FleetReport, fixesFor, halved, replay, timesAt, weigh, type Weighed } from '../src/shared/fleet.ts'
import type { Job } from '../src/shared/machines.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const job = (at: number, ms: number, session = `${at}`): Job => ({ at: at * MINUTE, ms: ms * MINUTE, kind: 'Go tests', project: 'api', session })
const own = (item: Job, minutes: number): Weighed => ({ job: item, own: minutes * MINUTE })
/** Two at once take twice as long, and so on, as when a machine shares itself out evenly. */
const EVEN: Curve = [
  { others: 0, times: 1 },
  { others: 9, times: 10 },
]
const lost = (jobs: Weighed[], curve: Curve, over = {}) => Math.round(replay(jobs, curve, over) / MINUTE)

/** Twelve jobs of a minute alone, then eight rounds of three together that each take three. */
const crowded = () => [
  ...Array.from({ length: 12 }, (_, index) => job(index * 10, 1)),
  ...Array.from({ length: 24 }, (_, index) => job(200 + Math.floor(index / 3) * 10, 3, `s${index}`)),
]

it('counts the others going during each job over its time', () => {
  expect(company([job(0, 10), job(5, 5), job(20, 5)])).toEqual([0.5, 1, 0])
})

it('tells what a job would have taken alone from how others of its kind did', () => {
  const { slowed, curve, weighed } = weigh(crowded())
  expect(curve).toEqual([
    { others: 0, times: 1 },
    { others: 2, times: 3 },
  ])
  expect(slowed).toEqual([
    { kind: 'Go tests', project: 'api', alone: { jobs: 12, ms: MINUTE }, one: null, more: { jobs: 24, ms: 3 * MINUTE }, lost: expect.closeTo(48 * MINUTE) },
  ])
  expect(weighed.at(-1)!.own).toBeCloseTo(MINUTE)
})

it('says nothing was lost where too few ran alone to compare with', () => {
  const { slowed, weighed } = weigh(crowded().slice(5))
  expect(slowed).toEqual([])
  expect(weighed.every((item) => item.own === item.job.ms)).toBe(true)
})

it('takes a job on a machine that seized up to be no longer than its kind', () => {
  const { weighed } = weigh([...crowded(), job(1000, 60), job(1000, 60, 'b'), job(1000, 60, 'c')])
  expect(weighed.at(-1)!.own).toBe(MINUTE)
})

it('reads between the points of a curve, and stays level past the last', () => {
  expect([0, 4.5, 20].map((others) => timesAt(EVEN, others))).toEqual([1, 5.5, 10])
})

it('loses the same time replayed as it did, and less on a bigger machine', () => {
  const { weighed, curve } = weigh(crowded())
  expect(lost(weighed, curve)).toBe(48)
  expect(lost(weighed, curve, { size: 2 })).toBe(24)
})

it('has the rest wait when only so many go at once', () => {
  const three = [own(job(0, 3, 'a'), 1), own(job(0, 3, 'b'), 1), own(job(0, 3, 'c'), 1)]
  expect(lost(three, EVEN)).toBe(6)
  // One waits a minute and one waits two.
  expect(lost(three, EVEN, { atOnce: 1 })).toBe(3)
})

it('has an agent that was held up ask for its next job later, unless it came back to it much later', () => {
  const soon = [own(job(0, 2, 'a'), 2), own(job(0, 4, 'b'), 2), own(job(4, 2, 'a'), 2)]
  // Together the first two take four minutes. The third is asked for two after that, by when it is alone.
  expect(lost(soon, EVEN)).toBe(4)
  const later = [own(job(0, 2, 'a'), 2), own(job(60, 2, 'a'), 2), own(job(60, 2, 'b'), 2)]
  expect(lost(later, EVEN)).toBe(4)
})

it('keeps a session on one machine for the day when there are two', () => {
  const jobs = [own(job(0, 1, 'a'), 5), own(job(1, 1, 'b'), 1), own(job(2, 1, 'a'), 1), own(job(3, 1, 'c'), 1)]
  expect(halved(jobs, () => 'day').map((half) => half.map((item) => item.job.session))).toEqual([
    ['a', 'a'],
    ['b', 'c'],
  ])
})

it('offers no fix for a machine that loses little', () => {
  const { weighed, curve } = weigh(crowded())
  expect(fixesFor(weighed, curve, 48 * MINUTE, () => 'day')).toEqual([])
  const fixes = fixesFor(weighed, curve, 2 * HOUR, () => 'day')
  expect(fixes.map((fix) => fix.id).sort()).toEqual(['double', 'second', 'turns'])
  expect(fixes.find((fix) => fix.id === 'double')!.saved).toBeCloseTo(HOUR, -2)
})

it('gives the most going at once in each step', () => {
  expect(busiest([job(1, 2), job(2, 5), job(12, 1)], 0, 4 * BUSY_STEP_MS)).toEqual([2, 1, 1, 0])
})

it('answers with each machine by its name, the most lost first, and today last', async () => {
  const history = openHistory(':memory:')
  const start = new Date().setHours(0, 0, 0, 0) - 24 * HOUR
  const jobs = crowded().map((item) => ({ ...item, at: item.at + start }))
  history.use('box', { rows: [], limits: [], jobs })
  history.use('local', { rows: [], limits: [], jobs: [jobs[0]!, { ...jobs[0]!, session: 'old', at: start - 40 * 24 * HOUR }] })
  const app = createApp(openDatabase(':memory:'), { loopbackOnly: true, address: 'http://127.0.0.1:4317', history })
  const { machines } = (await (await app.request('/api/fleet', { headers: { host: '127.0.0.1:4317' } })).json()) as FleetReport
  expect(machines.map((machine) => machine.id)).toEqual(['box', 'local'])
  expect(machines[1]!.name).not.toBe('local')
  const { days } = machines[0]!
  expect(days).toHaveLength(FLEET_DAYS)
  expect(days.at(-2)).toMatchObject({ from: start, spent: 84 * MINUTE, lost: expect.closeTo(48 * MINUTE) })
  expect(days.at(-1)).toMatchObject({ spent: 0, lost: 0 })
  history.close()
})
