import { sessionActive, sessionNote } from '../shared/agents.ts'
import type { AgentThread } from '../shared/agent-threads.ts'
import { pullOf } from '../shared/repos.ts'
import type { AgentSession, AgentSessionStatus } from '../shared/types.ts'
import { activityNote, toolDoing, withActivity } from './agent-activity.ts'
import { AgentRefused, AgentUnavailable, newSession, type AgentProvider, type AgentStart } from './agent-provider.ts'
import { createCloudTokens } from './cloud-tokens.ts'
import { requestSignal } from './request-signal.ts'

const INSPECT = 'https://app.inspect.com'
const INSPECT_API = `${INSPECT}/api/v2`

type InspectErrorBody = { message?: string; code?: string }

export type InspectSession = {
  id: string
  status: 'pending' | 'running' | 'finished' | 'failed'
  /** Whether its latest run was stopped before it completed. */
  interrupted?: boolean | null
  /** When it was archived. */
  deleted_at?: string | null
}

type InspectPart =
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'tool_call'; name: string; status: 'running' | 'completed' | 'error'; input?: Record<string, unknown> }

export type InspectMessage = {
  role: 'user' | 'assistant'
  id: string
  parts: InspectPart[]
  created_at?: string
  /** Written by Inspect, not by the user it is from. */
  synthetic?: boolean
}

type InspectRepository = { id: string; name?: string; organization?: string; remote?: string }

const NO_KEY = 'Set INSPECT_API_KEY on the server to start Inspect agents.'
const BAD_KEY = 'Inspect turned down INSPECT_API_KEY. Inspect revokes a personal key that goes unused for 21 days, so it may need a new one.'

export const inspectProvider: AgentProvider = {
  id: 'inspect',
  // Asked of Inspect, not only whether a key is set, because a key can be revoked without anyone here doing it.
  async health() {
    try {
      await inspectRepositories()
      return { state: 'ready', detail: null }
    } catch (error) {
      if (error instanceof AgentUnavailable) return error.health
      throw error
    }
  },
  start: startInspectAgent,
  read: readInspectSession,
}

async function startInspectAgent({ pr, request, task }: AgentStart): Promise<AgentSession> {
  const repository = repositoryFor(await inspectRepositories(), pr.repo)
  if (!repository) throw new AgentUnavailable('unconfigured', `Inspect does not have ${pr.repo}. Add it under Repositories in Inspect's settings.`)
  const { data } = await inspect<{ data: InspectSession }>('/sessions', {
    environment: repository.id,
    title: task.name,
    prompt: task.prompt,
    branch: pr.headRef,
    base_branch: pr.baseRef,
    // Archiving a session in Inspect closes the pull requests attached to it, and Inspect goes on fixing an attached
    // one's failing checks by itself. Neither was asked for, so the session gets the branch alone.
    attach_pull_request: false,
    settings: { ci_failures_enabled: false },
  })
  return newSession('inspect', {
    agentId: data.id,
    runId: data.id,
    kind: request.kind,
    prompt: sessionNote(request),
    status: inspectStatus(data),
    url: sessionPage(data.id),
  })
}

const sessionPage = (id: string) => `${INSPECT}/sessions/${encodeURIComponent(id)}`

type ListedSession = InspectSession & {
  title?: string | null
  created_at: string
  finished_at?: string | null
  /** In US dollars. */
  total_cost?: number | null
  pull_requests?: { url?: string; merged_at?: string | null }[]
}

type UsedSession = {
  model?: { id?: string } | null
  /** What came from the cache or was put in it is counted in this too. */
  total_input_tokens?: number | null
  total_output_tokens?: number | null
  total_cache_read_tokens?: number | null
  total_cache_write_tokens?: number | null
}

/** Inspect leaves tokens out of its list, so each session is asked for its own. */
const tokens = createCloudTokens(async (id) => {
  const { data } = await inspect<{ data: UsedSession }>(`/sessions/${encodeURIComponent(id)}`)
  const cacheRead = data.total_cache_read_tokens ?? 0
  const cacheWrite = data.total_cache_write_tokens ?? 0
  const input = Math.max(0, (data.total_input_tokens ?? 0) - cacheRead - cacheWrite)
  return { model: data.model?.id ?? '', input, cacheRead, cacheWrite, output: data.total_output_tokens ?? 0 }
})

/** The user's own sessions that are going or ended since `since`, of the newest hundred. Inspect leaves out archived ones. */
export async function recentInspectSessions(since: number): Promise<AgentThread[]> {
  const { data } = await inspect<{ data: ListedSession[] }>('/sessions?limit=100')
  const listed = data.flatMap((found) => {
    const status = inspectStatus(found)
    const ended = !sessionActive(status)
    const endedAt = Date.parse(found.finished_at ?? found.created_at)
    if (ended && endedAt < since) return []
    return [
      {
        provider: 'inspect',
        threadId: found.id,
        place: 'Cloud',
        environmentId: null,
        title: found.title || 'Inspect session',
        status,
        pulls: (found.pull_requests ?? []).flatMap((pull) => (pull.merged_at ? [] : (pullOf(pull.url) ?? []))),
        url: sessionPage(found.id),
        createdAt: found.created_at,
        tookMs: ended && found.finished_at ? endedAt - Date.parse(found.created_at) : null,
        costUsd: found.total_cost ?? null,
      } satisfies AgentThread,
    ]
  })
  tokens.keep(listed.map(({ threadId }) => threadId))
  const endedAt = ({ createdAt, tookMs }: AgentThread) => (tookMs === null ? null : Date.parse(createdAt) + tookMs)
  return Promise.all(listed.map(async (thread) => ({ ...thread, tokens: await tokens.of(thread.threadId, endedAt(thread)) })))
}

async function readInspectSession(session: AgentSession): Promise<AgentSession> {
  const path = `/sessions/${encodeURIComponent(session.agentId)}`
  try {
    const { data } = await inspect<{ data: InspectSession }>(path)
    // The newest turn alone: what was asked last, and everything the agent has said and done since.
    const { data: turn } = await inspect<{ data: InspectMessage[] }>(`${path}/messages?limit=1`)
    return inspectSession(session, data, turn)
  } catch (error) {
    if (error instanceof AgentRefused && error.code === 'session_not_found') {
      return withActivity({ ...session, status: 'expired', updatedAt: new Date().toISOString() }, null)
    }
    throw error
  }
}

/** The session as Inspect has it now. Its branch is left out, as Inspect names the one it is on whether or not it has pushed to it. */
export function inspectSession(session: AgentSession, found: InspectSession, turn: InspectMessage[], now = new Date().toISOString()): AgentSession {
  const parts = turn.filter((message) => message.role === 'assistant').flatMap((message) => message.parts)
  const status = inspectStatus(found)
  const ended = status !== 'creating' && status !== 'running'
  const next: AgentSession = {
    ...session,
    runId: turn.filter((message) => message.role === 'user').at(-1)?.id ?? session.runId,
    status,
    result: (ended ? inspectReply(parts) : null) ?? session.result,
    organized: { settled: false, snoozed: false, archived: Boolean(found.deleted_at) },
    updatedAt: now,
  }
  return withActivity(next, inspectActivity(parts))
}

export function inspectStatus(found: InspectSession): AgentSessionStatus {
  switch (found.status) {
    case 'pending':
      return 'creating'
    case 'failed':
      return 'failed'
    case 'finished':
      return found.interrupted ? 'cancelled' : 'finished'
    default:
      return 'running'
  }
}

/** What the agent said once its work was done: everything after its last tool call, or the last thing it said when it ended on one. */
function inspectReply(parts: InspectPart[]): string | null {
  const said = (list: InspectPart[]) => list.flatMap((part) => (part.type === 'text' && part.text.trim() ? part.text.trim() : []))
  const closing = said(parts.slice(parts.map((part) => part.type).lastIndexOf('tool_call') + 1))
  return closing.join('\n\n') || said(parts).at(-1) || null
}

/** A tool call's input, by name, where it is text. */
export const toolInput = (part: Extract<InspectPart, { type: 'tool_call' }>) => (name: string) => {
  const value = part.input?.[name]
  return typeof value === 'string' ? value : null
}

/** The newest note, and the newest thing done since. */
function inspectActivity(parts: InspectPart[]) {
  let doing: string | null = null
  for (const part of [...parts].reverse()) {
    if (part.type === 'tool_call') {
      doing ??= toolDoing(part.name, toolInput(part))
    } else if (part.type === 'text') {
      const note = activityNote(part.text)
      if (note) return { note, doing }
    }
  }
  return { note: null, doing }
}

/** Inspect has its own id for each repository, which need not be its name on GitHub. */
export function repositoryFor(repositories: InspectRepository[], repo: string): InspectRepository | null {
  const wanted = repo.toLowerCase()
  const on = repositories.filter((item) => !item.remote || item.remote === 'github')
  return on.find((item) => item.name?.toLowerCase() === wanted) ?? on.find((item) => `${item.organization}/${item.id}`.toLowerCase() === wanted) ?? null
}

async function inspectRepositories(): Promise<InspectRepository[]> {
  return (await inspect<{ data: InspectRepository[] }>('/repositories')).data
}

/** Asks Inspect's API, with a POST when there is something to send. Throws `AgentUnavailable` when the key is no good or nothing answers. */
export async function inspect<T>(path: string, payload?: unknown, method = payload ? 'POST' : 'GET'): Promise<T> {
  const apiKey = process.env.INSPECT_API_KEY
  if (!apiKey) throw new AgentUnavailable('unconfigured', NO_KEY)
  let response: Response
  let text: string
  try {
    response = await fetch(`${INSPECT_API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: requestSignal(method === 'POST' ? 60_000 : 20_000),
    })
    text = await response.text()
  } catch (error) {
    // A cancelled refresh, not a silent Inspect.
    if (error instanceof Error && error.name === 'AbortError') throw error
    throw new AgentUnavailable('unreachable', `Could not reach Inspect: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (response.status === 401) throw new AgentUnavailable('unconfigured', BAD_KEY)
  const body = parsed(text)
  if (response.ok && body) return body as T
  const { message, code } = (body ?? {}) as InspectErrorBody
  const said = message ? `Inspect ${response.status}: ${message.slice(0, 300)}` : `Inspect request failed (${response.status}).`
  if (response.ok || response.status >= 500) throw new AgentUnavailable('unreachable', said)
  throw new AgentRefused(said, code ?? null)
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
