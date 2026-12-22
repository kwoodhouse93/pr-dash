import type { AgentThread } from '../shared/agent-threads.ts'
import { sessionActive, sessionNote } from '../shared/agents.ts'
import { cursorLinks, cursorPushedBranch, cursorSessionStatus } from '../shared/cursor.ts'
import { pullOf } from '../shared/repos.ts'
import type { AgentSession } from '../shared/types.ts'
import { activityNote, withActivity } from './agent-activity.ts'
import { AgentRefused, AgentUnavailable, newSession, type AgentProvider, type AgentStart } from './agent-provider.ts'
import { createCloudTokens } from './cloud-tokens.ts'
import { requestSignal } from './request-signal.ts'

export const CURSOR_API = 'https://api.cursor.com/v1/agents'
const CURSOR_CONVERSATION = 'https://api.cursor.com/v0/agents'

type CursorErrorBody = { message?: string; error?: { message?: string; code?: string } | string }

type CursorCreateResponse = CursorErrorBody & {
  agent?: { id?: string; latestRunId?: string }
  run?: { id?: string; status?: string }
  id?: string
}

export type CursorAgentResponse = CursorErrorBody & {
  latestRunId?: string
}

export type CursorRunResponse = CursorErrorBody & {
  id?: string
  status?: string
  result?: string
  createdAt?: string
  /** Once it has ended. */
  durationMs?: number
  git?: { branches?: { branch?: string | null; prUrl?: string | null }[] }
}

const NO_KEY = 'Set CURSOR_API_KEY on the server to start Grok Build agents.'

export const cursorProvider: AgentProvider = {
  id: 'cursor',
  async health() {
    return process.env.CURSOR_API_KEY ? { state: 'ready', detail: null } : { state: 'unconfigured', detail: NO_KEY }
  },
  start: startCursorAgent,
  read: (session) => reaching(() => readCursorSession(cursorKey(), session)),
}

async function startCursorAgent({ pr, request, task }: AgentStart): Promise<AgentSession> {
  const apiKey = cursorKey()
  const body = await reaching(() =>
    cursorPost<CursorCreateResponse>(apiKey, CURSOR_API, {
      name: task.name,
      prompt: { text: task.prompt },
      repos: [{ url: `https://github.com/${pr.repo}`, prUrl: pr.url }],
      workOnCurrentBranch: true,
      autoCreatePR: false,
    }),
  )
  const agentId = body.agent?.id ?? body.id
  const runId = body.run?.id ?? body.agent?.latestRunId
  if (!agentId || !runId) throw new Error('Grok Build started without returning an agent link.')
  return newSession('cursor', {
    agentId,
    runId,
    kind: request.kind,
    prompt: sessionNote(request),
    status: cursorSessionStatus(body.run?.status),
    url: cursorLinks(agentId).webUrl,
  })
}

async function readCursorSession(apiKey: string, session: AgentSession): Promise<AgentSession> {
  const agent = await cursorGet<CursorAgentResponse>(apiKey, `${CURSOR_API}/${encodeURIComponent(session.agentId)}`)
  const runId = agent.latestRunId || session.runId
  const run = await cursorGet<CursorRunResponse>(apiKey, `${CURSOR_API}/${encodeURIComponent(session.agentId)}/runs/${encodeURIComponent(runId)}`)
  const next: AgentSession = {
    ...session,
    runId: run.id || runId,
    status: cursorSessionStatus(run.status),
    result: run.result ?? session.result,
    branch: cursorPushedBranch(run.git) ?? session.branch,
    updatedAt: new Date().toISOString(),
  }
  if (next.status !== 'running' && next.status !== 'creating') return withActivity(next, null)
  const note = await cursorNote(apiKey, session.agentId).catch(() => session.activity?.note ?? null)
  return withActivity(next, { note, doing: null })
}

type ListedAgent = { id: string; name?: string; status?: string; url?: string; createdAt: string; updatedAt: string; latestRunId?: string }

type CursorUsage = CursorErrorBody & { totalUsage?: { inputTokens?: number; outputTokens?: number; cacheWriteTokens?: number; cacheReadTokens?: number } }

/** Every run of an agent together, with its subagents'. Grok Build does not say which model it was. */
const tokens = createCloudTokens(async (id) => {
  const { totalUsage } = await cursorGet<CursorUsage>(cursorKey(), `${CURSOR_API}/${encodeURIComponent(id)}/usage`)
  if (!totalUsage) return null
  const { inputTokens = 0, outputTokens = 0, cacheWriteTokens = 0, cacheReadTokens = 0 } = totalUsage
  return { model: '', input: inputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens, output: outputTokens }
})

/** The last run read of each agent, by agent, with when the agent had changed by then. One that has ended is not read again until the agent changes. */
const lastRuns = new Map<string, { updatedAt: string; run: CursorRunResponse }>()

/**
 * The user's own agents that are going or whose latest run ended since `since`. The list says neither how a run went
 * nor when, and an agent's `updatedAt` moves without it running, so the latest run of each one changed since is read.
 */
export function recentCursorAgents(since: number): Promise<AgentThread[]> {
  return reaching(async () => {
    const apiKey = cursorKey()
    const { items = [] } = await cursorGet<CursorErrorBody & { items?: ListedAgent[] }>(apiKey, `${CURSOR_API}?limit=50&includeArchived=false`)
    const changed = items.filter((agent) => agent.latestRunId && (agent.status === 'ACTIVE' || Date.parse(agent.updatedAt) >= since))
    tokens.keep(changed.map((agent) => agent.id))
    for (const id of lastRuns.keys()) if (!changed.some((agent) => agent.id === id)) lastRuns.delete(id)
    const found = await Promise.all(
      changed.map(async (agent): Promise<AgentThread[]> => {
        const kept = lastRuns.get(agent.id)
        const current = kept?.updatedAt === agent.updatedAt && kept.run.id === agent.latestRunId && !sessionActive(cursorSessionStatus(kept.run.status))
        const run = current
          ? kept.run
          : await cursorGet<CursorRunResponse>(apiKey, `${CURSOR_API}/${encodeURIComponent(agent.id)}/runs/${encodeURIComponent(agent.latestRunId!)}`)
        lastRuns.set(agent.id, { updatedAt: agent.updatedAt, run })
        const status = cursorSessionStatus(run.status)
        const createdAt = run.createdAt ?? agent.createdAt
        const endedAt = sessionActive(status) ? null : Date.parse(createdAt) + (run.durationMs ?? 0)
        if (endedAt !== null && endedAt < since) return []
        return [
          {
            provider: 'cursor',
            threadId: agent.id,
            place: 'Cloud',
            environmentId: null,
            title: agent.name || 'Grok Build agent',
            status,
            pulls: (run.git?.branches ?? []).flatMap((branch) => pullOf(branch.prUrl) ?? []),
            url: agent.url ?? cursorLinks(agent.id).webUrl,
            createdAt,
            tookMs: sessionActive(status) ? null : (run.durationMs ?? null),
            costUsd: null,
            tokens: await tokens.of(agent.id, endedAt),
          },
        ]
      }),
    )
    return found.flat()
  })
}

export type CursorMessage = { id?: string; type?: string; text?: string }

/** Everything said in every run of an agent, oldest first. */
export async function cursorMessages(apiKey: string, agentId: string): Promise<CursorMessage[]> {
  const { messages = [] } = await cursorGet<{ messages?: CursorMessage[] }>(apiKey, `${CURSOR_CONVERSATION}/${encodeURIComponent(agentId)}/conversation`)
  return messages
}

/**
 * The agent's newest note in this run. Version 1 of Cursor's API has no way to read what an agent said but a stream
 * of everything it did, far too much to read every few seconds, so this asks version 0. It shows what the agent
 * said, not what it ran, and holds every run, so only what came after the newest prompt counts.
 */
async function cursorNote(apiKey: string, agentId: string): Promise<string | null> {
  for (const message of (await cursorMessages(apiKey, agentId)).reverse()) {
    if (message.type === 'user_message') return null
    if (message.type === 'assistant_message') {
      const note = activityNote(message.text)
      if (note) return note
    }
  }
  return null
}

/** A request Cursor never answered means Cursor is out of reach, not that the request was wrong. */
export async function reaching<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof AgentRefused || error instanceof AgentUnavailable) throw error
    // A cancelled refresh, not a silent Cursor.
    if (error instanceof Error && error.name === 'AbortError') throw error
    throw new AgentUnavailable('unreachable', `Could not reach Grok Build: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function cursorKey(): string {
  const apiKey = process.env.CURSOR_API_KEY
  if (!apiKey) throw new AgentUnavailable('unconfigured', NO_KEY)
  return apiKey
}

export async function cursorPost<T>(apiKey: string, url: string, payload?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: requestSignal(60_000),
  })
  return readCursor<T>(response)
}

export async function cursorGet<T>(apiKey: string, url: string): Promise<T> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: requestSignal(20_000),
  })
  return readCursor<T>(response)
}

async function readCursor<T>(response: Response): Promise<T> {
  const text = await response.text()
  const body = parseResponse(text)
  if (response.status >= 500) throw new AgentUnavailable('unreachable', cursorError(response.status, body))
  if (!response.ok) throw new AgentRefused(cursorError(response.status, body), (typeof body.error === 'object' && body.error?.code) || null)
  return body as T
}

function parseResponse(text: string): CursorErrorBody {
  try {
    return JSON.parse(text) as CursorErrorBody
  } catch {
    return {}
  }
}

function cursorError(status: number, body: CursorErrorBody): string {
  const detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? body.message)
  return detail ? `Grok Build ${status}: ${detail.slice(0, 300)}` : `Grok Build request failed (${status}).`
}
