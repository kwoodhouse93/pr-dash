import type { ModelTokens } from '../shared/machines.ts'

/** A provider may still be adding up a session's tokens as it ends, so one is read again until it has been over for this long. */
const SETTLED_MS = 2 * 60_000

export type CloudTokens = {
  /** What a session has used, read again until it is over. `endedAt` is null while it is going. Undefined where that cannot be told. */
  of(id: string, endedAt: number | null): Promise<ModelTokens[] | undefined>
  /** Forgets every session but these. */
  keep(ids: string[]): void
}

/** Cloud providers give tokens one session at a time and slowly, so what a session that is over has used is only read once. */
export function createCloudTokens(read: (id: string) => Promise<ModelTokens | null>, now: () => number = Date.now): CloudTokens {
  const known = new Map<string, { endedAt: number | null; readAt: number; tokens: ModelTokens[] | undefined }>()
  return {
    async of(id, endedAt) {
      const last = known.get(id)
      if (last && endedAt !== null && last.endedAt === endedAt && last.readAt > endedAt + SETTLED_MS) return last.tokens
      try {
        const readAt = now()
        const used = await read(id)
        const tokens = used && used.input + used.cacheRead + used.cacheWrite + used.output > 0 ? [used] : undefined
        known.set(id, { endedAt, readAt, tokens })
        return tokens
      } catch {
        // The session is worth listing without them.
        return last?.tokens
      }
    },
    keep(ids) {
      for (const id of known.keys()) if (!ids.includes(id)) known.delete(id)
    },
  }
}
