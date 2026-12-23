import {
  type AgentThread,
  type AgentThreads,
  inTerminal,
  otherThreads,
  sessionKey,
  type ShownStatus,
  shownStatus,
  sourceOf,
  threadOf,
} from '../shared/agent-threads.ts'
import { firstLine, isCloudProvider, LOCAL_ENVIRONMENT, sessionActive, sessionStatusLabel, sessionTitle } from '../shared/agents.ts'
import type { Doing, HistorySpan } from '../shared/history.ts'
import type { ModelTokens } from '../shared/machines.ts'
import type { AgentSession, PullRequest } from '../shared/types.ts'
import { formatAgo, formatDuration } from './format.ts'

export type AgentItem = { pr: PullRequest; session: AgentSession }

/** What the Agents page is grouped by. */
export type AgentsGroup = 'state' | 'cold' | 'machine' | 'pull'

/** A line of the Agents page: a session started here, with what its provider's own list says of it, or one that only its provider lists. */
export type AgentLine = {
  id: string
  /** Its `sessionKey`, which stays the same wherever it is listed. */
  key: string
  title: string
  status: ShownStatus
  source: AgentThread['provider']
  /** The machine it runs on, or Cloud. Null where that is not known. */
  place: string | null
  pulls: { repo: string; number: number }[]
  /** Its branch, for one with no pull request. */
  branch: string | null
  /** What it is doing, asks or ended with. Backticks mark code. */
  says: string
  startedAt: number
  /** When it ended, or null while it has not. */
  endedAt: number | null
  /** What it was doing over the last day, as far as is known. */
  spans: HistorySpan[]
  tokens: ModelTokens[] | null
  /** What Claude still has ready for the next reply. Null once it has gone, and while the session is at work, which renews it. */
  cache: NonNullable<AgentThread['cache']> | null
  costUsd: number | null
  item: AgentItem | null
  thread: AgentThread | null
  /** It was started in T3 Code and has stopped, so it is listed apart from what is going on. */
  recent: boolean
}

const DAY_MS = 24 * 60 * 60_000
/** The history is written once a minute, and may be a beat late. Older than this, it no longer says what is so now. */
const FRESH_MS = 3 * 60_000
/** The history goes by whole minutes, so one that began this near a session's start began with it. */
const NEAR_MS = 2 * 60_000
const DOING: Partial<Record<ShownStatus, Doing>> = { creating: 'working', running: 'working', waiting: 'waiting', paused: 'idle' }

export const going = (status: ShownStatus): boolean => status === 'paused' || sessionActive(status)

export const statusLabel = (status: ShownStatus): string => (status === 'paused' ? 'Between turns' : sessionStatusLabel(status))

/** The machine a session runs on, as far as is known. */
function placeOf(session: AgentSession, machines: AgentThreads['machines']): string | null {
  if (isCloudProvider(session.provider)) return 'Cloud'
  // A T3 Code environment has its machine's name here. An Orca server has not.
  return machines[session.environmentId ?? LOCAL_ENVIRONMENT] ?? null
}

/** T3 Code names a new worktree's branch by its id, which tells nobody anything, and a main branch says no more. */
function toldBranch(branch: string | null | undefined): string | null {
  return branch && !/^(t3(code)?\/[0-9a-f]+|main|master)$/.test(branch) ? branch : null
}

function saysOf(status: ShownStatus, session: AgentSession | null, thread: AgentThread | null): string {
  const activity = thread?.activity ?? session?.activity
  const result = session?.result ? firstLine(session.result) : null
  switch (status) {
    case 'creating':
      return 'Starting'
    case 'running':
      return activity?.doing || activity?.note || 'Working'
    case 'waiting':
      return thread?.activity?.note || result || (thread && inTerminal(thread.provider) ? 'Waiting in its terminal' : 'Waiting for an answer')
    case 'paused':
      return activity?.note || 'Between turns'
    default:
      return result || thread?.activity?.note || statusLabel(status)
  }
}

function cacheOf(status: ShownStatus, cache: AgentThread['cache'], now: number): AgentLine['cache'] {
  return cache && cache.until > now && status !== 'creating' && status !== 'running' ? cache : null
}

/** The stretches of a session, carried on to now while it is going. A cloud session has no minutes, so it is one stretch of work. */
function spansOf(line: Pick<AgentLine, 'status' | 'startedAt' | 'endedAt' | 'place'>, known: HistorySpan[] | undefined, now: number): HistorySpan[] {
  if (line.place === 'Cloud') return [{ from: line.startedAt, to: line.endedAt ?? now, doing: 'working' }]
  const spans = known ?? []
  const last = spans.at(-1)
  const doing = DOING[line.status]
  if (!last || !doing || now - last.to > FRESH_MS) return spans
  if (last.doing === doing) return [...spans.slice(0, -1), { ...last, to: Math.max(now, last.to) }]
  return [...spans, { from: last.to, to: Math.max(now, last.to), doing }]
}

/** Every line of the page, newest first: the sessions started here, then the others their providers list. */
export function agentLines(items: AgentItem[], { threads, stopped = [], machines, recent = {} }: AgentThreads, now: number): AgentLine[] {
  const sessions = items.map((item) => item.session)
  const others = otherThreads(threads, sessions)
  const own = items.map((item): AgentLine => {
    const { pr, session } = item
    const thread = threadOf(session, threads)
    const status = shownStatus(session, threads)
    const place = thread?.place ?? placeOf(session, machines)
    // Its provider times the run itself. Without that, it ended when it last changed.
    const timed = thread && thread.tookMs !== null ? { startedAt: Date.parse(thread.createdAt), tookMs: thread.tookMs } : null
    const startedAt = timed?.startedAt ?? Date.parse(session.createdAt)
    const endedAt = going(status) ? null : timed ? timed.startedAt + timed.tookMs : Date.parse(session.updatedAt)
    const key = sessionKey(session.provider, session.environmentId, session.agentId)
    return {
      id: `${pr.key}:${session.provider}:${session.agentId}`,
      key,
      title: sessionTitle(session),
      status,
      source: session.provider,
      place,
      pulls: [{ repo: pr.repo, number: pr.number }],
      branch: null,
      says: saysOf(status, session, thread),
      startedAt,
      endedAt,
      spans: spansOf({ status, startedAt, endedAt, place }, recent[key], now),
      tokens: thread?.tokens ?? null,
      cache: cacheOf(status, (thread ?? threadOf(session, stopped))?.cache, now),
      costUsd: thread?.costUsd ?? null,
      item,
      thread,
      recent: false,
    }
  })
  const listed = (thread: AgentThread, recently: boolean): AgentLine => {
    const { status, place } = thread
    const startedAt = Date.parse(thread.createdAt)
    const endedAt = going(status) ? null : startedAt + (thread.tookMs ?? 0)
    const key = sessionKey(thread.provider, thread.environmentId, thread.threadId)
    return {
      id: `thread:${sourceOf(thread)}:${thread.threadId}`,
      key,
      title: thread.title,
      status,
      source: thread.provider,
      place,
      pulls: thread.pulls,
      branch: thread.pulls.length > 0 ? null : toldBranch(thread.branch),
      says: saysOf(status, null, thread),
      startedAt,
      endedAt,
      spans: spansOf({ status, startedAt, endedAt, place }, recent[key], now),
      tokens: thread.tokens ?? null,
      cache: cacheOf(status, thread.cache, now),
      costUsd: thread.costUsd,
      item: null,
      thread,
      recent: recently,
    }
  }
  return [...own, ...others.map((thread) => listed(thread, false)), ...otherThreads(stopped, sessions).map((thread) => listed(thread, true))].sort(
    (left, right) => right.startedAt - left.startedAt,
  )
}

/** When a session began what it is doing now, or null where that is not known. */
export function sinceOf({ status, spans }: Pick<AgentLine, 'status' | 'spans'>, now: number): number | null {
  const doing = DOING[status]
  const last = spans.at(-1)
  if (!doing || last?.doing !== doing || now - last.to > FRESH_MS) return null
  let since = last.from
  // An agent that waits goes on waiting while PR Dash is closed. One at work may have stopped and started.
  if (doing !== 'working') {
    for (let index = spans.length - 2; index >= 0 && spans[index]!.doing === doing; index -= 1) since = spans[index]!.from
  }
  return since
}

/** `4m`, `1h 12m`, `2d 5h`. */
function lasted(ms: number): string {
  if (ms < DAY_MS) return formatDuration(ms)
  const hours = Math.floor(ms / (60 * 60_000))
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** How long: at what it does now, of how long in all, or how long it took and when it ended. */
export function timeOf(line: AgentLine, now: number): { main: string; sub: string | null; title: string } {
  if (line.endedAt !== null) {
    const took = line.endedAt > line.startedAt ? lasted(line.endedAt - line.startedAt) : null
    const ago = formatAgo(new Date(line.endedAt).toISOString(), now)
    return took ? { main: took, sub: ago, title: `Took ${took}, ended ${ago}` } : { main: ago, sub: null, title: `Started ${ago}` }
  }
  const all = lasted(Math.max(0, now - line.startedAt))
  const since = sinceOf(line, now)
  const own = since === null || since - line.startedAt < NEAR_MS ? all : lasted(Math.max(0, now - since))
  return own === all
    ? { main: all, sub: null, title: `Started ${all} ago` }
    : { main: own, sub: `of ${all}`, title: `${statusLabel(line.status)} for ${own}, started ${all} ago` }
}

/** When a session began what it does now, or ended: `5m`, `52m ago`. */
export const whenOf = (line: AgentLine, now: number): string =>
  line.endedAt === null ? timeOf(line, now).main : formatAgo(new Date(line.endedAt).toISOString(), now)

/** How long from a session's start to its end, or to now, or null where that is not known. */
export function openFor(line: AgentLine, now: number): string | null {
  const ms = (line.endedAt ?? now) - line.startedAt
  return ms > 0 ? lasted(ms) : null
}

/** Whether a session waits for the user: it asked something, or failed in the last day. One from T3 Code that has stopped does not. */
export const needsYou = (line: AgentLine, now: number): boolean =>
  !line.recent && (line.status === 'waiting' || (line.status === 'failed' && now - (line.endedAt ?? now) < DAY_MS))

const URGENCY: ShownStatus[] = ['waiting', 'failed', 'creating', 'running', 'paused']
/** A lower number is more in need of the user. */
function urgency({ status }: AgentLine): number {
  const at = URGENCY.indexOf(status === 'creating' ? 'running' : status)
  return at < 0 ? URGENCY.length : at
}

/** The soonest to go cold first, then the ones with nothing ready. */
const byCold = (left: AgentLine, right: AgentLine) => (left.cache?.until ?? Infinity) - (right.cache?.until ?? Infinity) || 0
const byEnd = (left: AgentLine, right: AgentLine) => (right.endedAt ?? Infinity) - (left.endedAt ?? Infinity) || 0

/** A heading of the page and what is under it. `pull` is the pull request it stands for. */
export type AgentGroup = { id: string; title: string; pull: AgentLine['pulls'][number] | null; lines: AgentLine[] }

/**
 * The lines under their headings. The ones most in need of you are first in each, and the headings follow the same order.
 * By `state` there are three: what needs you, what is running, and everything else, where the ones about to go cold lead.
 * By `cold`, the ones Claude is still ready for come first, the soonest to go cold at the top, ended or not.
 * By machine or pull request, the recent ones come last under a heading of their own, the last to stop first.
 */
export function groupLines(lines: AgentLine[], by: AgentsGroup, now: number): AgentGroup[] {
  if (by === 'cold') {
    const ready = lines.filter((line) => line.cache).sort((left, right) => left.cache!.until - right.cache!.until)
    const rest = groupLines(
      lines.filter((line) => !line.cache),
      'state',
      now,
    )
    return ready.length > 0 ? [{ id: 'cold', title: 'Going cold', pull: null, lines: ready }, ...rest] : rest
  }
  if (by === 'state') return groupStates(lines, now)
  const recent = lines.filter((line) => line.recent).sort(byEnd)
  const groups = groupCurrent(
    lines.filter((line) => !line.recent),
    by,
  )
  return recent.length > 0 ? [...groups, { id: 'recent', title: 'Recent', pull: null, lines: recent }] : groups
}

function groupStates(lines: AgentLine[], now: number): AgentGroup[] {
  const needs: AgentLine[] = []
  const running: AgentLine[] = []
  const idle: AgentLine[] = []
  for (const line of lines) (needsYou(line, now) ? needs : line.status === 'creating' || line.status === 'running' ? running : idle).push(line)
  needs.sort((left, right) => urgency(left) - urgency(right) || byCold(left, right))
  idle.sort((left, right) => byCold(left, right) || byEnd(left, right))
  return [
    { id: 'needs', title: 'Needs you', pull: null, lines: needs },
    { id: 'running', title: 'Running', pull: null, lines: running },
    { id: 'idle', title: 'Idle', pull: null, lines: idle },
  ].filter((group) => group.lines.length > 0)
}

function groupCurrent(lines: AgentLine[], by: 'machine' | 'pull'): AgentGroup[] {
  const groups = new Map<string, AgentGroup>()
  for (const line of [...lines].sort((left, right) => urgency(left) - urgency(right))) {
    const pull = by === 'pull' ? (line.pulls[0] ?? null) : null
    const title = pull ? `${pull.repo}#${pull.number}` : by === 'pull' ? 'No pull request' : (line.place ?? 'Machine not known')
    const group = groups.get(title) ?? { id: title, title, pull, lines: [] }
    group.lines.push(line)
    groups.set(title, group)
  }
  // What has no machine or pull request comes last, whatever it is doing.
  const loose = (group: AgentGroup) => (by === 'pull' ? group.pull === null : group.lines[0]!.place === null)
  return [...groups.values()].sort((left, right) => Number(loose(left)) - Number(loose(right)))
}
