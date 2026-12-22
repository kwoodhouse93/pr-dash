import { describe, expect, it } from 'vitest'
import { machineSessions, startedByHand, type SessionPlaces } from '../src/server/machine-sessions.ts'
import { HOST_MACHINE_ID, type MachineListing } from '../src/shared/machine-list.ts'
import type { OpenSession, WorktreeUsage } from '../src/shared/machines.ts'
import type { T3LiveThread } from '../src/server/t3-threads.ts'
import type { AgentSession } from '../src/shared/types.ts'
import { pullRequest } from './support/pull.ts'

const GB = 1024 ** 3

function machine(id: string, stationUrl: string | null, host = false): MachineListing {
  return {
    id,
    name: id === HOST_MACHINE_ID ? 'This Mac' : id,
    kind: 'devbox',
    host,
    manifest: null,
    stationUrl,
    shown: true,
    alert: true,
    power: null,
    powerCheckedAt: null,
    startedAt: null,
    manifestReadAt: null,
  }
}

const machines = [
  machine('devbox-kieron', 'https://devbox-kieron.tailae7780.ts.net:7311'),
  machine('Devbox-Ross', 'https://devbox-ross.tailae7780.ts.net:7311'),
  machine(HOST_MACHINE_ID, null, true),
]

const places: SessionPlaces = {
  t3Origins: { 'env-kieron': 'https://devbox-kieron.tailae7780.ts.net', 'env-gone': 'https://elsewhere.example.net' },
  orcaNames: { 'orca-1': 'devbox-ross', 'orca-2': 'laptop-of-someone' },
}

function session(over: Partial<AgentSession>): AgentSession {
  return {
    provider: 't3',
    agentId: `agent-${Math.random()}`,
    runId: 'run',
    kind: 'ci',
    prompt: null,
    status: 'running',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: '2026-12-22T09:00:00Z',
    updatedAt: '2026-12-22T09:00:00Z',
    ...over,
  }
}

function usage(branch: string | null, memoryGb: number, over: Partial<WorktreeUsage> = {}): WorktreeUsage {
  return { path: branch ? `/home/kieron/code/frontend-${branch}` : null, branch, kind: 'worktree', memoryBytes: memoryGb * GB, cpu: 0.1, ...over }
}

const place = (pulls: ReturnType<typeof pullRequest>[], worktrees: Record<string, WorktreeUsage[]> = {}, threads: T3LiveThread[] = []) =>
  machineSessions(machines, pulls, new Map(Object.entries(worktrees)), places, threads)

const thread = (over: Partial<T3LiveThread>): T3LiveThread => ({
  threadId: 'thread',
  environmentId: 'env-kieron',
  title: 'Tidy the ledger',
  status: 'working',
  pulls: [],
  worktree: null,
  url: null,
  createdAt: '2026-12-22T09:00:00Z',
  ...over,
})

describe('placing sessions on machines', () => {
  it('puts a T3 Code session on the machine whose station shares its environment’s host', () => {
    const placed = place([pullRequest(1, { agentSessions: [session({ environmentId: 'env-kieron' })] })])
    expect(placed.get('devbox-kieron')?.map((line) => [line.number, line.title, line.harness, line.status])).toEqual([[1, 'CI failure', 'T3 Code', 'working']])
    expect(placed.get(HOST_MACHINE_ID)).toEqual([])
  })

  it('leaves out a session in an environment no machine matches, and a cloud agent', () => {
    const placed = place([
      pullRequest(1, { agentSessions: [session({ environmentId: 'env-gone' }), session({ provider: 'cursor' }), session({ environmentId: 'env-unknown' })] }),
    ])
    expect([...placed.values()].flat()).toEqual([])
  })

  it('puts an Orca session on a paired server on the machine of the same name, whatever its case', () => {
    const placed = place([
      pullRequest(2, {
        agentSessions: [session({ provider: 'orca', environmentId: 'orca-1', status: 'waiting' }), session({ provider: 'orca', environmentId: 'orca-2' })],
      }),
    ])
    expect(placed.get('Devbox-Ross')?.map((line) => [line.number, line.harness, line.status])).toEqual([[2, 'Orca', 'waiting']])
    expect(placed.get(HOST_MACHINE_ID)).toEqual([])
  })

  it('puts a session on this machine on the host, and leaves out one that has stopped', () => {
    const placed = place([
      pullRequest(3, { agentSessions: [session({ kind: 'prompt', prompt: 'Tidy the tests\nand more' }), session({ status: 'finished' })] }),
    ])
    expect(placed.get(HOST_MACHINE_ID)?.map((line) => line.title)).toEqual(['Tidy the tests'])
  })

  it('gives a session the memory and CPU of the worktree on its branch, and lists the rest after it', () => {
    const placed = place([pullRequest(4, { agentSessions: [session({ environmentId: 'env-kieron', branch: 'branch-4' })] }), pullRequest(5)], {
      'devbox-kieron': [
        usage('branch-4', 3),
        usage('branch-5', 6),
        usage('feat/ledger-import', 1),
        { path: null, branch: null, kind: 'docker', memoryBytes: 2 * GB, cpu: 0.05 },
      ],
    })
    expect(placed.get('devbox-kieron')?.map((line) => [line.status, line.number, line.title, line.harness, line.memoryBytes! / GB])).toEqual([
      ['other', 5, 'Change 5', null, 6],
      ['working', 4, 'CI failure', 'T3 Code', 3],
      ['other', null, 'Docker', null, 2],
      ['other', null, 'feat/ledger-import', null, 1],
    ])
  })

  it('joins a worktree to the pull request in the repository its path names, when two share a branch', () => {
    const other = pullRequest(6, { repo: 'initech/backend', repoName: 'backend', key: 'initech/backend#6', headRef: 'fix' })
    const mine = pullRequest(7, { headRef: 'fix' })
    const placed = place([other, mine], { 'devbox-kieron': [usage('fix', 1, { path: '/home/kieron/worktrees/frontend/fix' })] })
    expect(placed.get('devbox-kieron')?.map((line) => line.number)).toEqual([7])
  })

  it('counts a session listed on two pull requests once', () => {
    const shared = session({ agentId: 'agent-stack' })
    expect(place([pullRequest(8, { agentSessions: [shared] }), pullRequest(9, { agentSessions: [shared] })]).get(HOST_MACHINE_ID)).toHaveLength(1)
  })
})

describe('T3 Code threads PR Dash did not start', () => {
  const lines = (placed: ReturnType<typeof place>, id = 'devbox-kieron') =>
    placed.get(id)?.map((line) => [line.status, line.number, line.title, line.memoryBytes === null ? null : line.memoryBytes / GB])

  it('are listed on their machine with the figures of the worktree they work in', () => {
    const placed = place([], { 'devbox-kieron': [usage('a', 2, { path: '/w/a' }), usage('b', 1, { path: '/w/b' })] }, [
      thread({ worktree: '/w/a' }),
      thread({ threadId: 'here', environmentId: null, title: 'On the Mac', status: 'waiting' }),
      thread({ threadId: 'gone', environmentId: 'env-gone' }),
    ])
    expect(lines(placed)).toEqual([
      ['working', null, 'Tidy the ledger', 2],
      ['other', null, 'b', 1],
    ])
    expect(lines(placed, HOST_MACHINE_ID)).toEqual([['waiting', null, 'On the Mac', null]])
  })

  it('are told apart by path when two worktrees are on one branch, before a branch is guessed from', () => {
    const pr = pullRequest(4, { agentSessions: [session({ environmentId: 'env-kieron', agentId: 'elsewhere' })] })
    const placed = place([pr], { 'devbox-kieron': [usage('branch-4', 3, { path: '/w/one' }), usage('branch-4', 1, { path: '/w/two' })] }, [
      thread({ worktree: '/w/one' }),
    ])
    expect(lines(placed)).toEqual([
      ['working', null, 'Tidy the ledger', 3],
      ['working', 4, 'CI failure', 1],
    ])
  })

  it('that PR Dash did start are listed once, by their path and with what T3 Code says of them now', () => {
    const pr = pullRequest(4, { agentSessions: [session({ environmentId: 'env-kieron', agentId: 'thread', status: 'waiting' })] })
    const placed = place([pr], { 'devbox-kieron': [usage('t3/new-branch', 2, { path: '/w/a' })] }, [thread({ worktree: '/w/a', status: 'paused' })])
    expect(lines(placed)).toEqual([['other', 4, 'CI failure', 2]])
  })

  it('show the pull request their worktree has checked out, or their only open one', () => {
    const pulls = [4, 5].map((number) => ({ repo: 'initech/frontend', number }))
    const worktrees = { 'devbox-kieron': [usage('branch-5', 2, { path: '/w/a' })] }
    expect(lines(place([pullRequest(5)], worktrees, [thread({ worktree: '/w/a', pulls })]))?.[0]?.[1]).toBe(5)
    expect(lines(place([], worktrees, [thread({ worktree: '/w/a', pulls })]))?.[0]?.[1]).toBeNull()
    expect(lines(place([], {}, [thread({ pulls: pulls.slice(0, 1) })]))?.[0]?.[1]).toBe(4)
  })
})

describe('Claude Code opened by hand', () => {
  const claude = (over: Partial<OpenSession> = {}): OpenSession => ({
    harness: 'claude',
    id: 's1',
    title: 'Fix the build',
    status: 'working',
    worktree: '/home/kieron/code/frontend-branch-4',
    branch: 'branch-4',
    startedAt: 1,
    viaT3: false,
    ...over,
  })
  const on = (...sessions: OpenSession[]) => new Map([['devbox-kieron', sessions]])
  const known = new Set(['devbox-kieron'])

  it('is listed on its machine with its pull request and its worktree’s memory', () => {
    const pulls = [pullRequest(4)]
    const worktrees = new Map([['devbox-kieron', [usage('branch-4', 3)]]])
    const placed = machineSessions(machines, pulls, worktrees, places, [], startedByHand(on(claude({ status: 'idle' })), pulls, known))
    expect(placed.get('devbox-kieron')).toMatchObject([{ harness: 'Claude Code', title: 'Fix the build', status: 'other', number: 4, memoryBytes: 3 * GB }])
  })

  it('does not take a checkout on main for a pull request from a fork’s main', () => {
    expect(startedByHand(on(claude({ branch: 'main' })), [pullRequest(9, { headRef: 'main', baseRef: 'main' })], known)[0]?.pull).toBeNull()
  })

  it('leaves out one T3 Code started where its threads are known, and keeps it where they are not', () => {
    const sessions = on(claude({ viaT3: true }))
    expect(startedByHand(sessions, [], known)).toEqual([])
    expect(startedByHand(sessions, [], new Set())).toHaveLength(1)
    expect(startedByHand(sessions, [pullRequest(4, { agentSessions: [session({ branch: 'branch-4' })] })], new Set())).toEqual([])
  })

  it('leaves out one an Orca agent runs on its branch, and not one beside a T3 Code agent or a stopped one', () => {
    const beside = (over: Partial<AgentSession>) =>
      startedByHand(on(claude()), [pullRequest(4, { agentSessions: [session({ branch: 'branch-4', ...over })] })], known)
    expect(beside({ provider: 'orca' })).toEqual([])
    expect(beside({ provider: 'orca', status: 'finished' })).toHaveLength(1)
    expect(beside({ provider: 't3' })).toHaveLength(1)
  })
})
