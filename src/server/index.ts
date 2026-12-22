import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { startAgentWatch } from './agent-watch.ts'
import { agentProviders } from './agents.ts'
import { startChangeProbes } from './change-probes.ts'
import { createApp } from './app.ts'
import { loadEnv } from './env.ts'
import { openDatabase } from './db.ts'
import { createSessionPlacer } from './machine-sessions.ts'
import { createCloudSessions } from './cloud-sessions.ts'
import { createMachineStreams } from './machine-streams.ts'
import { orcaEnvironments } from './orca.ts'
import { t3Origins } from './t3-remotes.ts'
import { createMachines } from './machines.ts'
import { startMergeWorker } from './merge-worker.ts'
import { isLoopback } from './origin.ts'
import { createT3Threads } from './t3-threads.ts'
import { startBackgroundSync, startChangeTracker } from './sync.ts'

loadEnv()

const db = openDatabase()

const port = Number(process.env.PORT ?? 4317)
const hostname = process.env.HOST ?? '127.0.0.1'
const machines = createMachines(db)
// One reader for the Machines popover and the Agents page, so each environment is asked once for both.
const t3Threads = createT3Threads()
const machineStreams = createMachineStreams(() => machines.list(), {
  sessions: createSessionPlacer({
    writes: () => db.writes(),
    pulls: () => {
      const snap = db.snapshot()
      return [...snap.pullRequests, ...snap.reviewPullRequests]
    },
    t3Origins,
    orcaNames: async () => Object.fromEntries((await orcaEnvironments()).map((environment) => [environment.id, environment.name])),
    t3Threads: t3Threads.going,
  }),
})
const app = createApp(db, {
  loopbackOnly: isLoopback(hostname),
  address: `http://${hostname}:${port}`,
  machines,
  machineStreams,
  t3Threads,
  cloudSessions: createCloudSessions(),
})

const webRoot = path.resolve('dist/web')
if (existsSync(path.join(webRoot, 'index.html'))) {
  app.use('/assets/*', serveStatic({ root: webRoot }))
  app.get('*', (c) => c.html(readFileSync(path.join(webRoot, 'index.html'), 'utf8')))
}

startMergeWorker(db)
const tracker = startChangeTracker(db)
const probes = startChangeProbes(db, tracker.note)
startBackgroundSync(db, probes.live)
startAgentWatch(db, agentProviders)
machines.startWatch()
machineStreams.start()

serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`pr-dash API on http://${hostname}:${port}`)
})
