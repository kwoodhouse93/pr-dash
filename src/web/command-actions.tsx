import type { ReactNode } from 'react'
import { agentBlocker, type AgentRequest } from '../shared/agents.ts'
import type { MachineListing } from '../shared/machine-list.ts'
import { canMergeSlice, canSquashMerge } from '../shared/merge.ts'
import { type MergeEntry, pullMethodFor, pullMethodLabel, rowMarks, type StackMethod, stackMethodLabel } from '../shared/queue.ts'
import { buildStacks, mergeLine, stackOf } from '../shared/stacks.ts'
import type { TrainLine, TrainsSnapshot } from '../shared/trains.ts'
import type { PullRequest } from '../shared/types.ts'
import type { useAgentLaunch } from './agent-launch.tsx'
import type { CommandItem } from './command-items.ts'
import { useDialogKeys } from './dialog-keys.ts'
import { type MachineFeed, useMachineFeed } from './machine-feed.ts'
import { changePower, machineState, stateWord, stopsWithIt } from './machines.tsx'
import { CloseButton } from './menus.tsx'
import { toastError, toastSuccess } from './toasts.tsx'
import { canCut, TrainDialog } from './trains.tsx'

/** A pull request that can merge now, and those that merge with it. */
export type ReadyMerge = {
  pr: PullRequest
  /** Itself and every one below it, top first. */
  merging: PullRequest[]
  /** One above it can merge too, and would take it along. */
  covered: boolean
}

/** Something the box asks about before it is done. */
export type Asking = { kind: 'merge'; ready: ReadyMerge } | { kind: 'stop'; machine: MachineListing } | { kind: 'cut'; line: TrainLine }

type Launch = ReturnType<typeof useAgentLaunch>['launch']
type OnAsk = (asking: Asking) => void

/** Every one of your pull requests whose row has a Merge button, by the same rules. */
export function mergesReady(mine: PullRequest[], queue: MergeEntry[]): ReadyMerge[] {
  const marks = rowMarks(queue)
  const stacks = buildStacks(mine)
  const ready = mine.flatMap((pr) => {
    if (pr.isDraft || marks.has(pr.key)) return []
    const stack = stackOf(stacks, pr.key)
    const line = (stack && mergeLine(stack, pr.key)) ?? []
    const count = canMergeSlice(line, pr.key)
    if (count !== null) return [{ pr, merging: line.slice(-count) }]
    return canSquashMerge(pr) ? [{ pr, merging: [pr] }] : []
  })
  const taken = new Set(ready.flatMap((item) => item.merging.filter((pr) => pr.key !== item.pr.key).map((pr) => pr.key)))
  return ready.map((item) => ({ ...item, covered: taken.has(item.pr.key) }))
}

function withBelow(ready: ReadyMerge): string {
  const below = ready.merging.length - 1
  return below > 0 ? `#${ready.pr.number} and ${below} below` : `#${ready.pr.number}`
}

export function mergeItem(ready: ReadyMerge, group: string, onAsk: OnAsk): CommandItem {
  return {
    id: `merge:${ready.pr.key}`,
    group,
    icon: 'merge',
    label: `Merge ${withBelow(ready)}`,
    detail: ready.pr.title,
    keywords: [ready.pr.repoName],
    run: () => onAsk({ kind: 'merge', ready }),
  }
}

/** Start or stop, for each machine shown that can be, as its own button offers. */
export function machineItems(machines: MachineListing[], feed: MachineFeed, onAsk: OnAsk, onStart: (machine: MachineListing) => void): CommandItem[] {
  const items = machines.flatMap((machine): CommandItem[] => {
    if (!machine.shown || machine.host || !machine.manifest?.power) return []
    const state = machineState(machine, feed.ticks.get(machine.id))
    if (state === 'starting' || state === 'stopping') return []
    const start = state === 'stopped'
    return [
      {
        id: `machine:${machine.id}`,
        group: 'Do',
        icon: 'power',
        label: `${start ? 'Start' : 'Stop'} ${machine.name}`,
        detail: stateWord(state) ?? 'Running',
        keywords: ['machine devbox'],
        run: start ? () => onStart(machine) : () => onAsk({ kind: 'stop', machine }),
      },
    ]
  })
  // Starting one comes first, as it does no harm if it was not meant.
  return items.sort((a, b) => Number(b.label.startsWith('Start ')) - Number(a.label.startsWith('Start ')))
}

export function trainItems(trains: TrainsSnapshot | null, onAsk: OnAsk): CommandItem[] {
  return (trains?.lines ?? []).filter(canCut).map((line) => ({
    id: `cut:${line.repo}`,
    group: 'Do',
    icon: 'train',
    label: `Cut ${line.name} train`,
    detail: line.next ? `${line.next.ready.length} ready` : undefined,
    keywords: ['release deploy now'],
    run: () => onAsk({ kind: 'cut', line }),
  }))
}

/** What can be done on one pull request: open it, merge it, or start an agent on what is wrong with it. */
export function pullItems(pr: PullRequest, on: { open: () => void; ready: ReadyMerge | null; agentName: string; onAsk: OnAsk; launch: Launch }): CommandItem[] {
  const group = 'On this pull request'
  const agent = (request: AgentRequest, label: string, words: string): CommandItem[] =>
    pr.fromFork || agentBlocker(pr, request)
      ? []
      : [{ id: `agent:${request.kind}`, group, icon: 'agents', label, detail: on.agentName, keywords: [words], run: () => void on.launch(pr, request) }]
  return [
    { id: 'open', group, icon: 'pull', label: 'Open', keywords: ['review changes'], run: on.open },
    ...(on.ready ? [{ ...mergeItem(on.ready, group, on.onAsk), detail: undefined }] : []),
    ...agent({ kind: 'conflict' }, 'Resolve conflict', 'fix merge conflict'),
    ...agent({ kind: 'ci' }, 'Investigate CI failure', 'fix failing checks'),
    ...agent({ kind: 'threads' }, 'Fix all threads', 'review comments unresolved'),
  ]
}

/** An agent given what was typed as its prompt, or null when there is nothing to give or it cannot start. */
export function promptItem(pr: PullRequest, typed: string, launch: Launch): CommandItem | null {
  const request: AgentRequest = { kind: 'prompt', prompt: typed.trim() }
  if (pr.fromFork || agentBlocker(pr, request)) return null
  return {
    id: 'agent:prompt',
    group: 'On this pull request',
    icon: 'spark',
    label: `Start an agent with “${request.prompt}”`,
    detail: 'Prompt',
    run: () => void launch(pr, request),
  }
}

type AskDialogProps = {
  asking: Asking
  trains: TrainsSnapshot | null
  now: number
  prefs: { stackMethod: StackMethod }
  onMerge: (key: string, count: number) => Promise<void>
  onMachines: (machines: MachineListing[]) => void
  onTrains: (trains: TrainsSnapshot) => void
  onClose: () => void
}

export function AskDialog({ asking, trains, now, prefs, onMerge, onMachines, onTrains, onClose }: AskDialogProps) {
  if (asking.kind === 'cut') {
    if (!trains) return null
    return <TrainDialog ask={{ kind: 'cut', repo: asking.line.repo }} line={asking.line} trains={trains} now={now} onTrains={onTrains} onClose={onClose} />
  }
  if (asking.kind === 'stop') return <StopDialog machine={asking.machine} onMachines={onMachines} onClose={onClose} />
  const { ready } = asking
  const count = ready.merging.length
  return (
    <Confirm
      title={`Merge ${withBelow(ready)}?`}
      confirm={count > 1 ? `Merge ${count} PRs` : 'Merge'}
      onClose={onClose}
      onConfirm={() => {
        onMerge(ready.pr.key, count).catch((caught: unknown) => {
          toastError(caught instanceof Error ? caught.message : 'Could not queue that merge', { heading: `Could not queue #${ready.pr.number}` })
        })
      }}
    >
      <p>Joins the merge queue. Merge method: {count > 1 ? stackMethodLabel(prefs.stackMethod) : pullMethodLabel(pullMethodFor(prefs.stackMethod))}.</p>
      <ul>
        {ready.merging.map((pr) => (
          <li key={pr.key}>
            <span className="queue-num">#{pr.number}</span> {pr.title}
          </li>
        ))}
      </ul>
    </Confirm>
  )
}

function StopDialog({ machine, onMachines, onClose }: { machine: MachineListing; onMachines: (machines: MachineListing[]) => void; onClose: () => void }) {
  const stops = stopsWithIt(useMachineFeed(true).sessions.get(machine.id) ?? [])
  return (
    <Confirm
      title={`Stop ${machine.name}?`}
      confirm="Stop"
      danger
      onClose={onClose}
      onConfirm={() => {
        void changePower(machine, 'stop', onMachines).then((asked) => {
          if (asked) toastSuccess(`${machine.name} is stopping`)
        })
      }}
    >
      {stops ? <p>{stops}</p> : null}
    </Confirm>
  )
}

/** Asks once more. Enter confirms, except where it would stop something, when it cancels. */
function Confirm({
  title,
  confirm,
  danger = false,
  children,
  onConfirm,
  onClose,
}: {
  title: string
  confirm: string
  danger?: boolean
  children: ReactNode
  onConfirm: () => void
  onClose: () => void
}) {
  useDialogKeys(onClose)
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal command-ask" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <h3>{title}</h3>
          <CloseButton onClose={onClose} />
        </header>
        {children}
        <div className="modal-actions">
          <button type="button" className="ghost" autoFocus={danger} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={danger ? 'danger' : 'primary'}
            autoFocus={!danger}
            onClick={() => {
              onClose()
              onConfirm()
            }}
          >
            {confirm}
          </button>
        </div>
      </div>
    </div>
  )
}
