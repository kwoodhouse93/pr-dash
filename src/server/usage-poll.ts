import type { MachineListing } from '../shared/machine-list.ts'
import type { MachineUsage, SessionCache } from '../shared/machines.ts'
import { createUsageReader, type UsageReader } from '../station/index.ts'
import { type History, MINUTE_MS } from './history.ts'

/** How long a station has to answer. Its first read goes through every transcript it has, at half a core. */
const ANSWER_MS = 2 * MINUTE_MS
/** Asked for again each time, since a reply begun in one hour may be written down in the next. */
const AGAIN_MS = 2 * 60 * MINUTE_MS

/**
 * Asks each machine once a minute what was used there, and writes it down. A machine is asked from the last hour it
 * told of, so one that was away catches up. A station from before this existed answers 404, and is asked again later.
 * `caches` is what each said last of the conversations Claude still has ready there.
 */
export function startUsagePoll(
  history: Pick<History, 'use' | 'usedUntil'>,
  machines: () => MachineListing[],
  { local = createUsageReader(), fetcher = (...args) => fetch(...args) }: { local?: UsageReader; fetcher?: typeof fetch } = {},
): { caches(): Map<string, SessionCache[]>; stop(): void } {
  const caches = new Map<string, SessionCache[]>()
  // A machine that starts to tell of jobs has older ones to tell of too, so it is asked once for everything.
  const jobs = new Map<string, 'behind' | 'whole'>()
  const asking = new Set<string>()
  const failing = new Set<string>()

  async function ask(machine: MachineListing, since: number): Promise<MachineUsage | null> {
    if (machine.host) return local.read(since)
    const response = await fetcher(`${machine.stationUrl}/usage?since=${since}`, { signal: AbortSignal.timeout(ANSWER_MS) })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`the station answered ${response.status}`)
    return (await response.json()) as MachineUsage
  }

  async function poll(machine: MachineListing) {
    if (asking.has(machine.id)) return
    asking.add(machine.id)
    try {
      const until = history.usedUntil(machine.id)
      const since = until === null || jobs.get(machine.id) === 'behind' ? 0 : until - AGAIN_MS
      const usage = await ask(machine, since)
      if (usage) {
        if (usage.jobs && jobs.get(machine.id) !== 'whole') jobs.set(machine.id, since === 0 ? 'whole' : 'behind')
        caches.set(machine.id, usage.caches ?? [])
        history.use(machine.id, usage)
      }
      failing.delete(machine.id)
    } catch (error) {
      // A machine can be away for days, so it is said once.
      if (!failing.has(machine.id)) console.error(`usage: ${machine.name} could not be read`, error)
      failing.add(machine.id)
    } finally {
      asking.delete(machine.id)
    }
  }

  const beat = () => {
    for (const machine of machines()) if (machine.host || (machine.shown && machine.stationUrl && machine.power !== 'stopped')) void poll(machine)
  }
  beat()
  const timer = setInterval(beat, MINUTE_MS)
  timer.unref?.()
  return { caches: () => caches, stop: () => clearInterval(timer) }
}
