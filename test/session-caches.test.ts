import { expect, it } from 'vitest'
import { threadCaches } from '../src/server/session-caches.ts'
import type { MachineListing } from '../src/shared/machine-list.ts'
import type { SessionCache } from '../src/shared/machines.ts'

const machines = [
  { id: 'local', host: true, stationUrl: null },
  { id: 'box', host: false, stationUrl: 'https://box.example.net:7311' },
] as MachineListing[]
const origins = { env: 'https://box.example.net' }
const cache = (session: string, worktree: string, at: number, tool = 'claude:t3-code'): SessionCache => ({
  session,
  tool,
  worktree,
  at,
  until: at + 60,
  tokens: 1,
})
const thread = (threadId: string, worktree: string | null, over = {}) => ({
  threadId,
  environmentId: null,
  worktree,
  createdAt: new Date(100).toISOString(),
  ...over,
})
const found = (threads: ReturnType<typeof thread>[], caches: Map<string, SessionCache[]>) =>
  Object.fromEntries([...threadCaches(threads, caches, machines, origins)].map(([key, item]) => [key, item.session]))

it('gives a thread the latest cache T3 Code left in its worktree, on its own machine', () => {
  const caches = new Map([
    ['local', [cache('early', '/a', 150), cache('late', '/a', 200), cache('terminal', '/a', 300, 'claude:cli')]],
    ['box', [cache('there', '/a', 200)]],
  ])
  expect(found([thread('t', '/a'), thread('r', '/a', { environmentId: 'env' })], caches)).toEqual({ 't3::t': 'late', 't3:env:r': 'there' })
})

it('leaves out what may be another thread’s, and a thread that was put away', () => {
  const caches = new Map([['local', [cache('shared', '/a', 200), cache('before', '/b', 50), cache('away', '/c', 200)]]])
  expect(found([thread('one', '/a'), thread('two', '/a'), thread('new', '/b'), thread('done', '/c', { settled: true }), thread('none', null)], caches)).toEqual(
    {},
  )
})
