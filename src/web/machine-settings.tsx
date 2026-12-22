import { useEffect, useState } from 'react'
import type { MachineListing, MachineSuggestion } from '../shared/machine-list.ts'
import { type Capability, capabilities, HARNESSES } from '../shared/machines.ts'
import { api } from './api.ts'
import { formatAgo } from './format.ts'
import { Icon } from './icons.tsx'
import { Fold } from './motion.tsx'
import { Switch } from './switch.tsx'

const CAPABILITY_NAMES: Record<Capability, string> = {
  power: 'Start and stop',
  resources: 'Resources',
  cost: 'Cost',
  t3: 'T3 Code',
  orca: 'Orca',
  orchestrator: 'Orchestrator',
  claude: 'Claude Code',
  codex: 'Codex',
}

const messageOf = (caught: unknown, fallback: string) => (caught instanceof Error ? caught.message : fallback)

/** Settings › Machines: a card to add a devbox, then a card for each machine, the one PR Dash runs on last. */
export function MachineSettingsPanel({ machines, onMachines }: { machines: MachineListing[] | null; onMachines: (machines: MachineListing[]) => void }) {
  return (
    <>
      <AddMachine added={machines?.length ?? 0} onMachines={onMachines} />
      {machines === null ? <p className="panel panel-row panel-note">Reading the machines…</p> : null}
      {machines?.map((machine) => (
        <MachineCard key={machine.id} machine={machine} onMachines={onMachines} />
      ))}
    </>
  )
}

function AddMachine({ added, onMachines }: { added: number; onMachines: (machines: MachineListing[]) => void }) {
  const [draft, setDraft] = useState('')
  // Another machine is one off the tailnet, or one not named like a devbox, so it is added by its station's URL.
  const [byUrl, setByUrl] = useState(false)
  const [suggestions, setSuggestions] = useState<MachineSuggestion[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Read again after each add or removal, since an added devbox is no longer one to suggest.
  useEffect(() => {
    let cancel = false
    void api
      .machineSuggestions()
      .then((answer) => {
        if (!cancel) setSuggestions(answer.suggestions ?? [])
      })
      .catch(() => undefined)
    return () => {
      cancel = true
    }
  }, [added])

  async function add(value: string) {
    const typed = value.trim()
    if (!typed) return
    setBusy(true)
    setError(null)
    try {
      const answer = await api.addMachine(byUrl ? { stationUrl: typed } : { name: typed })
      onMachines(answer.machines)
      setDraft('')
    } catch (caught) {
      setError(messageOf(caught, 'Could not add that machine'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel machine-add">
      <header className="panel-head">
        <h2>Add a devbox</h2>
      </header>
      <form
        className="panel-row machine-add-form"
        onSubmit={(event) => {
          event.preventDefault()
          void add(draft)
        }}
      >
        <input
          className="search"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setError(null)
          }}
          placeholder={byUrl ? 'Station URL, such as https://box.example.ts.net:7311' : 'Name on the tailnet, such as devbox-ada'}
          aria-label={byUrl ? 'Station URL of the machine to add' : 'Name of the devbox to add'}
          disabled={busy}
        />
        <button type="submit" className="primary" disabled={busy || !draft.trim()}>
          {busy ? 'Adding…' : 'Add'}
        </button>
      </form>
      <div className="panel-row machine-found">
        {!byUrl && suggestions.length > 0 ? (
          <>
            <span className="panel-note">On your tailnet</span>
            {suggestions.map((suggestion) => (
              <button
                key={suggestion.name}
                type="button"
                className="chip"
                disabled={busy}
                title={suggestion.online ? undefined : 'Offline on the tailnet'}
                data-offline={suggestion.online ? undefined : ''}
                onClick={() => {
                  setDraft(suggestion.name)
                  void add(suggestion.name)
                }}
              >
                {suggestion.name}
              </button>
            ))}
          </>
        ) : null}
        <button
          type="button"
          className="text-btn machine-other"
          onClick={() => {
            setByUrl((current) => !current)
            setDraft('')
            setError(null)
          }}
        >
          {byUrl ? 'A devbox by name…' : 'Another machine…'}
        </button>
      </div>
      {error ? <p className="panel-row repo-error">{error}</p> : null}
    </section>
  )
}

/** The pip's state: what the machine's power says. A machine whose power PR Dash cannot ask is unknown. */
function pipState(machine: MachineListing): string {
  if (machine.host) return 'running'
  return machine.power ?? 'unknown'
}

function summary(machine: MachineListing): string {
  const instance = machine.manifest?.cost?.instance ?? null
  const state = machine.power && machine.power !== 'running' ? machine.power[0]!.toUpperCase() + machine.power.slice(1) : null
  return [state, instance].filter(Boolean).join(' · ')
}

function MachineCard({ machine, onMachines }: { machine: MachineListing; onMachines: (machines: MachineListing[]) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { manifest } = machine
  // PR Dash measures the machine it runs on itself, which is all that is known of it.
  const has = new Set<Capability>(manifest ? capabilities(manifest) : ['resources'])

  async function act(run: () => Promise<{ machines: MachineListing[] }>, fallback: string) {
    setBusy(true)
    setError(null)
    try {
      onMachines((await run()).machines)
    } catch (caught) {
      setError(messageOf(caught, fallback))
    } finally {
      setBusy(false)
    }
  }

  const chips = (['power', 'resources', 'cost'] as const).filter((id) => has.has(id))
  // The machine PR Dash runs on has no manifest to say which harnesses it has.
  const harnesses = manifest ? HARNESSES : []

  return (
    <section className="panel agent-provider machine-card" data-state={pipState(machine)} data-open={open ? '' : undefined}>
      <div className="agent-head">
        <button type="button" className="agent-scan" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
          <Icon name="caret" className="repo-caret" />
          <span className="agent-health">
            <i className="agent-health-dot" aria-hidden="true" />
            <span className="agent-health-name">{machine.name}</span>
          </span>
          <span className="agent-default">{machine.host ? 'PR Dash runs here' : capitalised(machine.kind)}</span>
          <span className="agent-summary machine-summary">{summary(machine)}</span>
        </button>
        <Switch
          label={`Show ${machine.name} in the Machines popover`}
          on={machine.shown}
          disabled={busy}
          onChange={(shown) => void act(() => api.setMachineSwitches(machine.id, { shown }), 'Could not change that')}
        />
      </div>
      <Fold open={open}>
        <div className="agent-provider-lines">
          <ul className="machine-caps" aria-label={`What ${machine.name} supports`}>
            {chips.map((id) => (
              <li key={id}>
                <Icon name="tick" />
                {CAPABILITY_NAMES[id]}
              </li>
            ))}
            {harnesses.map((id) => (
              <li key={id} data-missing={has.has(id) ? undefined : ''} title={has.has(id) ? undefined : 'Not on this machine'}>
                {has.has(id) ? <Icon name="tick" /> : null}
                {CAPABILITY_NAMES[id]}
              </li>
            ))}
          </ul>
          <div className="agent-provider-line">
            <span>Alert when it's struggling</span>
            <Switch
              label={`Alert when ${machine.name} is struggling`}
              on={machine.alert}
              disabled={busy}
              onChange={(alert) => void act(() => api.setMachineSwitches(machine.id, { alert }), 'Could not change that')}
            />
          </div>
          {manifest?.autoStop ? (
            <div className="agent-provider-line">
              <span>Stops after idle</span>
              <span className="machine-figure">{manifest.autoStop.idleMinutes} min</span>
              <span className="panel-note">set on the box</span>
            </div>
          ) : null}
          {machine.host ? null : removing ? (
            <div className="agent-provider-line">
              <span>Remove {machine.name}? PR Dash forgets its manifest and stops watching it.</span>
              <button type="button" className="text-btn" disabled={busy} onClick={() => setRemoving(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="text-btn delete"
                disabled={busy}
                onClick={() => void act(() => api.removeMachine(machine.id), 'Could not remove it')}
              >
                Remove
              </button>
            </div>
          ) : (
            <div className="agent-provider-line">
              <span>Manifest</span>
              {machine.manifestReadAt ? <span className="panel-note">read {formatAgo(new Date(machine.manifestReadAt).toISOString())}</span> : null}
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                onClick={() => void act(() => api.readMachineManifest(machine.id), 'Could not read the manifest')}
              >
                Read again
              </button>
              <button type="button" className="text-btn" disabled={busy} onClick={() => setRemoving(true)}>
                Remove
              </button>
            </div>
          )}
          {error ? <p className="agent-provider-line repo-error">{error}</p> : null}
        </div>
      </Fold>
    </section>
  )
}

function capitalised(word: string): string {
  return word ? word[0]!.toUpperCase() + word.slice(1) : word
}
