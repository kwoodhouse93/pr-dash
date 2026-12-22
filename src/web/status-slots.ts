import type { ShownStatus } from '../shared/agent-threads.ts'
import { agentsSummary } from '../shared/agents.ts'
import type { MachineState } from '../shared/machines.ts'
import { worstState } from '../shared/machines.ts'
import { queueSummary, type MergeEntry } from '../shared/queue.ts'
import type { TrainsSnapshot } from '../shared/trains.ts'
import { stateWord } from './machines.tsx'
import { needsYou } from './trains.tsx'

/** `waiting` is waiting on you, and `bad` has failed. `quiet` and `busy` want nothing from you. */
export type SlotTone = 'quiet' | 'busy' | 'waiting' | 'bad'

/** What one slot of the status bar says: in words, and as a number or a mark for a narrow window. */
export type SlotStatus = { words: string; short: string; tone: SlotTone }

/** A train that stopped is news for this long, unless another has started since. */
const STOPPED_MS = 24 * 60 * 60_000

export function agentsStatus(statuses: ShownStatus[]): SlotStatus {
  const { running, waiting } = agentsSummary(statuses)
  if (running + waiting === 0) return { words: 'No agents running', short: '0', tone: 'quiet' }
  const words = [running > 0 ? `${running} running` : null, waiting > 0 ? `${waiting} waiting for you` : null].filter(Boolean).join(', ')
  return { words, short: String(waiting || running), tone: waiting > 0 ? 'waiting' : 'busy' }
}

export function releasesStatus(trains: TrainsSnapshot | null, now: number): SlotStatus {
  const lines = trains?.lines ?? []
  const stopped = lines.filter((line) => {
    const last = line.recent[0]
    return !line.current && last?.stage === 'stopped' && now - Date.parse(last.updatedAt) < STOPPED_MS
  })
  const needs = trains ? needsYou(trains, now) : []
  const bad = [...stopped.map((line) => `${line.name} train stopped`), ...needs.filter((need) => need.tone === 'bad').map((need) => need.text)]
  if (bad.length > 0) return { words: andMore(bad), short: '!', tone: 'bad' }
  const waiting = needs.map((need) => need.text)
  if (waiting.length > 0) return { words: andMore(waiting), short: String(waiting.length), tone: 'waiting' }
  const deploying = lines.filter((line) => line.current?.stage === 'deploying').map((line) => line.name)
  if (deploying.length > 0) return { words: `${deploying.join(', ')} deploying`, short: String(deploying.length), tone: 'busy' }
  return { words: 'Nothing deploying', short: '0', tone: 'quiet' }
}

export function queueStatus(entries: Pick<MergeEntry, 'status'>[]): SlotStatus {
  const { count, held, state } = queueSummary(entries)
  if (count === 0) return { words: 'Merge queue empty', short: '0', tone: 'quiet' }
  const going = count - held
  const words = [going > 0 ? `${going} ${state === 'active' ? 'merging' : 'queued'}` : null, held > 0 ? `${held} held` : null].filter(Boolean).join(', ')
  return { words, short: held > 0 ? '!' : String(going), tone: held > 0 ? 'bad' : 'busy' }
}

/** Names the machines in the worst state, so a glance says which to look at. */
export function machinesStatus(machines: { name: string; state: MachineState }[]): SlotStatus {
  const worst = worstState(machines.map((machine) => machine.state))
  if (worst === null) return { words: 'Machines', short: '–', tone: 'quiet' }
  if (worst === 'stopped') return { words: 'Machines stopped', short: '–', tone: 'quiet' }
  if (worst === 'fine') return { words: 'Machines fine', short: '✓', tone: 'quiet' }
  const named = machines.filter((machine) => machine.state === worst).map((machine) => machine.name)
  const bad = worst === 'struggling' || worst === 'unreachable'
  return { words: `${named.join(', ')} ${stateWord(worst)!.toLowerCase()}`, short: bad ? '!' : String(named.length), tone: bad ? 'bad' : 'busy' }
}

function andMore(items: string[]): string {
  return items.length > 1 ? `${items[0]}, and ${items.length - 1} more` : items[0]!
}
