import { sessionActive, type AgentHealth, type AgentRequest } from '../shared/agents.ts'
import { readTour } from '../shared/tour.ts'
import type { AgentProviderId, AgentSession, PullRequest } from '../shared/types.ts'
import type { AgentTask } from './agent-tasks.ts'

/** Where a provider runs an agent for a repository. Cursor and Inspect ignore it. */
export type AgentTarget = {
  /** The T3 Code environment to run in. Null is this machine, the only one supported so far. */
  environmentId: string | null
  /** The repository's folder in that environment. */
  checkout: string | null
  /** Which of Orca's agents to start. Null is Orca's own default. */
  orcaAgent: string | null
  /** The paired Orca server to run on. Null is this machine. */
  orcaEnvironment: string | null
}

export type AgentStart = {
  pr: PullRequest
  request: AgentRequest
  task: AgentTask
  target: AgentTarget
}

export type AgentProvider = {
  id: AgentProviderId
  health(): Promise<AgentHealth>
  /** Throws `AgentUnavailable` when the provider is not set up or not answering. */
  start(input: AgentStart): Promise<AgentSession>
  /** The session as the provider has it now. Throws `AgentUnavailable` when the provider is not answering. */
  read(session: AgentSession): Promise<AgentSession>
  /** Files the session's thread away as done in the provider's own app, for those that have such a thing. */
  settle?(session: AgentSession): Promise<void>
}

/** The provider could not be used at all, as opposed to refusing or failing this one request. */
export class AgentUnavailable extends Error {
  readonly health: Exclude<AgentHealth, { state: 'ready' }>

  constructor(state: 'unconfigured' | 'unreachable', detail: string) {
    super(detail)
    this.name = 'AgentUnavailable'
    this.health = { state, detail }
  }
}

/** The provider answered and said no, as it does over a usage limit. Nothing was started. */
export class AgentRefused extends Error {
  /** The provider's own code for why, when it gives one. */
  readonly code: string | null

  constructor(message: string, code: string | null = null) {
    super(message)
    this.name = 'AgentRefused'
    this.code = code
  }
}

/** The fields every new session starts with. */
export function newSession(
  provider: AgentProviderId,
  input: Pick<AgentSession, 'agentId' | 'runId' | 'kind' | 'prompt' | 'status'> & Partial<Pick<AgentSession, 'environmentId' | 'url'>>,
): AgentSession {
  const now = new Date().toISOString()
  return {
    provider,
    agentId: input.agentId,
    runId: input.runId,
    kind: input.kind,
    prompt: input.prompt,
    status: input.status,
    result: null,
    branch: null,
    environmentId: input.environmentId ?? null,
    url: input.url ?? null,
    unreachableSince: null,
    createdAt: now,
    updatedAt: now,
  }
}

/** How long after a session last changed its thread may still be continued and seen here. */
const CONTINUED_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Reads every active session again. A provider that does not answer leaves the
 * session as it was and marks when it stopped answering, so a session is never
 * called failed because its provider was out of reach.
 *
 * A session that ended is read too while it is recent, because its thread can be
 * continued from the provider's own app. It is saved only when the read differs,
 * so `updatedAt` stays the time it last changed and it ages out of these reads.
 */
export async function refreshSessions(
  providers: Record<AgentProviderId, AgentProvider>,
  sessions: { prKey: string; session: AgentSession }[],
  save: (prKey: string, session: AgentSession) => void,
  now = Date.now(),
): Promise<void> {
  const due = sessions.filter(
    ({ session }) => sessionActive(session.status) || (session.status !== 'expired' && now - Date.parse(session.updatedAt) < CONTINUED_MS),
  )
  await Promise.all(
    due.map(async ({ prKey, session }) => {
      const ended = !sessionActive(session.status)
      try {
        const next = await providers[session.provider].read(session)
        if (ended && same(session, next)) {
          // Settling or archiving it in the provider's app is not news, so it keeps when it last changed.
          if (!sameOrganized(session.organized, next.organized)) save(prKey, { ...session, organized: next.organized ?? null })
          return
        }
        const done = !ended && tourWritten(next) ? await settled(providers[session.provider], next) : next
        save(prKey, { ...done, unreachableSince: null })
      } catch (error) {
        // What an ended session last said still stands when its provider is out of reach.
        if (!ended && error instanceof AgentUnavailable && !session.unreachableSince) {
          save(prKey, { ...session, unreachableSince: new Date().toISOString() })
        }
        // Anything else keeps the last status. The next refresh tries again.
      }
    }),
  )
}

/** A code tour that has just been written. Its thread has nothing more to do, so it need not wait in the provider's app. */
function tourWritten(session: AgentSession): boolean {
  return session.kind === 'tour' && session.status === 'finished' && readTour(session.result) !== null
}

/** The session with its thread settled, or as it was when the provider cannot settle it. */
async function settled(provider: AgentProvider, session: AgentSession): Promise<AgentSession> {
  if (!provider.settle) return session
  try {
    await provider.settle(session)
  } catch {
    return session
  }
  return { ...session, organized: { snoozed: false, archived: false, ...session.organized, settled: true } }
}

function same(before: AgentSession, after: AgentSession): boolean {
  return (
    before.status === after.status &&
    before.runId === after.runId &&
    before.result === after.result &&
    before.branch === after.branch &&
    before.url === after.url
  )
}

function sameOrganized(before: AgentSession['organized'], after: AgentSession['organized']): boolean {
  return (
    (before?.settled ?? false) === (after?.settled ?? false) &&
    (before?.snoozed ?? false) === (after?.snoozed ?? false) &&
    (before?.archived ?? false) === (after?.archived ?? false)
  )
}
