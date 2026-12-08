import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSession } from '../src/shared/types.ts'
import { cleanUpOrcaWorktrees } from '../src/server/agents.ts'
import { openDatabase, type DashboardDb } from '../src/server/db.ts'

const NOW = Date.parse('2026-12-08T12:00:00Z')

function session(patch: Partial<AgentSession>): AgentSession {
  return {
    provider: 'orca',
    agentId: 'repo-1::/orca/pr-1-ci-a',
    runId: 'chat-1',
    kind: 'ci',
    prompt: null,
    status: 'finished',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: '2026-12-07T10:00:00Z',
    updatedAt: '2026-12-07T11:00:00Z',
    ...patch,
  }
}

describe('cleanUpOrcaWorktrees', () => {
  let dir: string
  let db: DashboardDb
  let file: string
  const before = process.env.ORCA_BIN

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-orca-'))
    file = path.join(dir, 'db.sqlite')
    db = openDatabase(file)
    // Stands in for the orca command: notes what it was asked, and refuses the worktree that has changes in it.
    const bin = path.join(dir, 'orca')
    writeFileSync(
      bin,
      `#!/bin/sh
echo "$@" >> "${path.join(dir, 'calls')}"
case "$*" in
  *dirty*) echo '{"ok":false,"error":{"code":"worktree_dirty","message":"has changes"}}'; exit 1 ;;
  *) echo '{"ok":true,"result":{}}' ;;
esac
`,
    )
    chmodSync(bin, 0o755)
    process.env.ORCA_BIN = bin
  })

  afterEach(() => {
    if (before === undefined) delete process.env.ORCA_BIN
    else process.env.ORCA_BIN = before
  })

  function departed(key: string, outcome: string, at: string) {
    const raw = new DatabaseSync(file)
    raw.prepare(`INSERT INTO departed_pulls (pr_key, list, outcome, at, pull_request) VALUES (?, 'mine', ?, ?, '{}')`).run(key, outcome, at)
    raw.close()
  }

  const calls = () => {
    try {
      return readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n')
    } catch {
      return []
    }
  }
  const statuses = () => Object.fromEntries(db.agentSessions().map(({ session: saved }) => [saved.agentId, saved.status]))

  it('removes the worktrees it made for a merged pull request, and nothing else', async () => {
    departed('acme/app#1', 'merged', '2026-12-08T10:00:00Z')
    departed('acme/app#2', 'closed', '2026-12-08T10:00:00Z')
    departed('acme/app#3', 'merged', '2026-12-01T10:00:00Z')
    db.saveAgentSession('acme/app#1', session({}))
    db.saveAgentSession('acme/app#1', session({ agentId: 'repo-1::/orca/mine#run-abc' }))
    db.saveAgentSession('acme/app#1', session({ agentId: 'repo-1::/orca/pr-1-prompt-b', status: 'running' }))
    db.saveAgentSession('acme/app#1', session({ agentId: 'repo-1::/orca/pr-1-dirty', environmentId: 'srv-1' }))
    db.saveAgentSession('acme/app#1', session({ provider: 't3', agentId: 'thread-1' }))
    db.saveAgentSession('acme/app#2', session({ agentId: 'repo-1::/orca/pr-2-ci-a' }))
    db.saveAgentSession('acme/app#3', session({ agentId: 'repo-1::/orca/pr-3-ci-a' }))

    await cleanUpOrcaWorktrees(db, NOW)

    expect(calls().sort()).toEqual([
      'worktree rm --worktree id:repo-1::/orca/pr-1-ci-a --delete-branch --json',
      'worktree rm --worktree id:repo-1::/orca/pr-1-dirty --delete-branch --environment srv-1 --json',
    ])
    expect(statuses()).toMatchObject({
      'repo-1::/orca/pr-1-ci-a': 'expired',
      // The user's own worktree, a run still at work, and a worktree Orca would not remove all stay.
      'repo-1::/orca/mine#run-abc': 'finished',
      'repo-1::/orca/pr-1-prompt-b': 'running',
      'repo-1::/orca/pr-1-dirty': 'finished',
      'repo-1::/orca/pr-2-ci-a': 'finished',
      'repo-1::/orca/pr-3-ci-a': 'finished',
    })
  })

  it('does nothing when turned off', async () => {
    departed('acme/app#1', 'merged', '2026-12-08T10:00:00Z')
    db.saveAgentSession('acme/app#1', session({}))
    db.setOrcaCleanup(false)
    await cleanUpOrcaWorktrees(db, NOW)
    expect(calls()).toEqual([])
  })
})
