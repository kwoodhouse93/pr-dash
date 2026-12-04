import { isBehindBase } from '../shared/map.ts'
import { buildStacks, restackChain, stackOf } from '../shared/stacks.ts'
import type { PullRequest, Snapshot } from '../shared/types.ts'
import type { DashboardDb } from './db.ts'
import { AlreadyBased, mirrorPath, rebaseOnto, rebaseOntoTip } from './git.ts'
import { PULL_GONE, Refused } from './errors.ts'
import { loadGithubToken } from './github-client.ts'
import { fetchCarriedCutoff, fetchLivePull } from './github-pull.ts'

export class RebaseRejected extends Refused {
  constructor(message: string) {
    super(message, 409)
  }
}

export const FORK_REBASE = (number: number) => `#${number}'s branch is on a fork, so it cannot be rebased from here. Update it on GitHub.`

export async function rebasePull(db: DashboardDb, key: string): Promise<Snapshot> {
  const snap = db.snapshot()
  const list = snap.pullRequests.some((pr) => pr.key === key)
    ? snap.pullRequests
    : snap.reviewPullRequests.some((pr) => pr.key === key)
      ? snap.reviewPullRequests
      : null
  const pr = list?.find((item) => item.key === key)
  if (!list || !pr) throw new RebaseRejected(PULL_GONE)
  if (!pr.behind) throw new RebaseRejected(`#${pr.number} is already up to date with ${pr.baseRef}.`)
  if (pr.fromFork) throw new RebaseRejected(FORK_REBASE(pr.number))

  const family = stackOf(buildStacks(list), key)
  const stack = family ? restackChain(family, key) : null
  if (!stack) throw new RebaseRejected(PULL_GONE)
  for (const item of stack) {
    if (db.queue.blocksKey(item.key)) throw new RebaseRejected(`#${item.number} is in the merge queue.`)
  }

  const token = loadGithubToken()
  const live = new Map<string, Awaited<ReturnType<typeof fetchLivePull>>>()
  for (const item of stack) {
    const next = await fetchLivePull(token, item.repo, item.number, item.requiredCheckNames ?? [])
    if (next.state !== 'OPEN') throw new RebaseRejected(`#${item.number} is ${next.state.toLowerCase()}.`)
    if (next.headRef !== item.headRef || next.baseRef !== item.baseRef) {
      throw new RebaseRejected('The stack changed. Refresh and try again.')
    }
    live.set(item.key, next)
  }

  const root = stack[0]!
  const rootLive = live.get(root.key)!
  if (rootLive.mergeable === 'CONFLICTING' || rootLive.mergeStateStatus === 'DIRTY') {
    throw new RebaseRejected(`#${root.number} has a merge conflict.`)
  }
  if (!isBehindBase(rootLive.mergeStateStatus, rootLive.behindBy)) {
    throw new RebaseRejected(`#${root.number} is already up to date with ${rootLive.baseRef}.`)
  }

  const mirror = mirrorPath(pr.repo)
  const remote = `https://github.com/${pr.repo}.git`
  const rewritten: PullRequest[] = []
  // Each branch follows the one it is based on, so two branches off the same parent both land on it.
  const moved = new Map<string, { branch: string; oldOid: string }>()
  for (const item of stack) {
    const current = live.get(item.key)!
    const previous = item === root ? null : (moved.get(item.baseRef) ?? null)
    const onto = previous?.branch ?? item.baseRef
    try {
      if (item === root) {
        // A branch whose parent was squash-merged still carries the parent's commits, which conflict with the squash.
        const carried = await fetchCarriedCutoff(token, item.repo, item.number).catch(() => null)
        if (carried && carried !== current.headOid) {
          await rebaseOnto({ mirror, remote, token, trunk: item.baseRef, branch: item.headRef, cutoffOid: carried, expectedOid: current.headOid })
        } else {
          await rebaseOntoTip({
            mirror,
            remote,
            token,
            base: item.baseRef,
            branch: item.headRef,
            expectedOid: current.headOid,
          })
        }
      } else {
        if (!previous) throw new RebaseRejected('The stack changed. Refresh and try again.')
        await rebaseOnto({
          mirror,
          remote,
          token,
          trunk: previous.branch,
          branch: item.headRef,
          cutoffOid: previous.oldOid,
          expectedOid: current.headOid,
        })
      }
    } catch (error) {
      if (rewritten.length === 0) {
        if (error instanceof AlreadyBased) {
          throw new RebaseRejected(`#${item.number} is already up to date with ${onto}.`)
        }
        throw error
      }
      const detail = error instanceof Error ? error.message : 'Rebase failed'
      const done = rewritten.map((pulled) => `#${pulled.number}`).join(', ')
      throw new Error(`Rebased ${done}, then #${item.number} failed: ${detail}`)
    }
    rewritten.push(item)
    moved.set(item.headRef, { branch: item.headRef, oldOid: current.headOid })
  }

  return markCurrent(db, new Set(rewritten.map((item) => item.key)))
}

function markCurrent(db: DashboardDb, keys: Set<string>): Snapshot {
  const snap = db.snapshot()
  const patch = (pr: PullRequest): PullRequest => (keys.has(pr.key) ? { ...pr, behind: false } : pr)
  return db.saveSnapshot({
    viewer: snap.viewer ?? '',
    syncedAt: snap.syncedAt ?? new Date().toISOString(),
    pullRequests: snap.pullRequests.map(patch),
    reviewPullRequests: snap.reviewPullRequests.map(patch),
    linearConfigured: snap.linearConfigured,
    warning: snap.warning,
  })
}
