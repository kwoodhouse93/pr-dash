import { FLEET_DAYS, fleetReport } from '../server/routes/fleet.ts'
import { daysFrom } from '../server/routes/usage.ts'
import type { FleetReport } from '../shared/fleet.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import type { Job } from '../shared/machines.ts'
import { chance } from './history.ts'

// Invented builds and tests for the demo's machines. Each has the time it needs, and takes longer the more are going.

const HOUR = 60 * 60_000
const MINUTE = 60_000

const WORK: { kind: string; project: string; seconds: number }[] = [
  { kind: 'Go build', project: 'api', seconds: 46 },
  { kind: 'Go tests', project: 'api', seconds: 74 },
  { kind: 'Go lint', project: 'api', seconds: 58 },
  { kind: 'JS tests', project: 'web', seconds: 31 },
  { kind: 'Typecheck', project: 'web', seconds: 22 },
  { kind: 'Go tests', project: 'ledger', seconds: 39 },
]

type Asked = Omit<Job, 'ms'> & { own: number }

function askedOn(machine: string, sessions: number, midnight: number): Asked[] {
  const weekend = [0, 6].includes(new Date(midnight).getDay())
  const seed = `${machine} ${midnight}`
  // Some days everything is wanted at once.
  const rush = chance(`${seed} rush`) > 0.75 ? 2.4 : 0.6 + chance(`${seed} pace`) * 0.6
  const count = weekend ? 0 : Math.round(sessions * rush)
  return Array.from({ length: count }, (_, session) => {
    const project = chance(`${seed} ${session}`) > 0.45 ? 'api' : chance(`${seed} ${session} other`) > 0.4 ? 'web' : 'ledger'
    const works = WORK.filter((work) => work.project === project)
    const begins = midnight + (9 + chance(`${seed} ${session} at`) * 6) * HOUR
    return Array.from({ length: 16 }, (_, index) => {
      const at = `${seed} ${session} ${index}`
      const { kind, seconds } = works[Math.floor(chance(`${at} kind`) * works.length)]!
      return {
        at: begins + (index + chance(`${at} when`)) * 7 * MINUTE,
        own: seconds * (0.7 + chance(at) * 0.6) * 1000,
        kind,
        project,
        session: `${seed} ${session}`,
      }
    })
  })
    .flat()
    .sort((left, right) => left.at - right.at)
}

/** The jobs as they ran, all going at a speed that falls as more are. */
function ran(asked: Asked[], now: number): Job[] {
  const over: Job[] = []
  let going: (Asked & { left: number })[] = []
  const waiting = [...asked]
  let at = 0
  while (waiting.length + going.length > 0) {
    const speed = 1 / (1 + 0.7 * Math.max(0, going.length - 1))
    const then = Math.min(waiting[0]?.at ?? Infinity, ...going.map((job) => at + job.left / speed))
    going = going.map((job) => ({ ...job, left: job.left - (then - at) * speed }))
    at = then
    for (const { own: _own, left, ...job } of going) if (left <= 0.01 && at < now) over.push({ ...job, ms: Math.round(at - job.at) })
    going = going.filter((job) => job.left > 0.01)
    while (waiting[0] && waiting[0].at <= at) {
      const next = waiting.shift()!
      going.push({ ...next, left: next.own })
    }
  }
  return over
}

export function demoFleet(machines: MachineListing[], now: number): FleetReport {
  const jobs = [
    { machine: 'devbox-ada', sessions: 7 },
    { machine: 'devbox-milton', sessions: 2 },
  ].flatMap(({ machine, sessions }) =>
    Array.from({ length: FLEET_DAYS }, (_, index) => ran(askedOn(machine, sessions, daysFrom(FLEET_DAYS - index, now)), now))
      .flat()
      .map((job) => ({ ...job, machine })),
  )
  return fleetReport(
    jobs.sort((left, right) => left.at - right.at),
    machines,
    now,
  )
}
