import type { MachinePowerAction } from '../../shared/machine-list.ts'
import { Refused } from '../errors.ts'
import { createMachineStreams, machineStream } from '../machine-streams.ts'
import { createMachines } from '../machines.ts'
import { read, type Routes } from './http.ts'

export const machineRoutes: Routes = (app, db, options) => {
  const machines = options.machines ?? createMachines(db)

  app.get('/api/machines', (c) => c.json({ machines: machines.list() }))

  // Without one handed in, as in tests, nothing is followed and the stream sends what little is known.
  app.get('/api/machines/stream', machineStream(options.machineStreams ?? createMachineStreams(() => machines.list())))

  app.get('/api/machines/suggestions', async (c) => c.json({ suggestions: await machines.suggestions() }))

  app.post('/api/machines', async (c) => {
    const { name, stationUrl } = await read<{ name: unknown; stationUrl: unknown }>(c)
    return c.json({ machine: await machines.add({ name, stationUrl }), machines: machines.list() })
  })

  app.delete('/api/machines/:id', (c) => {
    machines.remove(c.req.param('id'))
    return c.json({ machines: machines.list() })
  })

  app.patch('/api/machines/:id', async (c) => {
    const { shown, alert } = await read<{ shown: unknown; alert: unknown }>(c)
    const flag = (value: unknown) => value === undefined || typeof value === 'boolean'
    if (!flag(shown) || !flag(alert) || (shown === undefined && alert === undefined)) throw new Refused('Say whether to show the machine, or to alert on it.')
    machines.setSwitches(c.req.param('id'), { shown: shown as boolean | undefined, alert: alert as boolean | undefined })
    return c.json({ machines: machines.list() })
  })

  app.post('/api/machines/:id/manifest', async (c) => {
    await machines.readAgain(c.req.param('id'))
    return c.json({ machines: machines.list() })
  })

  app.post('/api/machines/:id/power', async (c) => {
    const { action, confirm } = await read<{ action: unknown; confirm: unknown }>(c)
    if (action !== 'start' && action !== 'stop') throw new Refused('Say whether to start or stop the machine.')
    await machines.power(c.req.param('id'), action satisfies MachinePowerAction, confirm === true)
    return c.json({ machines: machines.list() })
  })
}
