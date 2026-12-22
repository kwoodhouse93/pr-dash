import { type ReactNode, useEffect, useRef, useState } from 'react'
import {
  AGENT_PROVIDERS,
  type AgentChecks,
  type AgentHealth,
  DEFAULT_ROUTING,
  environmentFor,
  environmentName,
  LOCAL_ENVIRONMENT,
  pairingCode,
  providerEnabled,
  providerFor,
  providerLabel,
  strandedRepos,
  type T3Environment,
} from '../shared/agents.ts'
import type { AgentProviderId, AgentRouting, Snapshot } from '../shared/types.ts'
import { api } from './api.ts'
import { onDesktopEvent } from '../shared/desktop-events.ts'
import { Icon } from './icons.tsx'
import { Fold } from './motion.tsx'
import { Switch } from './switch.tsx'
import { toastSuccess } from './toasts.tsx'

/** One repository's line: what was chosen for it, and what T3 Code said about that, or null until it has. */
type Row = {
  repo: string
  /** Null follows the default. */
  provider: AgentProviderId | null
  /** Where this repository's threads start: an environment, `LOCAL_ENVIRONMENT`, or null to follow the default. */
  environmentId: string | null
  /** A folder set by hand for T3 Code to work in on this machine. */
  checkout: string | null
  /** Which of Orca's agents runs here. Null follows the default. */
  orcaAgent: string | null
  /** Which machine's Orca runs here: a paired server, `LOCAL_ENVIRONMENT`, or null to follow the default. */
  orcaEnvironment: string | null
  check: AgentChecks['repos'][string] | null
}
type RepoAgentChange = {
  provider: AgentProviderId | null
  checkout: string | null
  environmentId?: string | null
  orcaAgent?: string | null
  orcaEnvironment?: string | null
}
type OrcaChoice = AgentChecks['orca']['agents'][number]
type OrcaServer = AgentChecks['orca']['environments'][number]
/** T3 Code's environments and PR Dash's sign-in to it, with where threads start by default. */
type T3Setup = AgentChecks['t3'] & { defaultEnvironmentId: string | null }

/** Whether this page is in the desktop app, which says so itself. It pairs with T3 Code without showing a page for it. */
function inDesktopApp(): boolean {
  return (window as { prDashDesktop?: unknown }).prDashDesktop === true
}

function healthLabel(health: AgentHealth): string {
  if (health.state === 'ready') return 'Ready'
  return health.state === 'unconfigured' ? 'Not set up' : 'Not answering'
}

function pairingOf(checks: AgentChecks | null, t3Origin: string | null): Pairing {
  const running = checks?.t3Origin ?? null
  // T3 Code moved to another address since pairing: the pairing was with the old one.
  if (t3Origin !== null && running !== null && t3Origin !== running) return 'stale'
  return t3Origin ? 'paired' : 'unpaired'
}

function pairingFlagged(pairing: Pairing, pairPrompt: boolean): boolean {
  return pairing === 'stale' || (pairing === 'unpaired' && pairPrompt)
}

/** Each repository with what was chosen for it, and T3 Code's answer where that answer is still about the same choice. */
function rowsOf(repos: string[], routing: AgentRouting, checks: AgentChecks | null): Row[] {
  const fallback = routing.defaultEnvironmentId ?? null
  return repos.map((repo) => {
    const environmentId = routing.environments?.[repo] ?? null
    const checkout = routing.checkouts?.[repo] ?? null
    const said = checks?.repos[repo]
    // An answer about another environment or folder says nothing about this one.
    const check = said && said.checkout === checkout && said.environmentId === environmentFor(fallback, environmentId) ? said : null
    return {
      repo,
      provider: routing.repos[repo] ?? null,
      environmentId,
      checkout,
      orcaAgent: routing.orcaAgents?.[repo] ?? null,
      orcaEnvironment: routing.orcaEnvironments?.[repo] ?? null,
      check,
    }
  })
}

/** Some repository's T3 Code threads start on another environment, which PR Dash reaches through its own sign-in to T3 Code. */
function startsRemotely(rows: Row[], routing: AgentRouting): boolean {
  const fallback = routing.defaultEnvironmentId ?? null
  return rows.some((row) => providerFor(routing, row.repo) === 't3' && environmentFor(fallback, row.environmentId) !== null)
}

/**
 * True when a provider that some repository starts agents with is not ready, or T3 Code is one of them and
 * its pairing or sign-in wants a look. False until the providers have answered.
 */
export function agentsNeedAttention(
  repos: string[],
  routing: AgentRouting | undefined,
  checks: AgentChecks | null,
  t3Origin: string | null,
  pairPrompt: boolean,
): boolean {
  if (!checks) return false
  const chosen = routing ?? DEFAULT_ROUTING
  const rows = rowsOf(repos, chosen, checks)
  const used = new Set<AgentProviderId>([chosen.defaultProvider, ...rows.map((row) => providerFor(chosen, row.repo))])
  if (checks.providers.some(({ id, health }) => used.has(id) && health.state !== 'ready')) return true
  if (!used.has('t3')) return false
  return pairingFlagged(pairingOf(checks, t3Origin), pairPrompt) || (startsRemotely(rows, chosen) && !checks.t3.connectedUntil)
}

/** What the agent settings are drawn from: the choices, the providers' last answer, and how to save a choice and ask again. */
export type AgentSetup = ReturnType<typeof useAgentSetup>

/**
 * The agent choices and what the providers said about them, for the Agents page and for each repository's own line.
 *
 * The choices come with the snapshot, as `routing`, so everything is drawn in full at once. Whether a provider is
 * ready, what T3 Code is linked to and which folder it has are asked for separately and fill in when they arrive.
 * `checks` is the last answer, kept by the caller so a return to Settings shows it straight away; null until the first one.
 */
export function useAgentSetup({
  repos,
  routing = DEFAULT_ROUTING,
  checks,
  onChecks,
  onSnapshot,
}: {
  repos: string[]
  routing?: AgentRouting
  checks: AgentChecks | null
  onChecks: (checks: AgentChecks) => void
  onSnapshot: (snapshot: Snapshot) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  // Counts the questions asked, so an answer that a later question has overtaken is dropped.
  const asked = useRef(0)
  const reposKey = repos.join('|')

  async function check() {
    const turn = ++asked.current
    setChecking(true)
    setError(null)
    try {
      const next = await api.agentChecks()
      if (turn === asked.current) onChecks(next)
    } catch (caught) {
      if (turn === asked.current) setError(caught instanceof Error ? caught.message : 'Could not check the agent providers')
    } finally {
      if (turn === asked.current) setChecking(false)
    }
  }

  // Asks once for each set of repositories. Leaving cancels the answer still on its way.
  useEffect(() => {
    void check()
    return () => {
      asked.current++
    }
  }, [reposKey])

  /** Saves a choice, which the snapshot brings back at once. `wait` holds the card until the providers have been asked again. */
  async function save(change: () => Promise<Snapshot>, wait = false) {
    setBusy(true)
    setError(null)
    try {
      onSnapshot(await change())
      // A new folder or environment is something T3 Code has not been asked about yet.
      const again = check()
      if (wait) await again
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save agent settings')
    } finally {
      setBusy(false)
    }
  }

  const rows = rowsOf(repos, routing, checks)
  const fallback = routing.defaultEnvironmentId ?? null
  const environments = checks?.t3.environments ?? []
  // Why T3 Code could not say what it is linked to. What was chosen stays on show, since nothing says it is gone.
  const unlisted = checks?.t3.environmentsProblem ?? null
  // Before T3 Code has said what it is linked to, an environment already chosen somewhere shows there are some.
  const choosing = environments.length > 0 || ((checks === null || unlisted !== null) && (fallback !== null || rows.some((row) => row.environmentId !== null)))
  const orcaServers = checks?.orca.environments ?? []
  const orcaMachine = routing.defaultOrcaEnvironment ?? null
  // Like T3 Code's environments: before Orca has answered, a server already chosen somewhere shows there are some.
  const orcaChoosing = orcaServers.length > 0 || (checks === null && (orcaMachine !== null || Object.keys(routing.orcaEnvironments ?? {}).length > 0))
  return {
    routing,
    checks,
    rows,
    check,
    save,
    busy,
    checking,
    error,
    fallback,
    environments,
    unlisted,
    choosing,
    orcaAgents: checks?.orca.agents ?? [],
    orcaDefault: routing.defaultOrcaAgent ?? null,
    orcaServers,
    orcaMachine,
    orcaChoosing,
  }
}

/** Gives what is drawn inside it the agent setup, so the providers are only asked while that part of Settings is on show. */
export function AgentSetupScope({ children, ...about }: Parameters<typeof useAgentSetup>[0] & { children: (setup: AgentSetup) => ReactNode }) {
  return <>{children(useAgentSetup(about))}</>
}

/** Which provider starts agents, and what each provider needs. */
export function AgentSettingsPanel({
  setup,
  t3Origin = null,
  onT3Origin = () => {},
  pairPrompt = true,
  onRepositories,
}: {
  setup: AgentSetup
  /** Shows the repositories, where one can differ from these defaults. Left out, the count of those that do is not shown. */
  onRepositories?: () => void
  /** The T3 Code this browser is paired with, or null. */
  t3Origin?: string | null
  onT3Origin?: (origin: string | null) => void
  /** False once the user chose not to be asked to pair, so being unpaired is not flagged. */
  pairPrompt?: boolean
}) {
  const { routing, checks, rows, check, save, busy, checking, error, fallback, environments, unlisted, choosing } = setup
  const { orcaAgents, orcaDefault, orcaServers, orcaMachine, orcaChoosing } = setup
  const usesT3 = (row: Row) => providerFor(routing, row.repo) === 't3'
  const running = checks?.t3Origin ?? null
  const pairing = pairingOf(checks, t3Origin)
  const flagged = pairingFlagged(pairing, pairPrompt)
  const remote = startsRemotely(rows, routing)
  const unconnected = checks !== null && remote && !checks.t3.connectedUntil

  const differing = rows.filter((row) => row.provider !== null).length
  const used = new Set<AgentProviderId>([routing.defaultProvider, ...rows.map((row) => providerFor(routing, row.repo))])
  const stranded = strandedRepos(routing).filter((repo) => rows.some((row) => row.repo === repo))
  /** Why a provider cannot be chosen to start agents: it is switched off, or it is not ready. Null when it can be, or is not yet known. */
  const unusable = (id: AgentProviderId): string | null => {
    if (!providerEnabled(routing, id)) return 'switched off'
    const health = checks?.providers.find((provider) => provider.id === id)?.health
    return health && health.state !== 'ready' ? healthLabel(health).toLowerCase() : null
  }
  // A provider in use, or one that needs something, is open. One that nothing starts with keeps to its line
  // until it is asked for. Opening or shutting one by hand holds from then on.
  const [chosen, setChosen] = useState<Partial<Record<AgentProviderId, boolean>>>({})
  const isOpen = (id: AgentProviderId) => chosen[id] ?? (used.has(id) || (id === 't3' && (flagged || unconnected)))
  const toggle = (id: AgentProviderId) => setChosen((current) => ({ ...current, [id]: !isOpen(id) }))
  /** What a provider is set to, in a few words, for its line while it is shut. */
  const summary = (id: AgentProviderId): string | null => {
    if (id === 't3') {
      const where = fallback ? (environments.find((item) => item.id === fallback)?.label ?? 'Another machine') : 'This machine'
      return `${where} · ${pairing === 'paired' ? 'paired' : pairing === 'stale' ? 'pairing out of date' : 'not paired'}`
    }
    if (id === 'orca') {
      const machine = orcaMachine ? (orcaServers.find((server) => server.id === orcaMachine)?.name ?? 'Another machine') : 'This machine'
      return `${orcaName(orcaAgents, orcaDefault) ?? orcaDefaultLabel(orcaAgents)} · ${machine} · ${routing.orcaCleanup !== false ? 'removes' : 'keeps'} worktrees on merge`
    }
    return null
  }

  return (
    <>
      <section className="panel agent-settings">
        <header className="panel-head">
          <h2>Defaults</h2>
          {differing > 0 && onRepositories ? (
            <button type="button" className="text-btn agent-differ" onClick={onRepositories}>
              {differing === 1 ? '1 repository differs' : `${differing} repositories differ`}
            </button>
          ) : (
            <span className="panel-note">Where an agent runs when you start one from a pull request</span>
          )}
          <button type="button" className="icon-btn" aria-label="Check again" title="Check again" disabled={checking} onClick={() => void check()}>
            <Icon name="refresh" />
          </button>
        </header>
        <div className="panel-row setting">
          <h3>Start agents with</h3>
          <div className="segmented" role="group" aria-label="Default agent provider">
            {AGENT_PROVIDERS.map((provider) => (
              <button
                key={provider.id}
                type="button"
                aria-pressed={routing.defaultProvider === provider.id}
                data-off={unusable(provider.id) ? '' : undefined}
                title={unusable(provider.id) ? `${provider.label} is ${unusable(provider.id)}` : undefined}
                disabled={busy || (unusable(provider.id) !== null && routing.defaultProvider !== provider.id)}
                onClick={() => void save(() => api.setDefaultAgent(provider.id))}
              >
                {provider.label}
              </button>
            ))}
          </div>
        </div>
        <div className="panel-row setting">
          <h3>If it can't start, offer</h3>
          <select
            className="select"
            aria-label="Agent provider to offer when another cannot start"
            value={routing.fallbackProvider ?? ''}
            disabled={busy}
            onChange={(event) => void save(() => api.setFallbackAgent((event.target.value || null) as AgentProviderId | null))}
          >
            <option value="">Whichever is ready</option>
            {AGENT_PROVIDERS.map((provider) => (
              <option key={provider.id} value={provider.id} disabled={unusable(provider.id) !== null}>
                {provider.label}
                {unusable(provider.id) ? ` (${unusable(provider.id)})` : ''}
              </option>
            ))}
          </select>
        </div>
        {error ? <p className="panel-row repo-error">{error}</p> : null}
      </section>
      {AGENT_PROVIDERS.map(({ id }) => {
        const health = checks?.providers.find((provider) => provider.id === id)?.health ?? null
        // Only the providers with something to set have anything to open.
        const settable = id === 't3' || id === 'orca'
        const shown = settable && isOpen(id)
        const on = providerEnabled(routing, id)
        const isDefault = routing.defaultProvider === id
        // Not set up, it could start nothing anyway, so there is nothing to switch until it is.
        const unready = health?.state === 'unconfigured'
        const left = stranded.filter((repo) => routing.repos[repo] === id)
        const head = (
          <>
            <span className="agent-health">
              <i className="agent-health-dot" aria-hidden="true" />
              <span className="agent-health-name">
                {providerLabel(id)}
                {health?.detail && health.state === 'ready' ? <span className="panel-note">{health.detail}</span> : null}
              </span>
              <span className="agent-health-state">{!on ? 'Switched off' : health ? healthLabel(health) : 'Checking…'}</span>
            </span>
            {routing.defaultProvider === id ? <span className="agent-default">Default</span> : null}
            {settable && !shown ? <span className="agent-summary">{summary(id)}</span> : null}
          </>
        )
        return (
          <section
            key={id}
            className="panel agent-provider"
            data-state={health?.state ?? 'checking'}
            data-flagged={id === 't3' && (flagged || unconnected) ? '' : undefined}
            data-open={shown ? '' : undefined}
            data-off={on ? undefined : ''}
          >
            <div className="agent-head">
              {settable ? (
                <button type="button" className="agent-scan" aria-expanded={shown} onClick={() => toggle(id)}>
                  <Icon name="caret" className="repo-caret" />
                  {head}
                </button>
              ) : (
                <div className="agent-scan">{head}</div>
              )}
              <span title={isDefault ? 'Agents start with this one. Choose another to switch it off.' : unready && on ? 'Not set up yet' : undefined}>
                <Switch
                  label={`Use ${providerLabel(id)}`}
                  on={on && !unready}
                  disabled={busy || isDefault || (unready && on)}
                  onChange={(next) => void save(() => api.setAgentProviderEnabled(id, next))}
                />
              </span>
            </div>
            {on && health?.detail && health.state !== 'ready' ? <p className="agent-provider-line panel-note">{health.detail}</p> : null}
            {left.length > 0 ? (
              <p className="agent-stranded">
                {left.join(', ')} {left.length === 1 ? 'is' : 'are'} set to {providerLabel(id)}, and {left.length === 1 ? 'uses' : 'use'}{' '}
                {providerLabel(routing.defaultProvider)} while it is off.{' '}
                {onRepositories ? (
                  <button type="button" className="text-btn" onClick={onRepositories}>
                    Repositories
                  </button>
                ) : null}
              </p>
            ) : null}
            <Fold open={shown}>
              <div className="agent-provider-lines">
                {id === 't3' ? (
                  <T3Pairing running={running} unknown={checks === null} paired={t3Origin} pairing={pairing} flagged={flagged} onPaired={onT3Origin} />
                ) : null}
                {id === 't3' && (choosing || fallback) ? (
                  <T3Environments
                    t3={{ connectedUntil: checks?.t3.connectedUntil ?? null, environments, environmentsProblem: unlisted, defaultEnvironmentId: fallback }}
                    unknown={checks === null}
                    unlisted={unlisted}
                    used={rows.flatMap((row) => (usesT3(row) ? (environmentFor(fallback, row.environmentId) ?? []) : []))}
                    running={running}
                    needed={remote}
                    busy={busy}
                    onDefault={(environmentId) => void save(() => api.setDefaultEnvironment(environmentId))}
                    onDisconnect={() => void save(() => api.disconnectT3(), true)}
                    onCheck={() => void check()}
                  />
                ) : null}
                {id === 'orca' ? (
                  <div className="agent-provider-line">
                    <span>Start with</span>
                    <OrcaAgentSelect
                      label="Which agent Orca starts"
                      value={orcaDefault}
                      agents={orcaAgents}
                      unknown={checks === null}
                      empty={orcaDefaultLabel(orcaAgents)}
                      disabled={busy}
                      onChange={(agent) => void save(() => api.setDefaultOrcaAgent(agent))}
                    />
                  </div>
                ) : null}
                {id === 'orca' && (orcaChoosing || orcaMachine) ? (
                  <div className="agent-provider-line">
                    <span>Start agents on</span>
                    <OrcaMachineSelect
                      label="Where Orca agents start"
                      value={orcaMachine}
                      servers={orcaServers}
                      unknown={checks === null}
                      empty="This machine"
                      disabled={busy}
                      onChange={(server) => void save(() => api.setDefaultOrcaEnvironment(server))}
                    />
                  </div>
                ) : null}
                {id === 'orca' ? (
                  <div className="agent-provider-line">
                    <span>Remove the worktrees it made once a pull request merges</span>
                    <Switch
                      label="Remove Orca worktrees once a pull request merges"
                      on={routing.orcaCleanup !== false}
                      disabled={busy}
                      onChange={(on) => void save(() => api.setOrcaCleanup(on))}
                    />
                  </div>
                ) : null}
              </div>
            </Fold>
          </section>
        )
      })}
    </>
  )
}

type Pairing = 'paired' | 'stale' | 'unpaired'

/**
 * Where T3 Code threads start, and PR Dash's own sign-in to T3 Code. The `t3` command only
 * starts threads on this machine, so a thread on a linked environment goes through that sign-in.
 */
function T3Environments({
  t3,
  unknown,
  unlisted,
  used,
  running,
  needed,
  busy,
  onDefault,
  onDisconnect,
  onCheck,
}: {
  t3: T3Setup
  /** T3 Code has not answered yet, so what it is linked to and whether PR Dash is signed in are not known. */
  unknown: boolean
  /** Why T3 Code could not say what it is linked to, or null. */
  unlisted: string | null
  /** The environments some repository's threads start on. */
  used: string[]
  running: string | null
  /** Some repository's threads start on another environment, so being signed out is flagged. */
  needed: boolean
  busy: boolean
  onDefault: (environmentId: string | null) => void
  onDisconnect: () => void
  onCheck: () => void
}) {
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const connected = t3.connectedUntil !== null

  // The approval happens in another tab. Coming back to this one is the moment to look again,
  // and the desktop app says when its tab for it has gone.
  useEffect(() => {
    if (!waiting) return
    window.addEventListener('focus', onCheck)
    const stop = onDesktopEvent(window, 'pr-dash:t3-connect', (detail) => {
      if ((detail as { unanswered?: unknown } | null)?.unanswered === true) setError('PR Dash did not get T3 Code’s approval. Press Connect to try again.')
      onCheck()
    })
    return () => {
      window.removeEventListener('focus', onCheck)
      stop()
    }
  })
  // A change to the sign-in is what ends the wait.
  useEffect(() => setWaiting(false), [t3.connectedUntil])

  async function connect() {
    setConnecting(true)
    setError(null)
    // A browser only allows a tab opened during the click. The desktop app opens one whenever asked,
    // and sees to the pairing code itself, on T3 Code's page.
    const desktop = inDesktopApp()
    const tab = desktop ? null : window.open('', '_blank')
    try {
      const made = await api.connectT3()
      if (tab) tab.location.replace(made.authorizeUrl)
      else window.open(made.authorizeUrl, '_blank')
      setWaiting(true)
      if (!desktop) void offerPairingCode()
    } catch (caught) {
      tab?.close()
      setError(caught instanceof Error ? caught.message : 'Could not connect to T3 Code')
    } finally {
      setConnecting(false)
    }
  }

  const chosen = t3.environments.find((environment) => environment.id === t3.defaultEnvironmentId)
  const stopped = running || unknown ? undefined : 'T3 Code is not running on this machine'
  return (
    <>
      <div className="agent-provider-line">
        <span>Start threads on</span>
        <select
          className="select"
          aria-label="Where T3 Code threads start"
          value={t3.defaultEnvironmentId ?? ''}
          disabled={busy || unknown}
          onChange={(event) => onDefault(event.target.value || null)}
        >
          <option value="">This machine</option>
          {t3.environments.map((environment) => (
            <option key={environment.id} value={environment.id}>
              {environmentOption(environment)}
            </option>
          ))}
          {t3.defaultEnvironmentId && !chosen ? (
            <option value={t3.defaultEnvironmentId}>
              {unknown ? 'Checking…' : unlisted ? 'The environment chosen before' : 'An environment that is no longer linked'}
            </option>
          ) : null}
        </select>
      </div>
      {unlisted ? <p className="agent-provider-line agent-problem">T3 Code could not say what it is linked to: {unlisted}</p> : null}
      {chosen && !chosen.reachable && chosen.detail ? <p className="agent-provider-line agent-problem">{chosen.detail}</p> : null}
      {/* Threads on this machine need no sign-in, so it is only spoken of once it exists or something needs it. */}
      {connected || needed ? (
        <div className="agent-provider-line">
          <span
            className="agent-connection"
            data-state={connected ? 'connected' : 'unconnected'}
            data-flagged={needed && !connected && !unknown ? '' : undefined}
            title="PR Dash signs in to T3 Code on this machine to start threads on another one, and to show and answer sessions on the Agents page. Starting threads on this machine does not need it. T3 Code asks again about once a month."
          >
            {t3.connectedUntil
              ? `Threads on other machines: connected until ${new Date(t3.connectedUntil).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
              : unknown
                ? 'Threads on other machines: checking…'
                : 'Threads on other machines: not connected'}
          </span>
          <button type="button" className="ghost" disabled={busy || connecting || !running} title={stopped} onClick={() => void connect()}>
            {connecting ? 'Connecting…' : connected ? 'Connect again' : 'Connect'}
          </button>
          {connected ? (
            <button type="button" className="text-btn" disabled={busy} onClick={onDisconnect}>
              Disconnect
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <p className="agent-provider-line repo-error">{error}</p> : null}
      {t3.environments
        .filter((environment) => used.includes(environment.id))
        .map((environment) => (
          <RemotePairing key={environment.id} environment={environment} onPaired={onCheck} />
        ))}
    </>
  )
}

/**
 * Pairs this browser with the T3 Code on another machine, so a thread started there opens in a tab here.
 * Only that machine can make the pairing link, so the server runs its `t3` command over SSH with the login given.
 */
function RemotePairing({ environment, onPaired }: { environment: T3Environment; onPaired: () => void }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [login, setLogin] = useState(environment.ssh ?? '')
  useEffect(() => setLogin(environment.ssh ?? ''), [environment.ssh])

  async function pair() {
    setBusy(true)
    setError(null)
    // A browser only allows a tab opened during the click. The desktop app opens one whenever asked.
    const tab = inDesktopApp() ? null : window.open('', '_blank')
    try {
      const made = await api.pairT3Remote(environment.id, login.trim())
      if (tab) tab.location.replace(made.pairUrl)
      else window.open(made.pairUrl, '_blank')
      setAsking(false)
      onPaired()
    } catch (caught) {
      tab?.close()
      setError(caught instanceof Error ? caught.message : `Could not pair with ${environment.label}`)
    } finally {
      setBusy(false)
    }
  }

  // Tailscale answers an SSH login it wants approved with the page to approve it on.
  const approve = error ? /https:\/\/login\.tailscale\.com\/\S+/.exec(error)?.[0] : null
  return (
    <>
      {asking ? (
        <form
          className="agent-provider-line"
          onSubmit={(event) => {
            event.preventDefault()
            void pair()
          }}
        >
          <input
            className="search"
            value={login}
            onChange={(event) => setLogin(event.target.value)}
            placeholder={`SSH login, such as dev@${environment.host ?? 'devbox'}`}
            title={`PR Dash runs t3 on ${environment.label} over SSH to make the pairing link, which only that machine can make.`}
            aria-label={`SSH login for ${environment.label}`}
            spellCheck={false}
            autoFocus
            disabled={busy}
          />
          <button type="submit" className="text-btn" disabled={busy || !login.trim()}>
            {busy ? 'Pairing…' : 'Pair'}
          </button>
          <button type="button" className="text-btn" disabled={busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="agent-provider-line">
          <span
            className="agent-connection"
            title={`A thread on ${environment.label} opens in a tab here once this app is paired with T3 Code on that machine. T3 Code keeps a pairing for 30 days.`}
          >
            Open threads on {environment.label} here
          </span>
          <button type="button" className="ghost" onClick={() => setAsking(true)}>
            {environment.ssh ? 'Pair again' : 'Pair'}
          </button>
        </div>
      )}
      {error ? (
        <p className="agent-provider-line repo-error">
          <span>{approve ? error.replace(approve, 'the page below') : error}</span>
          {approve ? (
            <a href={approve} target="_blank" rel="noreferrer">
              Approve in Tailscale
            </a>
          ) : null}
        </p>
      ) : null}
    </>
  )
}

/**
 * In a browser there is no putting a note on T3 Code's page, so the pairing code that page may ask for
 * goes on the clipboard and a toast says so. A browser that will not take it gets the code to copy by hand.
 */
async function offerPairingCode() {
  const code = await api
    .t3SignInCode()
    .then((made) => pairingCode(made.pairUrl))
    .catch(() => null)
  if (!code) return
  const copied = await navigator.clipboard.writeText(code).then(
    () => true,
    () => false,
  )
  toastSuccess(copied ? 'If T3 Code asks for a pairing code, paste it. It is on your clipboard.' : `If T3 Code asks for a pairing code, use ${code}`)
}

function environmentOption(environment: T3Environment): string {
  return environment.reachable ? environmentName(environment) : `${environmentName(environment)}, not answering`
}

/**
 * Pairs this browser with the T3 Code on this machine, so a thread opens in a tab here
 * instead of handing off to the T3 Code app. `running` is where that T3 Code answers now.
 */
function T3Pairing({
  running,
  unknown,
  paired,
  pairing,
  flagged,
  onPaired,
}: {
  running: string | null
  /** T3 Code has not been asked yet, so `running` being null does not mean it is stopped. */
  unknown: boolean
  paired: string | null
  pairing: Pairing
  flagged: boolean
  onPaired: (origin: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [manual, setManual] = useState(false)
  const [code, setCode] = useState('')

  async function pair() {
    setBusy(true)
    setError(null)
    // The desktop app takes the pairing link and pairs out of sight, so it needs no tab.
    // A browser has to visit the link, and only allows a tab opened during the click.
    const desktop = inDesktopApp()
    const tab = desktop ? null : window.open('', '_blank')
    try {
      const made = await api.pairT3()
      if (tab) tab.location.replace(made.pairUrl)
      else if (desktop) window.open(made.pairUrl, '_blank')
      else window.location.assign(made.pairUrl)
      onPaired(made.origin)
    } catch (caught) {
      tab?.close()
      setError(caught instanceof Error ? caught.message : 'Could not pair with T3 Code')
      setManual(true)
    } finally {
      setBusy(false)
    }
  }

  function pairWithCode() {
    const token = code.trim()
    if (!token || !running) return
    window.open(`${running}/pair#token=${encodeURIComponent(token)}`, '_blank')
    onPaired(running)
    setCode('')
    setManual(false)
    setError(null)
  }

  const stopped = running || unknown ? undefined : 'T3 Code is not running on this machine'
  return (
    <>
      {manual && !paired ? (
        <form
          className="agent-provider-line"
          onSubmit={(event) => {
            event.preventDefault()
            pairWithCode()
          }}
        >
          <input
            className="search"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="Pairing code"
            title={stopped ?? 'From `t3 pair` or T3 Code’s settings'}
            aria-label="T3 Code pairing code"
            spellCheck={false}
            autoFocus
            disabled={!running}
          />
          <button type="submit" className="text-btn" disabled={!running || !code.trim()}>
            Pair
          </button>
          <button type="button" className="text-btn" onClick={() => setManual(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="agent-provider-line">
          <span
            className="agent-pairing"
            data-flagged={flagged ? '' : undefined}
            data-state={pairing}
            title={
              pairing === 'stale'
                ? 'T3 Code has moved since this browser was paired with it. Pair again to open threads in a tab here.'
                : pairing === 'unpaired'
                  ? 'Pair to open T3 Code threads in a tab here.'
                  : undefined
            }
          >
            {pairing === 'stale' ? 'Pairing out of date' : paired ? `Paired with ${paired.replace(/^https?:\/\//, '')}` : 'Not paired'}
          </span>
          <button type="button" className="ghost" disabled={busy || !running} title={stopped} onClick={() => void pair()}>
            {busy ? 'Pairing…' : paired ? 'Pair again' : 'Pair'}
          </button>
          {paired ? (
            <button
              type="button"
              className="text-btn"
              disabled={busy}
              title="Stops opening threads here. To end the pairing itself, revoke PR Dash in T3 Code."
              onClick={() => onPaired(null)}
            >
              Forget
            </button>
          ) : (
            <button type="button" className="text-btn" disabled={busy || !running} title={stopped} onClick={() => setManual(true)}>
              Enter a code
            </button>
          )}
        </div>
      )}
      {error ? <p className="agent-provider-line repo-error">{error}</p> : null}
    </>
  )
}

/** How one repository differs from the agent defaults, in a few words, or null when it follows them. */
export function repoAgentSummary(routing: AgentRouting | undefined, repo: string): string | null {
  const provider = (routing ?? DEFAULT_ROUTING).repos[repo]
  return provider && providerEnabled(routing, provider) ? providerLabel(provider) : null
}

/** The provider a repository is set to that is switched off, so that it follows the default instead. Null when there is none. */
export function repoAgentOff(routing: AgentRouting | undefined, repo: string): AgentProviderId | null {
  const provider = (routing ?? DEFAULT_ROUTING).repos[repo]
  return provider && !providerEnabled(routing, provider) ? provider : null
}

/** One repository's agent: which provider starts it, where it runs, and the folder or agent it uses there. */
export function RepoAgentSetting({ setup, repo }: { setup: AgentSetup; repo: string }) {
  const row = setup.rows.find((item) => item.repo === repo)
  if (!row) return null
  const { routing, checks } = setup
  const provider = providerFor(routing, repo)
  return (
    <RepoRow
      off={routing.disabledProviders ?? []}
      unready={checks?.providers.flatMap(({ id, health }) => (health.state === 'ready' ? [] : [{ id, why: healthLabel(health).toLowerCase() }])) ?? []}
      row={row}
      needsCheckout={provider === 't3'}
      orca={
        provider === 'orca'
          ? { agents: setup.orcaAgents, fallback: setup.orcaDefault, servers: setup.orcaChoosing ? setup.orcaServers : null, machine: setup.orcaMachine }
          : null
      }
      environments={setup.environments}
      choosing={setup.choosing}
      unknown={checks === null}
      unlisted={setup.unlisted !== null}
      fallback={setup.fallback}
      defaultProvider={routing.defaultProvider}
      busy={setup.busy}
      onSave={(agent) => setup.save(() => api.setRepoAgent(repo, agent))}
    />
  )
}

function RepoRow({
  row,
  needsCheckout,
  orca,
  environments,
  choosing,
  unknown,
  unlisted,
  fallback,
  defaultProvider,
  off,
  unready,
  busy,
  onSave,
}: {
  row: Row
  /** The providers that are not ready, and why in a word. A repository cannot be newly set to one. */
  unready: { id: AgentProviderId; why: string }[]
  /** The providers switched off, which a repository cannot be set to. One already set to one follows the default. */
  off: AgentProviderId[]
  /** This repository's agents start in T3 Code, which needs a folder to work in. */
  needsCheckout: boolean
  /**
   * This repository's agents start in Orca, with the agents it can start and the one it starts by default, and the
   * servers it is paired with, null when there are none to choose, and the one it runs on by default. Null otherwise.
   */
  orca: { agents: OrcaChoice[]; fallback: string | null; servers: OrcaServer[] | null; machine: string | null } | null
  /** The environments T3 Code is linked to. With none, every thread starts on this machine and there is nothing to choose. */
  environments: T3Environment[]
  /** Whether each repository says where its threads start. */
  choosing: boolean
  /** T3 Code has not said yet what it is linked to. */
  unknown: boolean
  /** T3 Code could not say what it is linked to, so an environment that is not listed may still be linked. */
  unlisted: boolean
  /** Where threads start when this repository does not say. Null is this machine. */
  fallback: string | null
  /** The provider this repository follows when it names none. */
  defaultProvider: AgentProviderId
  busy: boolean
  onSave: (agent: RepoAgentChange) => Promise<void>
}) {
  const environmentId = environmentFor(fallback, row.environmentId)
  const environment = environments.find((item) => item.id === environmentId)
  const project = row.check?.project ?? null
  // The folder in use: the one set here, or else the folder of T3 Code's own project.
  const current = row.checkout ?? project?.folder ?? ''
  // T3 Code has not said yet which project it has for this repository.
  const waiting = (
    <span className="agent-folder" aria-busy="true">
      <i className="sk" style={{ width: '60%' }} />
    </span>
  )
  const [draft, setDraft] = useState(current)
  const [editing, setEditing] = useState(false)
  useEffect(() => setDraft(current), [current])

  function cancel() {
    setDraft(current)
    setEditing(false)
  }

  function submit() {
    const typed = draft.trim()
    // Empty, or T3 Code's own project folder, means no folder set here.
    const next = typed && typed !== project?.folder ? typed : null
    setEditing(false)
    if (next !== row.checkout) void onSave({ provider: row.provider, checkout: next })
  }

  return (
    <div className="agent-repo">
      <select
        className="select"
        aria-label={`Agent provider for ${row.repo}`}
        value={row.provider ?? ''}
        disabled={busy}
        onChange={(event) => void onSave({ provider: (event.target.value || null) as AgentProviderId | null, checkout: row.checkout })}
      >
        <option value="">Default ({providerLabel(defaultProvider)})</option>
        {AGENT_PROVIDERS.map((provider) => (
          <option key={provider.id} value={provider.id} disabled={off.includes(provider.id) || unready.some((item) => item.id === provider.id)}>
            {provider.label}
            {off.includes(provider.id)
              ? ' (switched off)'
              : (unready
                  .find((item) => item.id === provider.id)
                  ?.why.replace(/^/, ' (')
                  .concat(')') ?? '')}
          </option>
        ))}
      </select>
      {row.provider && off.includes(row.provider) ? (
        <span className="repo-flag agent-off-note">Uses {providerLabel(defaultProvider)} while it is off</span>
      ) : null}
      {needsCheckout && choosing ? (
        <select
          className="select"
          aria-label={`Where T3 Code threads start for ${row.repo}`}
          value={row.environmentId ?? ''}
          disabled={busy || unknown}
          onChange={(event) => void onSave({ provider: row.provider, checkout: row.checkout, environmentId: event.target.value || null })}
        >
          <option value="">Default</option>
          <option value={LOCAL_ENVIRONMENT}>This machine</option>
          {environments.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
          {row.environmentId && row.environmentId !== LOCAL_ENVIRONMENT && !environments.some((item) => item.id === row.environmentId) ? (
            <option value={row.environmentId}>{unknown ? 'Checking…' : unlisted ? 'Chosen before' : 'No longer linked'}</option>
          ) : null}
        </select>
      ) : null}
      {orca ? (
        <>
          {orca.servers ? (
            <OrcaMachineSelect
              label={`Where Orca agents start for ${row.repo}`}
              value={row.orcaEnvironment}
              servers={orca.servers}
              unknown={unknown}
              empty="Default"
              local
              disabled={busy}
              onChange={(orcaEnvironment) => void onSave({ provider: row.provider, checkout: row.checkout, orcaEnvironment })}
            />
          ) : null}
          <OrcaAgentSelect
            label={`Which agent Orca starts for ${row.repo}`}
            value={row.orcaAgent}
            agents={orca.agents}
            unknown={unknown}
            empty={`Default (${orcaName(orca.agents, orca.fallback) ?? orcaDefaultLabel(orca.agents)})`}
            disabled={busy}
            onChange={(orcaAgent) => void onSave({ provider: row.provider, checkout: row.checkout, orcaAgent })}
          />
          <span className="agent-folder-actions" />
        </>
      ) : null}
      {!needsCheckout ? null : environmentId ? (
        // Another environment works in its own project for the repository. There is no folder to set from here.
        <>
          {project ? (
            <span className="agent-folder" title={project.folder}>
              <bdi>{project.folder}</bdi>
            </span>
          ) : !row.check ? (
            waiting
          ) : (
            <span
              className="agent-folder"
              data-missing=""
              title="Shown once PR Dash is connected to T3 Code and that environment has a project for this repository."
            >
              {unlisted ? 'Could not check' : `No project found on ${environment?.label ?? 'that environment'}`}
            </span>
          )}
          <span className="agent-folder-actions" />
        </>
      ) : editing ? (
        <form
          className="agent-folder-form"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <input
            className="search"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') cancel()
            }}
            placeholder="Folder for T3 Code, such as ~/code/app"
            aria-label={`Folder T3 Code works in for ${row.repo}`}
            spellCheck={false}
            autoFocus
            disabled={busy}
          />
          <span className="agent-folder-actions">
            <button type="submit" className="text-btn" disabled={busy}>
              Save
            </button>
            <button type="button" className="text-btn" onClick={cancel}>
              Cancel
            </button>
          </span>
        </form>
      ) : (
        <>
          {current ? (
            <span className="agent-folder" data-set={row.checkout ? '' : undefined} title={current}>
              <bdi>{current}</bdi>
            </span>
          ) : !row.check ? (
            waiting
          ) : (
            <span className="agent-folder" data-missing="" title="Add this repository’s folder as a project in T3 Code, or set the folder here.">
              No T3 Code project
            </span>
          )}
          <span className="agent-folder-actions">
            {current || row.check ? (
              <button type="button" className="text-btn" disabled={busy} onClick={() => setEditing(true)}>
                {current ? 'Change' : 'Set folder'}
              </button>
            ) : null}
            {row.checkout && project ? (
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                title={`Back to T3 Code’s project folder, ${project.folder}`}
                onClick={() => void onSave({ provider: row.provider, checkout: null })}
              >
                Reset
              </button>
            ) : null}
          </span>
        </>
      )}
      {needsCheckout && row.check?.checkoutProblem && !editing ? <p className="agent-problem">{row.check.checkoutProblem}</p> : null}
    </div>
  )
}

function orcaName(agents: OrcaChoice[], id: string | null): string | null {
  return id ? (agents.find((agent) => agent.id === id)?.name ?? id) : null
}

/** What following Orca's own default starts, named when Orca has said which agent that is. */
function orcaDefaultLabel(agents: OrcaChoice[]): string {
  const own = agents.find((agent) => agent.default)
  return own ? `Orca's default (${own.name})` : "Orca's default"
}

function OrcaAgentSelect({
  label,
  value,
  agents,
  unknown,
  empty,
  disabled,
  onChange,
}: {
  label: string
  /** The agent chosen here, or null to follow `empty`. */
  value: string | null
  agents: OrcaChoice[]
  /** Orca has not said yet which agents it has. */
  unknown: boolean
  /** What no choice here means. */
  empty: string
  disabled: boolean
  onChange: (agent: string | null) => void
}) {
  return (
    <select className="select" aria-label={label} value={value ?? ''} disabled={disabled} onChange={(event) => onChange(event.target.value || null)}>
      <option value="">{empty}</option>
      {agents.map((agent) => (
        <option key={agent.id} value={agent.id}>
          {agent.name}
        </option>
      ))}
      {value && !agents.some((agent) => agent.id === value) ? <option value={value}>{unknown ? value : `${value} (not installed)`}</option> : null}
    </select>
  )
}

function OrcaMachineSelect({
  label,
  value,
  servers,
  unknown,
  empty,
  local = false,
  disabled,
  onChange,
}: {
  label: string
  /** The server chosen here, `LOCAL_ENVIRONMENT`, or null to follow `empty`. */
  value: string | null
  servers: OrcaServer[]
  /** Orca has not said yet which servers it is paired with. */
  unknown: boolean
  /** What no choice here means. */
  empty: string
  /** Offers this machine as a choice of its own, apart from `empty`. */
  local?: boolean
  disabled: boolean
  onChange: (server: string | null) => void
}) {
  return (
    <select className="select" aria-label={label} value={value ?? ''} disabled={disabled} onChange={(event) => onChange(event.target.value || null)}>
      <option value="">{empty}</option>
      {local ? <option value={LOCAL_ENVIRONMENT}>This machine</option> : null}
      {servers.map((server) => (
        <option key={server.id} value={server.id}>
          {server.reachable ? server.name : `${server.name} (not answering)`}
        </option>
      ))}
      {value && value !== LOCAL_ENVIRONMENT && !servers.some((server) => server.id === value) ? (
        <option value={value}>{unknown ? 'Checking…' : 'No longer paired'}</option>
      ) : null}
    </select>
  )
}
