import { inTerminal } from '../../shared/agent-threads.ts'
import { isCloudProvider } from '../../shared/agents.ts'
import { USAGE_DAYS, type UsageReport } from '../../shared/usage.ts'
import { Refused } from '../errors.ts'
import { createMachines } from '../machines.ts'
import { kept } from './history.ts'
import type { Routes } from './http.ts'

/** The midnight that many days, with today as one of them, began at. */
export function daysFrom(days: number, now: number): number {
  const date = new Date(now)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - (days - 1)).getTime()
}

export const usageRoutes: Routes = (app, db, options) => {
  const machines = options.machines ?? createMachines(db)
  app.get('/api/usage', (c) => {
    const days = Number(c.req.query('days') ?? USAGE_DAYS[0])
    if (!USAGE_DAYS.some((known) => known === days)) throw new Refused(`Give the days as ${USAGE_DAYS.join(' or ')}.`)
    const history = kept(options.history)
    const from = daysFrom(days, Date.now())
    const names = new Map(machines.list().map((machine) => [machine.id, machine.name]))
    const report: UsageReport = {
      from,
      rows: history.used(from).map((row) => ({ ...row, machine: names.get(row.machine) ?? row.machine })),
      plans: history.plans(from),
      cloud: history.reported(from).filter(({ source }) => !inTerminal(source) && isCloudProvider(source)),
    }
    return c.json(report)
  })
}
