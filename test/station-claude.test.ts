import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_READ_MS, createClaudeSampler, parseClaudeSessions } from '../src/station/claude-sessions.ts'

let dir = ''
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'pr-dash-claude-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const listed = (over: object = {}) => ({
  pid: 11,
  cwd: dir,
  kind: 'interactive',
  startedAt: 5000,
  sessionId: 's1',
  name: 'Fix the build',
  status: 'busy',
  ...over,
})

describe('what claude agents prints', () => {
  it('gives each session its worktree and branch from anywhere inside it', () => {
    mkdirSync(path.join(dir, '.git'))
    writeFileSync(path.join(dir, '.git/HEAD'), 'ref: refs/heads/fix/build\n')
    mkdirSync(path.join(dir, 'src'))
    expect(parseClaudeSessions(JSON.stringify([listed({ cwd: path.join(dir, 'src') })]), () => false)).toEqual([
      { harness: 'claude', id: 's1', title: 'Fix the build', status: 'working', worktree: dir, branch: 'fix/build', startedAt: 5000, viaT3: false },
    ])
  })

  it('tells waiting and idle from working, and names one with no name by its folder', () => {
    const text = JSON.stringify([listed({ status: 'waiting' }), listed({ status: 'idle' }), listed({ status: undefined, name: '' }), { pid: 'x' }])
    const sessions = parseClaudeSessions(text, (pid) => pid === 11)
    expect(sessions.map((session) => session.status)).toEqual(['waiting', 'idle', 'working'])
    expect(sessions[2]!.title).toBe(path.basename(dir))
    expect(sessions[0]!.viaT3).toBe(true)
  })

  it('refuses anything but a list', () => {
    expect(() => parseClaudeSessions('{}', () => false)).toThrow()
  })
})

describe('reading Claude Code sessions', () => {
  function sampler(list = vi.fn(async () => JSON.stringify([listed()]))) {
    const clock = { now: 0 }
    return { clock, list, made: createClaudeSampler({ dir, list, now: () => clock.now }) }
  }
  const open = (over: object = {}) => writeFileSync(path.join(dir, '11.json'), JSON.stringify({ entrypoint: 'cli', ...over }))

  it('does not run claude while no session is open', async () => {
    const { made, list } = sampler()
    writeFileSync(path.join(dir, '11.key'), 'secret')
    expect(await made.sample()).toEqual([])
    expect(list).not.toHaveBeenCalled()
  })

  it('runs claude again only when a session file changes or its answer is old', async () => {
    const { made, list, clock } = sampler()
    open()
    expect(await made.sample()).toMatchObject([{ id: 's1', viaT3: false }])
    await made.sample()
    expect(list).toHaveBeenCalledTimes(1)
    utimesSync(path.join(dir, '11.json'), 50, 50)
    await made.sample()
    expect(list).toHaveBeenCalledTimes(2)
    clock.now = CLAUDE_READ_MS
    await made.sample()
    expect(list).toHaveBeenCalledTimes(3)
    rmSync(path.join(dir, '11.json'))
    expect(await made.sample()).toEqual([])
  })

  it('knows a session T3 Code started', async () => {
    open({ entrypoint: 't3-code' })
    expect(await sampler().made.sample()).toMatchObject([{ viaT3: true }])
  })

  it('keeps what it knew when claude fails, and does not try again at once', async () => {
    const { made, list, clock } = sampler()
    open()
    await made.sample()
    clock.now = CLAUDE_READ_MS
    list.mockRejectedValueOnce(new Error('timed out'))
    await expect(made.sample()).rejects.toThrow('timed out')
    expect(await made.sample()).toHaveLength(1)
    expect(list).toHaveBeenCalledTimes(2)
  })
})
