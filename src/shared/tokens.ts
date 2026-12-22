import type { ModelTokens } from './machines.ts'

/** Every token there is a count for. Most are the conversation so far, read again from the cache for each reply. */
export function tokenTotal(tokens: ModelTokens[]): number {
  return tokens.reduce((sum, item) => sum + item.input + item.cacheRead + item.cacheWrite + item.output, 0)
}

/** Counts from several sessions as one, by model. */
export function addTokens(lists: ModelTokens[][]): ModelTokens[] {
  const totals = new Map<string, ModelTokens>()
  for (const item of lists.flat()) {
    const total = totals.get(item.model)
    totals.set(
      item.model,
      total
        ? {
            model: item.model,
            input: total.input + item.input,
            cacheRead: total.cacheRead + item.cacheRead,
            cacheWrite: total.cacheWrite + item.cacheWrite,
            output: total.output + item.output,
          }
        : item,
    )
  }
  return [...totals.values()]
}

/** `940`, `15k`, `2.1M`. */
export function formatTokens(count: number): string {
  for (const [size, unit] of [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ] as const) {
    // From just under it, so that 999,960 is 1M and not 1000k.
    if (count < size * 0.9995) continue
    const scaled = count / size
    return `${scaled >= 9.95 ? Math.round(scaled) : Number(scaled.toFixed(1))}${unit}`
  }
  return String(count)
}

/** What a session used, in a sentence. This says nothing of what it cost, which a subscription may cover. */
export function tokensSaid(tokens: ModelTokens[]): string {
  const { read, cached, written, models } = tokenParts(tokens)
  return `${formatTokens(tokenTotal(tokens))} tokens so far: ${formatTokens(read)} read for the first time, ${formatTokens(cached)} read again from the cache and ${formatTokens(written)} written${models.length > 0 ? `, with ${models.join(' and ')}` : ''}.`
}

/** What was read for the first time, read again from the cache and written, and the models, the one that used most first. */
export function tokenParts(tokens: ModelTokens[]): { read: number; cached: number; written: number; models: string[] } {
  const sum = (of: (item: ModelTokens) => number) => tokens.reduce((total, item) => total + of(item), 0)
  return {
    read: sum((item) => item.input + item.cacheWrite),
    cached: sum((item) => item.cacheRead),
    written: sum((item) => item.output),
    models: [...tokens].sort((left, right) => tokenTotal([right]) - tokenTotal([left])).flatMap((item) => item.model || []),
  }
}
