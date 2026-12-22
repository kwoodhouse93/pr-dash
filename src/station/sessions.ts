import type { OpenSession } from '../shared/machines.ts'
import { createClaudeSampler } from './claude-sessions.ts'
import { createCodexSampler } from './codex-sessions.ts'
import { createTokenCounter, type TokenCounter } from './tokens.ts'

export type SessionSampler = { sample(): Promise<OpenSession[]> }

/** How many reads in a row may fail before what was last known is dropped. */
const MAX_FAILURES = 3

/** The sessions of every program that can be read. One that cannot be read just now leaves the others' as they are. */
export function createSessionSampler(
  samplers: Record<string, SessionSampler> = { 'Claude Code': createClaudeSampler(), Codex: createCodexSampler() },
  tokens: TokenCounter = createTokenCounter(),
): SessionSampler {
  const known = new Map<string, { sessions: OpenSession[]; failures: number }>()
  return {
    async sample() {
      const read = Object.entries(samplers).map(async ([name, sampler]) => {
        try {
          const sessions = await sampler.sample()
          known.set(name, { sessions, failures: 0 })
          return sessions
        } catch (error) {
          const last = known.get(name) ?? { sessions: [], failures: 0 }
          const failures = last.failures + 1
          // Said once, since a program that cannot be read is tried again every few seconds.
          if (failures === 1) console.error(`sessions: reading ${name}'s failed`, error)
          const sessions = failures < MAX_FAILURES ? last.sessions : []
          known.set(name, { sessions, failures })
          return sessions
        }
      })
      return tokens.count((await Promise.all(read)).flat())
    },
  }
}
