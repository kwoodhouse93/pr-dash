import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MINUTE_MS } from '../src/server/history.ts'
import { startUsagePoll } from '../src/server/usage-poll.ts'
import type { MachineListing } from '../src/shared/machine-list.ts'
import type { MachineUsage } from '../src/shared/machines.ts'

const HOUR = 60 * MINUTE_MS
const NOTHING: MachineUsage = { rows: [], limits: [] }
const machine = (id: string, over: Partial<MachineListing> = {}) =>
  ({ id, name: id, host: false, shown: true, stationUrl: `https://${id}`, power: null, ...over }) as MachineListing

let stop = () => {}
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function start(machines: MachineListing[], fetcher: (url: string) => Promise<Response>, usedUntil: number | null = null) {
  const use = vi.fn()
  const local = { read: vi.fn(async () => NOTHING) }
  stop = startUsagePoll({ use, usedUntil: () => usedUntil }, () => machines, { local, fetcher: ((url: string) => fetcher(url)) as typeof fetch })
  return { use, local }
}

it('asks each machine that is up from shortly before the last hour it told of', async () => {
  const urls: string[] = []
  const machines = [
    machine('local', { host: true, stationUrl: null }),
    machine('box'),
    machine('off', { power: 'stopped' }),
    machine('hidden', { shown: false }),
  ]
  const answer = async (url: string) => {
    urls.push(url)
    return Response.json(NOTHING)
  }
  const { use, local } = start(machines, answer, 10 * HOUR)
  await vi.advanceTimersByTimeAsync(1)
  expect(urls).toEqual([`https://box/usage?since=${8 * HOUR}`])
  expect(local.read).toHaveBeenCalledWith(8 * HOUR)
  expect(use.mock.calls.map(([id]) => id).sort()).toEqual(['box', 'local'])
})

it('does not ask again while a machine is still answering', async () => {
  const fetcher = vi.fn(() => new Promise<Response>(() => {}))
  start([machine('box')], fetcher)
  await vi.advanceTimersByTimeAsync(3 * MINUTE_MS)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('passes over an older station, and says once that a machine cannot be read', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { use } = start([machine('old'), machine('broken')], async (url) => new Response(null, { status: url.includes('old') ? 404 : 500 }))
  await vi.advanceTimersByTimeAsync(3 * MINUTE_MS)
  expect(use).not.toHaveBeenCalled()
  expect(errors).toHaveBeenCalledTimes(1)
})
