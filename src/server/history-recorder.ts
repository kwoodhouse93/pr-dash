import { type AgentThread, type AgentThreads, sessionKey } from '../shared/agent-threads.ts'
import { isCloudProvider, sessionActive, sessionTitle } from '../shared/agents.ts'
import type { MachineHistory, MachineListing, MachineTick } from '../shared/machine-list.ts'
import type { AgentSession, PullRequest } from '../shared/types.ts'
import { type History, type MachineMinute, MINUTE_MS, type SessionMoment } from './history.ts'

/** What the recorder looks at, all of which the dashboard already has. */
export type Now = {
  machines: MachineListing[]
  ticks: MachineTick[]
  readings: MachineHistory[]
  threads: AgentThreads
  pulls: PullRequest[]
}

/** How long after asking what is going its answer is read. T3 Code is asked in the background, and answers in a second or two. */
export const ANSWER_MS = 10_000
/** How far into each minute it looks, by when the readings of the minute before are in. */
export const BEAT_AT_MS = 5000
const TIDY_MS = 60 * MINUTE_MS
/** The cloud providers are asked less often than the machines, since they say themselves how long a session took. */
export const CLOUD_EVERY = 5
/** A session of PR Dash's own that ended is written down for this long after, so that one between two looks is not missed. */
const ENDED_MS = 24 * 60 * MINUTE_MS

const DOING = { creating: 'working', running: 'working', waiting: 'waiting', paused: 'idle' } as const
const doingOf = (status: string): SessionMoment['doing'] => DOING[status as keyof typeof DOING] ?? null

/** Every session there is, once each: the ones PR Dash started, and the ones its providers and stations list. */
export function sessionsNow({ machines, ticks, threads, pulls }: Now, at: number): SessionMoment[] {
  const lines = new Map(ticks.flatMap((tick) => (tick.sessions ?? []).flatMap((line) => (line.id ? [[line.id, { machine: tick.id, line }] as const] : []))))
  const found = new Map<string, SessionMoment>()
  const add = (session: Omit<SessionMoment, 'machine' | 'memoryBytes' | 'cpu'>, place: string | null) => {
    const on = lines.get(session.key)
    const machine = on?.machine ?? machines.find((item) => item.name === place)?.id ?? place
    found.set(session.key, { ...session, machine, memoryBytes: on?.line.memoryBytes ?? null, cpu: on?.line.cpu ?? null })
  }
  const listed = new Map(threads.threads.map((thread) => [sessionKey(thread.provider, thread.environmentId, thread.threadId), thread]))

  for (const pr of pulls) {
    for (const session of pr.agentSessions ?? []) {
      const key = sessionKey(session.provider, session.environmentId, session.agentId)
      if (found.has(key)) continue
      if (!sessionActive(session.status) && at - Date.parse(session.updatedAt) > ENDED_MS) continue
      add(ownMoment(key, session, pr, listed.get(key)), cloudless(session.provider, listed.get(key)?.place ?? null))
    }
  }
  for (const [key, thread] of listed) {
    if (found.has(key)) continue
    const cloud = thread.provider !== 'claude' && thread.provider !== 'codex' && isCloudProvider(thread.provider)
    const pull = thread.pulls[0] ?? null
    add(
      {
        key,
        source: thread.provider,
        title: thread.title,
        repo: pull?.repo ?? null,
        number: pull?.number ?? null,
        doing: cloud ? null : doingOf(thread.status),
        status: thread.status,
        startedAt: Date.parse(thread.createdAt),
        tookMs: thread.tookMs,
        reportedCostUsd: thread.costUsd,
        tokens: thread.tokens ?? null,
      },
      cloud ? null : thread.place,
    )
  }
  return [...found.values()].filter((session) => Number.isFinite(session.startedAt))
}

const cloudless = (provider: AgentSession['provider'], place: string | null) => (isCloudProvider(provider) ? null : place)

function ownMoment(
  key: string,
  session: AgentSession,
  pr: PullRequest,
  thread: AgentThread | undefined,
): Omit<SessionMoment, 'machine' | 'memoryBytes' | 'cpu'> {
  const over = !sessionActive(session.status)
  const cloud = isCloudProvider(session.provider)
  // T3 Code tells one between turns from one waiting for an answer, which the session does not.
  const status = !over && thread?.status === 'paused' ? 'paused' : session.status
  return {
    key,
    source: session.provider,
    title: sessionTitle(session),
    repo: pr.repo,
    number: pr.number,
    doing: cloud ? null : doingOf(status),
    status,
    startedAt: Date.parse(session.createdAt),
    tookMs: thread?.tookMs ?? (over && cloud ? Math.max(0, Date.parse(session.updatedAt) - Date.parse(session.createdAt)) : null),
    reportedCostUsd: thread?.costUsd ?? null,
    tokens: thread?.tokens ?? null,
  }
}

/** Each machine over the minute before the one `at` is in, from its readings of each second. One that was not heard from has none. */
export function machinesInMinute(history: MachineHistory[], at: number): MachineMinute[] {
  const minute = Math.floor(at / MINUTE_MS) - 1
  return history.flatMap(({ id, readings }) => {
    const during = readings.filter((reading) => Math.floor(reading.at / MINUTE_MS) === minute)
    const last = during.at(-1)
    if (!last) return []
    const cpus = during.map((reading) => reading.cpu)
    return [
      {
        machine: id,
        minute,
        cpu: cpus.reduce((sum, cpu) => sum + cpu, 0) / cpus.length,
        cpuPeak: Math.max(...cpus),
        memoryUsed: Math.max(...during.map((reading) => reading.memoryUsed)),
        memoryTotal: last.memoryTotal,
        disk: last.disk,
      },
    ]
  })
}

/**
 * Writes down what is going once a minute for as long as PR Dash runs, whether or not a page is open. `look` is called
 * twice: first so that whatever reads in the background is asked, then for what it answered. Minutes when this
 * machine slept are simply missing.
 */
export function startHistory(history: Pick<History, 'record' | 'tidy'>, look: (options: { cloud: boolean }) => Now, now: () => number = Date.now): () => void {
  let count = 0
  let tidiedAt = -Infinity
  let answer: ReturnType<typeof setTimeout> | undefined
  const attempt = (what: string, act: () => void) => {
    try {
      act()
    } catch (error) {
      console.error(`history: ${what} failed`, error)
    }
  }
  const beat = () => {
    const cloud = count++ % CLOUD_EVERY === 0
    attempt('looking', () => look({ cloud }))
    clearTimeout(answer)
    answer = setTimeout(() => {
      const at = now()
      attempt('writing', () => {
        const seen = look({ cloud })
        history.record(at, sessionsNow(seen, at), machinesInMinute(seen.readings, at))
      })
      if (at - tidiedAt < TIDY_MS) return
      tidiedAt = at
      attempt('tidying', () => history.tidy(at))
    }, ANSWER_MS)
  }
  let next: ReturnType<typeof setTimeout>
  // At the same point of every minute, so none is skipped or looked at twice however late a timer runs.
  const plan = () => {
    next = setTimeout(
      () => {
        plan()
        beat()
      },
      MINUTE_MS - (now() % MINUTE_MS) + BEAT_AT_MS,
    )
  }
  plan()
  return () => {
    clearTimeout(next)
    clearTimeout(answer)
  }
}
