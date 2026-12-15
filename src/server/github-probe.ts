import { eachBatch, graphql, loadGithubToken, rest } from './github-client.ts'
import type { PullState } from '../shared/probe.ts'

/** GitHub asked for fewer requests, and said how long to wait. */
export class ProbeRefused extends Error {
  readonly waitMs: number

  constructor(status: number, waitMs: number) {
    super(`GitHub ${status}`)
    this.waitMs = waitMs
  }
}

/** GitHub answered, and will not give this. */
export class ProbeDenied extends Error {}

const TOKEN_MS = 5 * 60_000
const REFUSED_WAIT_MS = 60_000

/**
 * Reads GitHub's REST API by asking whether an answer has changed. GitHub does not charge for saying it has not,
 * so a question that is usually answered "no" can be asked every few seconds.
 */
export function createProber() {
  const kept = new Map<string, { etag: string; value: unknown }>()
  let token: { value: string; at: number } | null = null
  let asked = new Set<string>()

  function currentToken(): string {
    // Without a token in the environment this starts a process, so it is not done for every request.
    if (!token || Date.now() - token.at > TOKEN_MS) token = { value: loadGithubToken(), at: Date.now() }
    return token.value
  }

  return {
    /** What `path` says now, through `pick`, which keeps only what is needed of a large answer. */
    async read<T>(path: string, pick: (body: unknown) => T): Promise<T> {
      asked.add(path)
      const last = kept.get(path)
      const response = await rest(currentToken(), path, 'GET', undefined, undefined, last ? { 'If-None-Match': last.etag } : {})
      if (response.status === 304 && last) return last.value as T
      if (response.status === 401) token = null
      if (
        response.status === 429 ||
        (response.status === 403 && (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0'))
      ) {
        throw new ProbeRefused(response.status, waitFor(response.headers))
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 401) throw new ProbeDenied(`GitHub ${response.status}: ${path}`)
      if (!response.ok) throw new Error(`GitHub ${response.status}: ${path}`)
      const value = pick(await response.json())
      const etag = response.headers.get('etag')
      if (etag) kept.set(path, { etag, value })
      return value
    },
    /** Drops every answer that was not asked for since the last call. */
    sweep() {
      for (const path of kept.keys()) if (!asked.has(path)) kept.delete(path)
      asked = new Set()
    },
  }
}

export type Prober = ReturnType<typeof createProber>

function waitFor(headers: Headers): number {
  const after = Number(headers.get('retry-after'))
  if (after > 0) return after * 1000
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000 - Date.now()
  return headers.get('x-ratelimit-remaining') === '0' && reset > 0 ? reset : REFUSED_WAIT_MS
}

type StateNode = {
  id?: string
  state?: string
  updatedAt: string
  headRefOid: string
  mergeable: string | null
  mergeStateStatus: string | null
  reviewDecision: string | null
  commits: { nodes: Array<{ commit: { statusCheckRollup: { state: string; contexts: { totalCount: number } } | null } | null } | null> | null }
} | null

const STATES_QUERY = `
  query States($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on PullRequest {
        id state updatedAt headRefOid mergeable mergeStateStatus reviewDecision
        commits(last: 1) { nodes { commit { statusCheckRollup { state contexts { totalCount } } } } }
      }
    }
  }
`

/** The headline state of many pull requests, at about a point for fifty. One GitHub cannot find is left out. */
export async function fetchPullStates(ids: string[]): Promise<PullState[]> {
  const token = loadGithubToken()
  const found: PullState[] = []
  await eachBatch(ids, 50, 2, async (batch) => {
    const data = await graphql<{ nodes: StateNode[] | null }>(token, STATES_QUERY, { ids: batch }, true)
    for (const node of data.nodes ?? []) {
      if (!node?.id) continue
      const rollup = node.commits.nodes?.[0]?.commit?.statusCheckRollup
      found.push({
        id: node.id,
        open: node.state === 'OPEN',
        updatedAt: node.updatedAt,
        headOid: node.headRefOid,
        mergeable: node.mergeable,
        mergeStateStatus: node.mergeStateStatus,
        reviewDecision: node.reviewDecision,
        rollup: rollup?.state ?? null,
        checks: rollup?.contexts.totalCount ?? 0,
      })
    }
  })
  return found
}
