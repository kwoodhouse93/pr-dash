import type { UsageRow } from './machines.ts'

/** US dollars for a million tokens. */
type Price = { input: number; cacheRead: number; cacheWrite: number; cacheWriteLong: number; output: number }

const claude = (input: number, output: number, cacheRead: number): Price => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWriteLong: input * 2,
})

/**
 * What each model costs through its maker's API, as of December 2026. A model that is not here has no price, and is
 * shown as having none. GPT costs more in a very long conversation, which the hourly counts cannot tell, so it is a
 * little under there.
 */
const PRICES: Record<string, Price> = {
  'claude-opus-5-5': claude(4, 20, 0.2),
  'claude-opus-5-6': claude(4, 20, 0.2),
  'claude-fable-5-2': claude(8, 40, 0.2),
  'claude-sonnet-5-5': claude(2, 10, 0.1),
  'claude-sonnet-5-6': claude(2, 10, 0.1),
  'claude-haiku-5-5': claude(0.1, 0.5, 0.01),
  'gpt-6.1-sol': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWriteLong: 2.5 },
}

export type Counts = Pick<UsageRow, 'input' | 'cacheRead' | 'cacheWrite' | 'cacheWriteLong' | 'output'>

/** What tokens would cost through the API, by what they were for, or null for a model with no known price. */
export function apiValue(model: string, counts: Counts): { read: number; reread: number; cached: number; written: number } | null {
  const price = PRICES[model.replace(/-\d{8}$/, '')]
  if (!price) return null
  const brief = counts.cacheWrite - counts.cacheWriteLong
  return {
    read: (counts.input * price.input) / 1e6,
    reread: (counts.cacheRead * price.cacheRead) / 1e6,
    cached: (brief * price.cacheWrite + counts.cacheWriteLong * price.cacheWriteLong) / 1e6,
    written: (counts.output * price.output) / 1e6,
  }
}
