import type { PullRequest, Snapshot } from './types.ts'

const LISTS = ['pullRequests', 'reviewPullRequests'] as const
type ListField = (typeof LISTS)[number]

/** `order` is every key in the list, and is there only when pull requests joined, left or moved. */
type ListPatch = { changed: PullRequest[]; order?: string[] }

/** What turns the snapshot tagged `base` into a later one. Most changes are to one pull request out of hundreds. */
export type SnapshotPatch = {
  base: string
  fields: Partial<Omit<Snapshot, ListField>>
  lists: Partial<Record<ListField, ListPatch>>
}

function same(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right)
}

function diffList(before: PullRequest[], after: PullRequest[]): ListPatch | null {
  const known = new Map(before.map((pr) => [pr.key, pr]))
  const changed = after.filter((pr) => !same(known.get(pr.key), pr))
  const moved = before.length !== after.length || after.some((pr, index) => pr.key !== before[index]?.key)
  if (changed.length === 0 && !moved) return null
  return moved ? { changed, order: after.map((pr) => pr.key) } : { changed }
}

export function diffSnapshot(base: string, before: Snapshot, after: Snapshot): SnapshotPatch {
  const { pullRequests: _mine, reviewPullRequests: _review, ...rest } = after
  const fields = Object.fromEntries(Object.entries(rest).filter(([name, value]) => !same(before[name as keyof Snapshot], value)))
  const lists: SnapshotPatch['lists'] = {}
  for (const name of LISTS) {
    const patch = diffList(before[name], after[name])
    if (patch) lists[name] = patch
  }
  return { base, fields, lists }
}

/** Pull requests the patch does not mention are the same objects as before. */
export function applyPatch(before: Snapshot, patch: SnapshotPatch): Snapshot {
  const next = { ...before, ...patch.fields }
  for (const name of LISTS) {
    const list = patch.lists[name]
    if (!list) continue
    const pulls = new Map([...before[name], ...list.changed].map((pr) => [pr.key, pr]))
    next[name] = (list.order ?? before[name].map((pr) => pr.key)).flatMap((key) => pulls.get(key) ?? [])
  }
  return next
}
