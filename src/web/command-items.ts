import type { IconName } from './icons.tsx'

/** One thing the command box offers. `run` is what choosing it does. */
export type CommandItem = {
  id: string
  /** The heading it is listed under. */
  group: string
  icon: IconName
  label: string
  /** Shown after the label, and searched too. */
  detail?: string
  /** Other things it is found by. A query that is one of them exactly, such as a pull request's number, finds it first. */
  keywords?: string[]
  /** The pull request it stands for, by key. Tab narrows the box to what can be done there. */
  pull?: string
  run: () => void
}

/** The most listed under one heading for a query. */
const MOST = 8

/** How well an item answers a query, 0 being best, or null when some word of the query is nowhere in it. */
function score(item: CommandItem, query: string, words: string[]): number | null {
  const label = item.label.toLowerCase()
  const keywords = (item.keywords ?? []).map((keyword) => keyword.toLowerCase())
  if (label === query || keywords.includes(query)) return 0
  if (label.startsWith(query)) return 1
  const starts = label.split(/[^\p{L}\p{N}]+/u)
  if (words.every((word) => starts.some((start) => start.startsWith(word)))) return 2
  if (words.every((word) => label.includes(word))) return 3
  const text = [label, item.detail?.toLowerCase() ?? '', ...keywords].join('\n')
  return words.every((word) => text.includes(word)) ? 4 : null
}

/**
 * The items that match what was typed, best first, kept together by group. The group with the best match comes first,
 * and equal matches stay in the order they were given. With nothing typed, every item is listed as given.
 */
export function rankItems(items: CommandItem[], typed: string): CommandItem[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return items
  const query = words.join(' ')
  const groups = new Map<string, { item: CommandItem; score: number }[]>()
  for (const item of items) {
    const found = score(item, query, words)
    if (found !== null) groups.set(item.group, [...(groups.get(item.group) ?? []), { item, score: found }])
  }
  return [...groups.values()]
    .map((group) => group.sort((a, b) => a.score - b.score).slice(0, MOST))
    .sort((a, b) => a[0]!.score - b[0]!.score)
    .flatMap((group) => group.map(({ item }) => item))
}
