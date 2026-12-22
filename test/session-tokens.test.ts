import { describe, expect, it } from 'vitest'
import { createSessionTokens } from '../src/server/session-tokens.ts'
import type { T3LiveThread } from '../src/server/t3-threads.ts'
import type { MachineListing } from '../src/shared/machine-list.ts'
import type { OpenSession } from '../src/shared/machines.ts'
import { formatTokens, tokensSaid } from '../src/shared/tokens.ts'

const machines = [
  { id: 'local', name: 'This Mac', host: true, stationUrl: null },
  { id: 'devbox', name: 'devbox', host: false, stationUrl: 'https://devbox.example:7311' },
] as MachineListing[]
const origins = { env: 'https://devbox.example' }
const used = (output: number) => [{ model: 'opus', input: 1, cacheRead: 0, cacheWrite: 0, output }]
const thread = (threadId: string, worktree: string | null, environmentId: string | null = null) => ({ threadId, worktree, environmentId }) as T3LiveThread
const engine = (id: string, worktree: string, output: number, viaT3 = true) => ({ harness: 'claude', id, worktree, viaT3, tokens: used(output) }) as OpenSession
const outputs = (map: Map<string, { output: number }[]>) => Object.fromEntries([...map].map(([key, [item]]) => [key, item!.output]))

describe('what a T3 Code thread has used', () => {
  it('is what the programs in its worktree on its machine have, and not one opened there by hand', () => {
    const open = new Map([
      ['local', [engine('a', '/w/one', 5), engine('sub', '/w/one', 2), engine('hand', '/w/one', 100, false)]],
      ['devbox', [engine('b', '/w/one', 9)]],
    ])
    const threads = [thread('t1', '/w/one'), thread('t2', '/w/one', 'env'), thread('t3', null)]
    expect(outputs(createSessionTokens().ofThreads(threads, open, machines, origins))).toEqual({ 't3::t1': 7, 't3:env:t2': 9 })
  })

  it('is not told for two threads in one worktree', () => {
    const open = new Map([['local', [engine('a', '/w/one', 5)]]])
    expect(createSessionTokens().ofThreads([thread('t1', '/w/one'), thread('t2', '/w/one')], open, machines, origins).size).toBe(0)
  })

  it('is kept while its program is closed, and until its thread is gone', () => {
    const made = createSessionTokens()
    const read = (threads: T3LiveThread[], ...open: OpenSession[]) => outputs(made.ofThreads(threads, new Map([['local', open]]), machines, origins))
    const one = [thread('t1', '/w/one')]
    read(one, engine('a', '/w/one', 5))
    expect(read(one)).toEqual({ 't3::t1': 5 })
    // Nothing going at all is T3 Code not answering.
    expect(read([])).toEqual({})
    expect(read(one, engine('b', '/w/one', 3))).toEqual({ 't3::t1': 8 })
    read([thread('t2', '/w/two')])
    expect(read(one)).toEqual({})
  })
})

describe('saying it', () => {
  it('keeps counts short', () => {
    expect([940, 1000, 15_240, 999_960, 2_140_000, 48_000_000, 1.2e9].map(formatTokens)).toEqual(['940', '1k', '15k', '1M', '2.1M', '48M', '1.2B'])
  })

  it('tells the cache from the rest, and names the models by how much they did', () => {
    const tokens = [
      { model: 'haiku', input: 10, cacheRead: 0, cacheWrite: 0, output: 5 },
      { model: 'opus', input: 990, cacheRead: 100_000, cacheWrite: 4000, output: 1995 },
    ]
    expect(tokensSaid(tokens)).toBe('107k tokens so far: 5k read for the first time, 100k read again from the cache and 2k written, with opus and haiku.')
  })
})
