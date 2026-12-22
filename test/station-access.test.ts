import type { IncomingMessage } from 'node:http'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Sample } from '../src/shared/machines.ts'
import { type Access, createAccess, OWNER_KEPT_MS, OWNER_RETRY_MS, ownerOf } from '../src/station/access.ts'
import { createStation } from '../src/station/server.ts'

const from = (login?: string, remoteAddress = '127.0.0.1') =>
  ({ headers: login === undefined ? {} : { 'tailscale-user-login': login }, socket: { remoteAddress } }) as unknown as IncomingMessage

describe('who may read a station', () => {
  const access = createAccess({ allow: [' Grace@example.com ', ''], owner: async () => 'ada@example.com' })

  it('is the owner and whoever is allowed', async () => {
    expect(await access(from('ada@example.com'))).toBe('allowed')
    expect(await access(from('Ada@Example.com'))).toBe('allowed')
    expect(await access(from('grace@example.com'))).toBe('allowed')
    expect(await access(from('alan@example.com'))).toBe('refused')
  })

  it('is nobody without a login, or whose login Tailscale on this machine did not give', async () => {
    expect(await access(from())).toBe('refused')
    expect(await access(from(''))).toBe('refused')
    expect(await access(from('ada@example.com', '100.64.0.7'))).toBe('refused')
    expect(await access(from('ada@example.com', '::ffff:127.0.0.1'))).toBe('allowed')
  })

  it('asks for the owner once in a while, and again soon after no answer', async () => {
    let now = 0
    const owner = vi.fn<() => Promise<string | null>>().mockRejectedValueOnce(new Error('not running')).mockResolvedValue('ada@example.com')
    const asks = createAccess({ allow: ['grace@example.com'], owner, now: () => now })
    expect(await asks(from('ada@example.com'))).toBe('unknown')
    expect(await asks(from('ada@example.com'))).toBe('unknown')
    expect(await asks(from('grace@example.com'))).toBe('allowed')
    expect(owner).toHaveBeenCalledTimes(1)
    now = OWNER_RETRY_MS
    expect(await asks(from('ada@example.com'))).toBe('allowed')
    now += OWNER_KEPT_MS - 1
    await asks(from('ada@example.com'))
    expect(owner).toHaveBeenCalledTimes(2)
    now += 1
    await asks(from('ada@example.com'))
    expect(owner).toHaveBeenCalledTimes(3)
  })

  it('takes the owner from Tailscale, and none for a tagged machine', () => {
    const User = { 7: { LoginName: 'ada@example.com' } }
    expect(ownerOf({ Self: { UserID: 7 }, User })).toBe('ada@example.com')
    expect(ownerOf({ Self: { UserID: 7, Tags: ['tag:ci'] }, User })).toBeNull()
    expect(ownerOf({ Self: { UserID: 8 }, User })).toBeNull()
    expect(ownerOf(null)).toBeNull()
  })
})

describe('a station that refuses', () => {
  let server: Server | null = null
  afterEach(async () => {
    await new Promise((done) => (server ? server.close(done) : done(null)))
    server = null
  })

  async function statuses(access: Access) {
    const station = createStation({ access, sampler: { sample: async () => ({ at: 1 }) as Sample }, manifestPath: null })
    server = createServer(station.handle)
    await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const paths = ['/manifest', '/samples', '/worktrees', '/sessions', '/stream', '/nothing']
    return Promise.all(paths.map(async (path) => (await fetch(base + path)).status))
  }

  it('does so on every route', async () => {
    expect(await statuses(createAccess({ owner: async () => 'ada@example.com' }))).toEqual(Array(6).fill(403))
  })

  it('says it cannot tell when it does not know its owner', async () => {
    expect(await statuses(async () => 'unknown')).toEqual(Array(6).fill(503))
  })
})
