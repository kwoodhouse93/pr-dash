import { useEffect, useSyncExternalStore } from 'react'

// GitHub's own emoji names (`:+1:`, `:tada:`), from its gemoji list. The list is fetched the first time
// something needs it, so the page doesn't load it up front. GitHub's picture-only emoji, such as
// :shipit:, have no character and stay as written.

export type EmojiMatch = { name: string; emoji: string }

type Entry = { emoji: string; names: string[]; tags: string[] }
type Table = { list: Entry[]; byName: Map<string, string> }

let table: Table | null = null
let loading: Promise<Table> | null = null
const listeners = new Set<() => void>()

export function loadEmoji(): Promise<Table> {
  loading ??= import('gemoji').then(({ gemoji }) => {
    const byName = new Map<string, string>()
    for (const entry of gemoji) for (const name of entry.names) byName.set(name, entry.emoji)
    table = { list: gemoji, byName }
    for (const listener of listeners) listener()
    return table
  })
  return loading
}

/** A colon, a name GitHub could know, and a colon. */
const SHORTCODE = /:([a-z0-9_+-]+):/g

export function hasShortcode(text: string): boolean {
  SHORTCODE.lastIndex = 0
  return SHORTCODE.test(text)
}

/** Puts each emoji's character in place of its name, once the list has loaded. Unknown names stay as written. */
export function withEmoji(text: string): string {
  const loaded = table
  if (!loaded || !text.includes(':')) return text
  return text.replace(SHORTCODE, (whole, name: string) => loaded.byName.get(name) ?? whole)
}

/** True once the list has loaded, and starts loading it when `wanted`. */
export function useEmoji(wanted: boolean): boolean {
  const ready = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => table !== null,
  )
  useEffect(() => {
    if (wanted && !ready) void loadEmoji()
  }, [wanted, ready])
  return ready
}

// Put first among equal matches, so `:ta` offers :tada: before :taco:. GitHub's reactions, and others common in reviews.
const FAVOURITES = [
  '+1',
  '-1',
  'tada',
  'rocket',
  'heart',
  'eyes',
  'laughing',
  'confused',
  'smile',
  'pray',
  'white_check_mark',
  'x',
  'warning',
  'thinking',
  'fire',
  'bug',
  'sparkles',
  '100',
  'raised_hands',
  'clap',
  'wave',
  'joy',
  'sweat_smile',
  'thumbsup',
]
const favourite = new Map(FAVOURITES.map((name, index) => [name, index]))

/**
 * The emoji for what was typed after a colon, best first: a name that is the text, then names that
 * start with it, then names with a word that starts with it, then tags that start with it.
 */
export async function searchEmoji(query: string, limit = 8): Promise<EmojiMatch[]> {
  const { list } = await loadEmoji()
  const text = query.toLowerCase()
  const found: { match: EmojiMatch; rank: number; order: number }[] = []
  list.forEach((entry, order) => {
    let best: { name: string; rank: number } | null = null
    for (const name of entry.names) {
      const rank = name === text ? 0 : name.startsWith(text) ? 1 : name.includes(`_${text}`) ? 2 : -1
      if (rank >= 0 && (!best || rank < best.rank)) best = { name, rank }
    }
    if (!best && entry.tags.some((tag) => tag.startsWith(text))) best = { name: entry.names[0]!, rank: 3 }
    if (best) found.push({ match: { name: best.name, emoji: entry.emoji }, rank: best.rank, order: favourite.get(best.name) ?? FAVOURITES.length + order })
  })
  found.sort((a, b) => a.rank - b.rank || a.order - b.order)
  return found.slice(0, limit).map((item) => item.match)
}
