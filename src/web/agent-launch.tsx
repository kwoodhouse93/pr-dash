import { createContext, useContext, useState, type ReactNode } from 'react'
import {
  againProvider,
  agentKindLabel,
  agentWork,
  DEFAULT_ROUTING,
  forkAgentNote,
  isAgentProvider,
  isCloudProvider,
  providerFor,
  providerLabel,
  sessionLinks,
  startingTabUrl,
  t3ThreadUrl,
  type AgentRequest,
} from '../shared/agents.ts'
import { onDesktopEvent } from '../shared/desktop-events.ts'
import { pullKeyRepo } from '../shared/repos.ts'
import type { AgentProviderId, AgentRouting, AgentSession } from '../shared/types.ts'
import { paintAgentLoading } from './agent-loading.ts'
import { inSight, onSight, railStays } from './desktop-window.ts'
import { flyParcel, markCaught, type Box } from './flight.ts'
import { AGENTS_BUTTON, pressBox, sendOff } from './send-off.ts'
import { landed, whoosh } from './sounds.ts'
import { toastError, toastSuccess } from './toasts.tsx'

/** `provider` starts this one agent somewhere other than the repository's usual place. */
export type StartAgent = (key: string, request: AgentRequest, provider?: AgentProviderId) => Promise<{ url: string | null; environmentId?: string | null }>

type Agents = { start: StartAgent; routing: AgentRouting; t3Origin: string | null }

const AgentContext = createContext<Agents>({
  start: () => Promise.reject(new Error('Agents are not available here.')),
  routing: DEFAULT_ROUTING,
  t3Origin: null,
})

export function AgentProvider({
  start,
  routing = DEFAULT_ROUTING,
  t3Origin = null,
  children,
}: {
  start: StartAgent
  routing?: AgentRouting
  /** The T3 Code this browser is paired with. With it, a T3 Code thread opens in a tab. */
  t3Origin?: string | null
  children: ReactNode
}) {
  return <AgentContext.Provider value={{ start, routing, t3Origin }}>{children}</AgentContext.Provider>
}

/** Where a session opens from this browser. */
export function useSessionLinks(
  session: Pick<AgentSession, 'provider' | 'agentId' | 'url'> & Partial<Pick<AgentSession, 'environmentId'>>,
): ReturnType<typeof sessionLinks> {
  return sessionLinks(session, useContext(AgentContext).t3Origin)
}

/** The name of whatever starts agents for a pull request's repository: Cursor, T3 Code. */
export function useAgentName(repo: string | null): string {
  return providerLabel(providerFor(useContext(AgentContext).routing, repo))
}

/** The provider a failed run of this repository is tried again with. */
export function useAgainProvider(repo: string, failed: AgentProviderId): AgentProviderId {
  return againProvider(useContext(AgentContext).routing, repo, failed)
}

export function launchTag(key: string, request: AgentRequest): string {
  return `${key}:${request.kind}`
}

/**
 * Shows the task leaving for the agents button. `away` says a tab took the reader elsewhere, so there is
 * nobody to show it to: the button is marked when they come back instead.
 */
function sendOffToAgents(from: Box | null, label: string, away: boolean) {
  if (!away) return void sendOff(AGENTS_BUTTON, from, label)
  // The new tab is in front by the time this page is next seen.
  const onBack = () => {
    if (!inSight()) return
    stop()
    markCaught(document.querySelector(AGENTS_BUTTON))
  }
  const stop = onSight(onBack)
}

/**
 * In a desktop app installed before the rail stayed beside its tabs, the agents are listed in the window's strip and sidebar, which is another page under
 * this one. The window says where there the task lands, in this page's measure, and when to start, and
 * this page plays its part of the flight: the folding, and the way to its own edge.
 */
function sendOffToWindow(from: Box | null, label: string) {
  if (!from) return
  const stopListening = onDesktopEvent(window, 'pr-dash:flight', (detail) => {
    stop()
    const { to, at } = (detail ?? {}) as { to?: Box | null; at?: number }
    // The sound is this page's to make. The window's own page only draws.
    void flyParcel({ layer: document.body, from, label, to: () => to ?? null, at: typeof at === 'number' ? at : undefined, onTakeoff: whoosh }).then(
      (arrived) => {
        if (arrived) landed()
      },
    )
  })
  const stop = () => {
    window.clearTimeout(timer)
    stopListening()
  }
  // The window answers at once. One that never does is not left to take a later flight for this one.
  const timer = window.setTimeout(stop, 2000)
}

type LaunchOptions = {
  /** Starts it with this provider rather than the repository's. */
  provider?: AgentProviderId
  /** Its result is shown on the page it was started from, so no tab is opened to follow it. */
  stay?: boolean
}

type AgentLaunch = {
  /** Resolves true once the agent has started. For a cloud agent, that is once its tab is showing the session. */
  launch: (pr: { key: string }, request: AgentRequest, options?: LaunchOptions) => Promise<boolean>
  pending: string | null
  error: string | null
}

export function useAgentLaunch(): AgentLaunch {
  const { start, routing, t3Origin } = useContext(AgentContext)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function launch(pr: { key: string; number?: number; fromFork?: boolean }, request: AgentRequest, options: LaunchOptions = {}): Promise<boolean> {
    const { stay = false } = options
    const usual = providerFor(routing, pullKeyRepo(pr.key))
    const provider = options.provider ?? usual
    const override = provider === usual ? undefined : provider
    const name = providerLabel(provider)
    if (pr.fromFork && pr.number != null) {
      const message = forkAgentNote(pr.number)
      setError(message)
      toastError(message, { heading: `Could not start ${name}` })
      return false
    }
    setError(null)
    setPending(launchTag(pr.key, request))
    // Open during the click so the browser allows the tab. Paint the loading
    // page before any await, while this document can still write to it. Leave
    // opener set until the session URL is assigned; clearing it first keeps
    // this tab and opens the session in a second one.
    // A T3 Code thread has a page to open only when this browser is paired with T3 Code.
    // Otherwise it is followed from the Agents column.
    const opensTab = !stay && (isCloudProvider(provider) || t3Origin !== null)
    // The desktop app reads from the tab's address which pull request the agent is for, and lists the tab with its agents from the start.
    const desktop = (window as { prDashDesktop?: unknown }).prDashDesktop === true
    const from = pressBox()
    const agent = opensTab ? window.open(desktop ? startingTabUrl(pr.key, request, from) : '', '_blank') : null
    // An older desktop app lists the agents itself, and the task flies there. Otherwise it flies to Agents on the rail,
    // which the desktop app's new tab opens behind.
    if (desktop && agent && !railStays()) sendOffToWindow(from, agentKindLabel(request.kind))
    else sendOffToAgents(from, agentKindLabel(request.kind), agent !== null && !desktop)
    if (agent && isCloudProvider(provider)) {
      try {
        paintAgentLoading(agent, provider, agentWork(request.kind, provider))
      } catch {
        // The tab still redirects when the session URL is ready.
      }
    }
    try {
      const result = await start(pr.key, request, override)
      // A thread on another environment has no page in the T3 Code this browser is paired with.
      const url = provider !== 't3' ? result.url : result.environmentId ? null : t3ThreadUrl(t3Origin, result.url)
      if (!opensTab || !url) {
        agent?.close()
        toastSuccess(stay ? `Started in ${name}.` : `Started in ${name}. Follow it in the Agents column.`)
        return true
      }
      if (!agent) {
        setError(`${name} started, but the new tab was blocked. Open the session from the Agents column.`)
        return false
      }
      agent.location.replace(url)
      try {
        agent.opener = null
      } catch {
        // Navigation can make the tab cross-origin before this runs.
      }
      return true
    } catch (caught) {
      agent?.close()
      const message = caught instanceof Error ? caught.message : `Could not start ${name}.`
      setError(message)
      // The provider is not set up or not answering. Another one is offered, never used
      // unasked: it can cost money and run somewhere else. The button is a click of its
      // own, so that provider's tab is allowed to open.
      const fallback = (caught as { body?: { fallback?: unknown } }).body?.fallback
      const other = !override && isAgentProvider(fallback) ? fallback : null
      // Starting again is always offered, since a failure can be brief. Another provider is offered too when one is ready.
      toastError(message, {
        heading: `Could not start ${name}`,
        onRetry: () => void launch(pr, request, options),
        alsoOffer: other
          ? { label: `Use ${providerLabel(other)} instead`, onClick: () => void launch(pr, request, { ...options, provider: other }) }
          : undefined,
      })
      return false
    } finally {
      setPending(null)
    }
  }

  return { launch, pending, error }
}
