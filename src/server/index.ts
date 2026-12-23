import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { startAgentWatch } from './agent-watch.ts'
import { agentProviders } from './agents.ts'
import { startChangeProbes } from './change-probes.ts'
import { createApp } from './app.ts'
import { loadEnv } from './env.ts'
import { databasePath, openDatabase } from './db.ts'
import { agentThreads } from './agent-threads.ts'
import { keepSpending } from './github-spend.ts'
import { type History, openHistory } from './history.ts'
import { startHistory } from './history-recorder.ts'
import { createSessionPlacer } from './machine-sessions.ts'
import { createSessionTokens } from './session-tokens.ts'
import { createCloudSessions } from './cloud-sessions.ts'
import { createMachineStreams } from './machine-streams.ts'
import { orcaEnvironments } from './orca.ts'
import { t3Origins } from './t3-remotes.ts'
import { createMachines } from './machines.ts'
import { startMergeWorker } from './merge-worker.ts'
import { isLoopback } from './origin.ts'
import { createT3Threads } from './t3-threads.ts'
import type { PullRequest } from '../shared/types.ts'
import { startBackgroundSync, startChangeTracker } from './sync.ts'
import { startUsagePoll } from './usage-poll.ts'

loadEnv()

const db = openDatabase()

const port = Number(process.env.PORT ?? 4317)
const hostname = process.env.HOST ?? '127.0.0.1'
const machines = createMachines(db)
// One reader for the Machines page and the Agents page, so each environment is asked once for both.
const t3Threads = createT3Threads()
let read = { writes: -1, pulls: [] as PullRequest[] }
/** Every pull request on the lists. Reading them all takes a tenth of a second, so it is done again only after a write. */
function pulls(): PullRequest[] {
  if (db.writes() !== read.writes) {
    const writes = db.writes()
    const snap = db.snapshot()
    read = { writes, pulls: [...snap.pullRequests, ...snap.reviewPullRequests] }
  }
  return read.pulls
}
const machineStreams = createMachineStreams(() => machines.list(), {
  sessions: createSessionPlacer({
    writes: () => db.writes(),
    pulls,
    t3Origins,
    orcaNames: async () => Object.fromEntries((await orcaEnvironments()).map((environment) => [environment.id, environment.name])),
    t3Threads,
  }),
  // What a machine is changes when it is resized or set up again, and both restart its station.
  onConnected: (id) => void machines.refreshManifest(id),
})
const cloudSessions = createCloudSessions()
// One for the page and the recorder, so both know what a thread used before its program closed.
const sessionTokens = createSessionTokens()
let history: History | undefined
try {
  history = openHistory()
} catch (error) {
  // The past is worth less than the dashboard, which runs without it.
  console.error('history: could not be opened, so nothing is kept', error)
}
keepSpending(history ?? null)
const usagePoll = history ? startUsagePoll(history, () => machines.list()) : null
const app = createApp(db, {
  loopbackOnly: isLoopback(hostname),
  address: `http://${hostname}:${port}`,
  machines,
  machineStreams,
  t3Threads,
  cloudSessions,
  history,
  sessionTokens,
  caches: usagePoll?.caches,
  trainsFile: path.join(path.dirname(databasePath()), 'trains.json'),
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
if (history) {
  startHistory(history, ({ cloud }) => {
    const listed = machines.list()
    return {
      machines: listed,
      ticks: machineStreams.ticks(),
      readings: machineStreams.history(),
      threads: agentThreads(
        { t3: t3Threads, cloud: cloud ? cloudSessions : undefined, open: machineStreams.open(), pulls: pulls(), tokens: sessionTokens },
        t3Origins(),
        listed,
        db.agentRouting(),
      ),
      pulls: pulls(),
    }
  })
}

serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`pr-dash API on http://${hostname}:${port}`)
})
