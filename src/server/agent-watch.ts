import { sessionActive } from '../shared/agents.ts'
import { pullKeyRepo } from '../shared/repos.ts'
import type { AgentProviderId } from '../shared/types.ts'
import { refreshSessions, type AgentProvider } from './agent-provider.ts'
import type { DashboardDb } from './db.ts'

/** How often running agents are read again, apart from the full sync. */
export const ACTIVE_AGENT_MS = 5_000

type Providers = Record<AgentProviderId, AgentProvider>

let checking: Promise<void> | null = null

/**
 * Reads agent sessions on the selected repositories again: every recent one, or with `activeOnly` just
 * those still running. Checks take turns, so two never read and save the same session at once, which
 * could let an older read land after a newer one.
 */
export async function checkAgents(db: DashboardDb, providers: Providers, activeOnly = false): Promise<void> {
  while (checking) await checking
  const run = (async () => {
    const selected = new Set(db.watchedRepos())
    const sessions = db.agentSessions().filter(({ prKey, session }) => {
      const repo = pullKeyRepo(prKey)
      return repo != null && selected.has(repo) && (!activeOnly || sessionActive(session.status))
    })
    if (sessions.length === 0) return
    await refreshSessions(providers, sessions, (prKey, session) => db.saveAgentSession(prKey, session))
  })()
  const turn = run.catch(() => undefined)
  checking = turn
  try {
    await run
  } finally {
    // A check that was waiting may already have taken its turn.
    if (checking === turn) checking = null
  }
}

/**
 * Reads running agents every few seconds, so a finished one shows here soon after it finishes,
 * not at the end of the next GitHub sync. A tick is skipped while another check is still going.
 */
export function startAgentWatch(db: DashboardDb, providers: Providers, everyMs = ACTIVE_AGENT_MS): () => void {
  const timer = setInterval(() => {
    if (checking) return
    void checkAgents(db, providers, true).catch(() => undefined)
  }, everyMs)
  return () => clearInterval(timer)
}
