/**
 * The station as a program of its own, for a machine PR Dash does not run on. docs/machines.md lists the
 * environment it reads. Built into dist/station.mjs by scripts/build-station.mjs.
 */
import { createServer } from 'node:http'
import { STATION_PORT } from '../shared/machines.ts'
import { createAccess } from './access.ts'
import { createSampler } from './sampler.ts'
import { createSessionSampler } from './sessions.ts'
import { createStation } from './server.ts'
import { createUsageReader } from './usage.ts'
import { createWorktreeSampler } from './worktrees.ts'

const port = Number(process.env.PORT) || STATION_PORT
const host = process.env.HOST || '127.0.0.1'
const disks = (process.env.STATION_DISKS || '/')
  .split(',')
  .map((mount) => mount.trim())
  .filter(Boolean)
const agentsCgroup = process.env.STATION_AGENTS_CGROUP ?? 'agents.slice'

const station = createStation({
  access: createAccess({ allow: (process.env.STATION_ALLOW ?? '').split(',') }),
  sampler: createSampler({ disks, agentsCgroup: agentsCgroup || null }),
  manifestPath: process.env.STATION_MANIFEST || null,
  worktrees: createWorktreeSampler(),
  sessions: createSessionSampler(),
  usage: createUsageReader(),
})
const server = createServer(station.handle)

server.listen(port, host, () => {
  station.start()
  console.log(`station listening on http://${host}:${port}, measuring ${disks.join(', ')}`)
})

function shutDown() {
  station.stop()
  // Streams stay open until told otherwise, so they are closed rather than waited for.
  server.closeAllConnections()
  server.close(() => process.exit(0))
}

process.on('SIGTERM', shutDown)
process.on('SIGINT', shutDown)
