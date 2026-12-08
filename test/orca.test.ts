import { describe, expect, it } from 'vitest'
import { sessionLinks } from '../src/shared/agents.ts'
import type { AgentSession } from '../src/shared/types.ts'
import {
  cardLine,
  launchedRun,
  launchedWorktree,
  orcaRepoFor,
  orcaSession,
  worktreeName,
  worktreeOf,
  worktreeOnBranch,
  type OrcaRead,
} from '../src/server/orca.ts'

const WORKTREE = 'repo-1::/Users/me/orca/workspaces/app/pr-7-ci-abc'

function session(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    provider: 'orca',
    agentId: WORKTREE,
    runId: 'chat-1',
    kind: 'ci',
    prompt: null,
    status: 'running',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: '2026-12-08T10:00:00Z',
    updatedAt: '2026-12-08T10:00:00Z',
    ...patch,
  }
}

describe('orcaRepoFor', () => {
  const repos = [
    { id: 'folder-1', path: '/work', kind: 'folder', gitRemoteIdentity: { canonicalKey: 'github.com/acme/app' } },
    { id: 'repo-1', path: '/code/app', kind: 'git', gitRemoteIdentity: { canonicalKey: 'github.com/Acme/App' } },
    { id: 'repo-2', path: '/code/web', kind: 'git', gitRemoteIdentity: null },
  ]

  it.each([
    ['matches the GitHub remote whatever its case, skipping folders', 'acme/app', 'repo-1'],
    ['finds nothing for a repository Orca does not have', 'acme/web', null],
  ])('%s', (_name, repo, want) => {
    expect(orcaRepoFor(repos, repo)?.id ?? null).toBe(want)
  })
})

describe('launch answers', () => {
  const created = {
    worktree: { id: WORKTREE, repoId: 'repo-1', path: '/Users/me/orca/workspaces/app/pr-7-ci-abc' },
    launch: { outcome: { kind: 'structured', handle: 'h-1', orcaSessionId: 'orca_session_id:chat-1' } },
  }

  it('reads the worktree id and the session id', () => {
    expect(launchedWorktree(created)).toBe(WORKTREE)
    expect(launchedRun(created)).toBe('chat-1')
  })

  it.each([
    ['keeps the handle of a terminal agent that has not reported yet', { launch: { outcome: { kind: 'terminal', handle: 'term_1' } } }, 'term:term_1'],
    ['has nothing to read by when Orca gave neither', { launch: { outcome: { kind: 'structured' } } }, null],
  ])('%s', (_name, launched, want) => {
    expect(launchedRun(launched)).toBe(want)
  })

  it('names each run apart, as a branch name can be', () => {
    expect(worktreeName({ number: 7 }, 'stack-threads', 1_700_000_000_000)).toBe('pr-7-stack-threads-loyw3v28')
  })
})

describe('orcaSession', () => {
  const now = '2026-12-08T11:00:00Z'
  const said = (state: string | undefined): OrcaRead => ({
    state,
    entries: [
      { kind: 'message', role: 'assistant', text: 'Looking at the checks.' },
      { kind: 'tool', role: undefined },
      { kind: 'message', role: 'assistant', text: ' Fixed the lint error and pushed. ' },
    ],
  })

  it.each([
    ['working', 'running', null],
    [undefined, 'running', null],
    ['blocked', 'waiting', 'Fixed the lint error and pushed.'],
    ['waiting', 'waiting', 'Fixed the lint error and pushed.'],
    ['done', 'finished', 'Fixed the lint error and pushed.'],
  ] as const)('reads %s as %s', (state, status, result) => {
    expect(orcaSession(session(), said(state), now)).toMatchObject({ status, result, updatedAt: now })
  })

  it('keeps the last reply when the newest read has none', () => {
    expect(orcaSession(session({ result: 'Earlier reply' }), { state: 'done', entries: [] }, now).result).toBe('Earlier reply')
  })
})

describe('Orca links', () => {
  it('has no address to open, since the server shows the worktree in Orca', () => {
    expect(sessionLinks(session())).toEqual({ webUrl: null, appUrl: null })
  })
})

describe('worktreeOnBranch', () => {
  const on = (id: string, patch: Record<string, unknown> = {}) => ({ id, branch: 'refs/heads/ada/fix', lastActivityAt: 1, ...patch })

  it.each([
    ['finds none when no worktree is on the branch', [on('a', { branch: 'refs/heads/main' })], null],
    ['skips an archived worktree', [on('a', { isArchived: true })], null],
    ['picks the most recently used', [on('a', { lastActivityAt: 1 }), on('b', { lastActivityAt: 5 })], 'b'],
    ['prefers another worktree to the main checkout', [on('main', { isMainWorktree: true, lastActivityAt: 9 }), on('b')], 'b'],
    ['takes the main checkout when it is the only one on the branch', [on('main', { isMainWorktree: true })], 'main'],
  ])('%s', (_name, worktrees, want) => {
    expect(worktreeOnBranch(worktrees, 'ada/fix')?.id ?? null).toBe(want)
  })
})

describe('worktreeOf', () => {
  it.each([
    ['a worktree made for the run', WORKTREE, WORKTREE],
    ['a run in a worktree it shares', `${WORKTREE}#run-mxeij77l`, WORKTREE],
  ])('reads %s', (_name, agentId, want) => {
    expect(worktreeOf(agentId)).toBe(want)
  })
})

describe('cardLine', () => {
  it.each([
    ['takes the first line without its markup', '## **Fixed** the `lint` step\n\nMore detail.', 'Fixed the lint step'],
    ['shortens a long line', 'x'.repeat(200), `${'x'.repeat(139)}…`],
  ])('%s', (_name, text, want) => {
    expect(cardLine(text)).toBe(want)
  })
})
