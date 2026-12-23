import { inTerminal } from '../../shared/agent-threads.ts'
import { isCloudProvider } from '../../shared/agents.ts'
import type { HistoryDay, HistoryPlace, HistorySession } from '../../shared/history.ts'
import type { MachineListing } from '../../shared/machine-list.ts'
import { Refused } from '../errors.ts'
import type { DayRecord, History } from '../history.ts'
import { createMachines } from '../machines.ts'
import type { Routes } from './http.ts'

const CLOUD = ' cloud'
const UNKNOWN = ' unknown'

/** A day by where things ran: the machines as Settings lists them, then any since removed, the cloud, and what is not known. */
export function historyDay(day: string, record: DayRecord, machines: MachineListing[]): HistoryDay {
  const names = new Map(machines.map((machine) => [machine.id, machine.name]))
  const known = (id: string): HistoryPlace => ({ id, name: names.get(id) ?? id, usage: record.usage.get(id) ?? [], sessions: [] })
  const places = new Map([...names.keys(), ...record.usage.keys()].map((id) => [id, known(id)]))
  const last = new Map<string, HistoryPlace>([
    [CLOUD, { id: 'cloud', name: 'Cloud', usage: [], sessions: [] }],
    [UNKNOWN, { id: 'unknown', name: 'Machine not known', usage: [], sessions: [] }],
  ])
  let idle = 0
  for (const { machine, ...session } of record.sessions) {
    if (onlyIdle(session)) {
      idle += 1
      continue
    }
    const cloud = !inTerminal(session.source) && isCloudProvider(session.source)
    const id = machine ?? (cloud ? CLOUD : UNKNOWN)
    if (!last.has(id) && !places.has(id)) places.set(id, known(id))
    ;(last.get(id) ?? places.get(id)!).sessions.push(session)
  }
  return {
    day,
    from: record.from,
    to: record.to,
    places: [...places.values(), ...last.values()].filter((place) => place.usage.length > 0 || place.sessions.length > 0),
    idle,
  }
}

const onlyIdle = (session: HistorySession) => session.working + session.waiting === 0 && session.spans.some((span) => span.doing === 'idle')

/** The history, or why there is none. */
export function kept(history: History | undefined): History {
  if (!history) throw new Refused('The history file could not be opened. The log PR Dash writes as it starts says why.', 503)
  return history
}

export const historyRoutes: Routes = (app, db, options) => {
  const machines = options.machines ?? createMachines(db)
  app.get('/api/history', (c) => c.json(kept(options.history).days(Date.now())))
  app.get('/api/history/:day', (c) => {
    const day = c.req.param('day')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new Refused('Give the day as 2026-11-30.')
    return c.json(historyDay(day, kept(options.history).day(day), machines.list()))
  })
}
