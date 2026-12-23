import type { Context, Hono } from 'hono'
import { parseRepoName } from '../../shared/repos.ts'
import type { PullRequest } from '../../shared/types.ts'
import type { DashboardDb } from '../db.ts'
import { messageOf, pullGone, Refused } from '../errors.ts'
import type { History } from '../history.ts'
import type { MachineStreams } from '../machine-streams.ts'
import type { Machines } from '../machines.ts'
import type { SessionTokens } from '../session-tokens.ts'
import type { SessionCache } from '../../shared/machines.ts'
import type { T3Threads } from '../t3-threads.ts'
import type { CloudSessions } from '../cloud-sessions.ts'
import { tagOf } from '../tag.ts'

/**
 * `loopbackOnly` is true when the dashboard serves this machine alone. `address` is where this server answers, such as `http://127.0.0.1:4317`.
 * `machines` is the one whose power checks run in the background, so the routes report what they found, and
 * `machineStreams` the one following each machine's station. `t3Threads` gives the threads going in T3 Code, and `cloudSessions` the user's
 * own at Inspect and Grok Build. `history` is what ran before, or left out where its file could not be opened.
 * `sessionTokens` tells what each T3 Code thread has used.
 * `caches` is the conversations Claude still has ready on each machine.
 * `trainsFile` is where the last read of the release trains is kept.
 */
export type RouteOptions = {
  loopbackOnly: boolean
  address: string
  machines?: Machines
  machineStreams?: MachineStreams
  t3Threads?: T3Threads
  cloudSessions?: CloudSessions
  history?: History
  sessionTokens?: SessionTokens
  caches?: () => Map<string, SessionCache[]>
  trainsFile?: string
}

/** What each group of routes is handed. */
export type Routes = (app: Hono, db: DashboardDb, options: RouteOptions) => void

/** The request's JSON, or nothing when it has none, so each route says what it is missing in its own words. */
export async function read<T extends object>(c: Context): Promise<Partial<T>> {
  const body: unknown = await c.req.json().catch(() => null)
  return body && typeof body === 'object' ? (body as Partial<T>) : {}
}

/**
 * A JSON answer for a page that reads it again and again. It is tagged with a hash of its body, so a reader that
 * already has this one is told so and sent nothing.
 */
export function tagged(c: Context, body: string, etag = tagOf(body)) {
  c.header('ETag', etag)
  c.header('Cache-Control', 'no-cache')
  if (c.req.header('if-none-match') === etag) return c.body(null, 304)
  return c.body(body, 200, { 'Content-Type': 'application/json' })
}

export function repoNamed(raw: unknown): string {
  try {
    return parseRepoName(typeof raw === 'string' ? raw : '')
  } catch (error) {
    throw new Refused(messageOf(error))
  }
}

/** A pull request on either list. */
export function listedPull(db: DashboardDb, key: string | undefined): PullRequest {
  const snap = db.snapshot()
  const pr = [...snap.pullRequests, ...snap.reviewPullRequests].find((item) => item.key === key)
  if (!pr) throw pullGone()
  return pr
}

/** A pull request by its key, `owner/repo#123`, whether or not it is on a list. Reading it is left to GitHub and the token's scope. */
export function pullRef(key: string | undefined): { key: string; repo: string; number: number } {
  const match = /^(.+)#(\d+)$/.exec(key ?? '')
  if (!match) throw new Refused('A pull request is required, as owner/repo#123.')
  const number = Number(match[2])
  if (!Number.isSafeInteger(number) || number < 1) throw new Refused('A pull request is required, as owner/repo#123.')
  const repo = repoNamed(match[1])
  return { key: `${repo}#${number}`, repo, number }
}

export function required(key: string | undefined): string {
  if (!key) throw new Refused('A pull request is required.')
  return key
}
