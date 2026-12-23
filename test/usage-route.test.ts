import { expect, it } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { openHistory } from '../src/server/history.ts'
import { daysFrom } from '../src/server/routes/usage.ts'
import type { UsageRow } from '../src/shared/machines.ts'
import type { UsageReport } from '../src/shared/usage.ts'

const HOUR = 60 * 60_000
const ROW: UsageRow = {
  hour: 0,
  session: 's',
  payer: 'claude/login/1a2b3c4d',
  tool: 'claude:t3-code',
  project: 'ledger',
  model: 'claude-opus-5-6',
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWriteLong: 0,
  output: 1e6,
}

it('answers with the days asked for, from local midnight, and the cloud apart', async () => {
  const history = openHistory(':memory:')
  const now = Date.now()
  const row = (at: number): UsageRow => ({ ...ROW, hour: Math.floor(at / HOUR) * HOUR })
  history.use('local', {
    rows: [row(now), row(now - 20 * 24 * HOUR)],
    limits: [{ payer: ROW.payer, plan: null, readAt: now, windows: [], extra: null, credits: null }],
  })
  const cloud = {
    machine: null,
    title: '',
    repo: null,
    number: null,
    doing: null,
    status: 'finished',
    startedAt: now,
    tookMs: 1,
    memoryBytes: null,
    cpu: null,
    tokens: null,
  }
  history.record(
    now,
    [
      { ...cloud, key: 'a', source: 'inspect', reportedCostUsd: 1.5 },
      { ...cloud, key: 'b', source: 'cursor', reportedCostUsd: null },
      { ...cloud, key: 'c', source: 't3', reportedCostUsd: null },
    ],
    [],
  )
  const app = createApp(openDatabase(':memory:'), { loopbackOnly: true, address: 'http://127.0.0.1:4317', history })
  const ask = async (days: string) => app.request(`/api/usage?days=${days}`, { headers: { host: '127.0.0.1:4317' } })
  const week = (await (await ask('7')).json()) as UsageReport
  expect(week.from).toBe(daysFrom(7, now))
  expect(week.rows).toMatchObject([{ output: 1e6, project: 'ledger' }])
  expect(week.plans).toHaveLength(1)
  expect(week.cloud).toEqual([
    { source: 'cursor', sessions: 1, costUsd: null, tokens: null },
    { source: 'inspect', sessions: 1, costUsd: 1.5, tokens: null },
  ])
  expect(((await (await ask('30')).json()) as UsageReport).rows).toMatchObject([{ output: 2e6 }])
  expect((await ask('5')).status).toBe(400)
  history.close()
})
