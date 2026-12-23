import { busiest, type FleetMachine, type FleetReport, fixesFor, weigh } from '../../shared/fleet.ts'
import type { MachineListing } from '../../shared/machine-list.ts'
import type { Job } from '../../shared/machines.ts'
import { dayOf } from '../history.ts'
import { createMachines } from '../machines.ts'
import { kept } from './history.ts'
import type { Routes } from './http.ts'
import { daysFrom } from './usage.ts'

export const FLEET_DAYS = 30

/** How each machine coped. `jobs` are those begun in the last `FLEET_DAYS` days, in the order they began. */
export function fleetReport(jobs: (Job & { machine: string })[], machines: Pick<MachineListing, 'id' | 'name' | 'manifest'>[], now: number): FleetReport {
  const byMachine = new Map<string, Job[]>()
  for (const { machine, ...job } of jobs) byMachine.set(machine, [...(byMachine.get(machine) ?? []), job])
  const reports = [...byMachine].map(([id, own]): FleetMachine => {
    const listed = machines.find((machine) => machine.id === id)
    const { slowed, curve, weighed } = weigh(own)
    const days = Array.from({ length: FLEET_DAYS }, (_, index) => {
      const from = daysFrom(FLEET_DAYS - index, now)
      const to = index === FLEET_DAYS - 1 ? daysFrom(0, now) : daysFrom(FLEET_DAYS - index - 1, now)
      const begun = weighed.filter(({ job }) => job.at >= from && job.at < to)
      const spent = begun.reduce((sum, { job }) => sum + job.ms, 0)
      return { day: dayOf(from), from, spent, lost: spent - begun.reduce((sum, item) => sum + item.own, 0), busy: busiest(own, from, to) }
    })
    const lost = days.reduce((sum, day) => sum + day.lost, 0)
    const cost = listed?.manifest?.cost
    return {
      id,
      name: listed?.name ?? id,
      days,
      slowed,
      fixes: fixesFor(weighed, curve, lost, dayOf),
      price: cost ? { perHour: cost.perHour, currency: cost.currency } : null,
    }
  })
  const lostOn = (machine: FleetMachine) => machine.days.reduce((sum, day) => sum + day.lost, 0)
  return { machines: reports.sort((left, right) => lostOn(right) - lostOn(left)) }
}

export const fleetRoutes: Routes = (app, db, options) => {
  const machines = options.machines ?? createMachines(db)
  app.get('/api/fleet', (c) => {
    const now = Date.now()
    const from = daysFrom(FLEET_DAYS, now)
    const jobs = kept(options.history).jobs(from)
    return c.json(
      fleetReport(
        jobs.filter((job) => job.at >= from),
        machines.list(),
        now,
      ),
    )
  })
}
