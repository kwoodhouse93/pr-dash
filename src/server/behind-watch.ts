import type { PullRequest } from '../shared/types.ts'
import { fetchBehind } from './github.ts'
import { loadGithubToken } from './github-client.ts'
import { ProbeDenied, type Prober } from './github-probe.ts'

/** GitHub can compare with a base it has not caught up on. A pull request is compared this many times before that is left. */
const TRIES = 3

type Compared = { base: string; head: string; behind: boolean; settled: boolean; tries: number }

const branchOf = (repo: string, branch: string) => `${repo} ${branch}`

/**
 * Notices pull requests falling behind when their base branch moves, which changes nothing else about them. Each base
 * is asked for its newest commit, which GitHub does not charge for while it stays the same, and a pull request is
 * compared once for each commit its base and its own branch have been at.
 */
export function createBehindWatch(prober: Prober) {
  const tips = new Map<string, string>()
  const compared = new Map<string, Compared>()

  function tipOf(pr: PullRequest): string | undefined {
    return tips.get(branchOf(pr.repo, pr.baseRef))
  }

  /** What the last comparison said, if neither branch has moved since. */
  function lastOf(pr: PullRequest): Compared | null {
    const last = compared.get(pr.key)
    return last && last.base === tipOf(pr) && last.head === pr.headOid ? last : null
  }

  function due(pr: PullRequest): boolean {
    if (!pr.headOid || !tipOf(pr)) return false
    const last = lastOf(pr)
    return !last || (!last.settled && last.tries < TRIES)
  }

  return {
    /** Finds where every base branch is now. In a stack that is the head of the pull request below, which is already known. */
    async readTips(pulls: PullRequest[]) {
      const next = new Map<string, string>()
      for (const pr of pulls) if (pr.headOid && !pr.fromFork) next.set(branchOf(pr.repo, pr.headRef), pr.headOid)
      const asked = new Map(pulls.filter((pr) => !next.has(branchOf(pr.repo, pr.baseRef))).map((pr) => [branchOf(pr.repo, pr.baseRef), pr]))
      await Promise.all(
        [...asked].map(async ([branch, { repo, baseRef }]) => {
          const path = `/repos/${repo}/git/ref/heads/${baseRef.split('/').map(encodeURIComponent).join('/')}`
          try {
            next.set(branch, await prober.read(path, (body) => (body as { object: { sha: string } }).object.sha))
          } catch (error) {
            // A base can be deleted. GitHub then moves the pull request to another, which is noticed on its own.
            if (!(error instanceof ProbeDenied)) throw error
          }
        }),
      )
      tips.clear()
      for (const [branch, oid] of next) tips.set(branch, oid)
      const listed = new Set(pulls.map((pr) => pr.key))
      for (const key of compared.keys()) if (!listed.has(key)) compared.delete(key)
    },

    /**
     * Compares the ones whose base or head has moved, and returns those that are behind and not marked so, by key, with
     * the head that is. One marked already stays behind as its base moves on, until it has a new commit of its own.
     */
    async compare(pulls: PullRequest[]): Promise<Map<string, string>> {
      const unmarked = pulls.filter((pr) => !pr.behind)
      const wanted = unmarked.filter(due).map((pr) => ({ ...pr, base: tipOf(pr) ?? '', head: pr.headOid ?? '', tries: lastOf(pr)?.tries ?? 0 }))
      if (wanted.length > 0) {
        const found = await fetchBehind(loadGithubToken(), wanted)
        for (const { id, key, base, head, tries } of wanted) {
          const answer = found.get(id)
          const behind = answer?.head === head && answer.behindBy > 0
          compared.set(key, { base, head, behind, settled: answer?.base === base && answer.head === head, tries: tries + 1 })
        }
      }
      // An older read saved since can have taken a mark off, so one found behind before is returned again.
      return new Map(unmarked.flatMap((pr) => (pr.headOid && lastOf(pr)?.behind ? [[pr.key, pr.headOid] as const] : [])))
    },
  }
}
