import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import {
  againProvider,
  againRequest,
  environmentFor,
  fallbackOrder,
  LOCAL_ENVIRONMENT,
  pairingCode,
  providerFor,
  strandedRepos,
  sessionActive,
  sessionLinks,
  leadingStatus,
  t3ThreadUrl,
} from '../src/shared/agents.ts'
import type { AgentSession } from '../src/shared/types.ts'
import { AgentRefused, AgentUnavailable, refreshSessions, type AgentProvider } from '../src/server/agent-provider.ts'
import { agentProviders, launchAgent } from '../src/server/agents.ts'
import { openDatabase } from '../src/server/db.ts'
import { t3Origin } from '../src/server/t3-home.ts'
import { parseRpc, readConnection, readPending, saveConnection, savePending } from '../src/server/t3-mcp.ts'
import { readRemotes, saveRemote } from '../src/server/t3-remotes.ts'
import { originRepo, remoteThread, remoteThreadLink, t3Organized, t3Projects, t3Session, worktreeNote } from '../src/server/t3.ts'
import { pullRequest } from './support/pull.ts'

function session(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    provider: 't3',
    agentId: 'mcp:thread-1',
    runId: 'run-1',
    kind: 'ci',
    prompt: null,
    status: 'creating',
    result: null,
    branch: null,
    environmentId: null,
    url: null,
    unreachableSince: null,
    createdAt: '2026-11-20T10:00:00Z',
    updatedAt: '2026-11-20T10:00:00Z',
    ...patch,
  }
}

function provider(id: AgentProvider['id'], read: AgentProvider['read']): AgentProvider {
  return { id, health: async () => ({ state: 'ready', detail: null }), start: async () => session(), read }
}

describe('agent routing', () => {
  it('uses the default unless the repository names another provider', () => {
    const routing = { defaultProvider: 't3' as const, repos: { 'acme/web': 'cursor' as const } }
    expect(providerFor(routing, 'acme/app')).toBe('t3')
    expect(providerFor(routing, 'acme/web')).toBe('cursor')
    expect(providerFor(undefined, 'acme/app')).toBe('cursor')
  })

  it("never uses a provider that is switched off: its repositories follow the default, and it is not offered in another's place", () => {
    const routing = {
      defaultProvider: 't3' as const,
      fallbackProvider: 'orca' as const,
      repos: { 'acme/web': 'orca' as const, 'acme/api': 'inspect' as const },
      disabledProviders: ['orca' as const],
    }
    expect(providerFor(routing, 'acme/web')).toBe('t3')
    expect(providerFor(routing, 'acme/api')).toBe('inspect')
    expect(strandedRepos(routing)).toEqual(['acme/web'])
    expect(strandedRepos({ ...routing, disabledProviders: [] })).toEqual([])
    expect(fallbackOrder(routing, 't3')).toEqual(['cursor', 'inspect'])
    expect(againProvider(routing, 'acme/api', 'inspect')).toBe('inspect')
  })

  it('refuses to start an agent with a provider that is switched off, and keeps the switch', async () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-agents-')), 'db.sqlite'))
    db.setDefaultProvider('t3')
    db.setProviderEnabled('cursor', false)
    db.setProviderEnabled('orca', false)
    expect(db.agentRouting().disabledProviders).toEqual(['cursor', 'orca'])
    const cursor = vi.spyOn(agentProviders.cursor, 'start')
    // Asked for by name, as a retry with another provider does.
    await expect(launchAgent(db, pullRequest(1), { kind: 'prompt', prompt: 'Fix it.' }, 'cursor')).rejects.toThrow('Grok Build is switched off in Settings.')
    expect(cursor).not.toHaveBeenCalled()
    // When the usual provider cannot start, one that is off is not offered, though it is ready.
    vi.spyOn(agentProviders.t3, 'start').mockRejectedValue(new AgentUnavailable('unreachable', 'T3 Code is not running.'))
    vi.spyOn(agentProviders.cursor, 'health').mockResolvedValue({ state: 'ready', detail: null })
    vi.spyOn(agentProviders.inspect, 'health').mockResolvedValue({ state: 'ready', detail: null })
    await expect(launchAgent(db, pullRequest(1), { kind: 'prompt', prompt: 'Fix it.' }, null)).rejects.toMatchObject({ provider: 't3', fallback: 'inspect' })
    db.setProviderEnabled('cursor', true)
    expect(db.agentRouting().disabledProviders).toEqual(['orca'])
    vi.restoreAllMocks()
  })

  it('offers the chosen fallback first, and never the provider that failed', () => {
    const routing = { defaultProvider: 't3' as const, repos: {} }
    expect(fallbackOrder(routing, 't3')).toEqual(['cursor', 'inspect', 'orca'])
    expect(fallbackOrder({ ...routing, fallbackProvider: 'inspect' }, 't3')).toEqual(['inspect', 'cursor', 'orca'])
    expect(fallbackOrder({ ...routing, fallbackProvider: 'inspect' }, 'inspect')).toEqual(['cursor', 't3', 'orca'])
  })

  it('tries a failed run again with the chosen fallback, or the usual provider when that is what failed', () => {
    const routing = { defaultProvider: 't3' as const, repos: { 'acme/web': 'orca' as const } }
    expect(againProvider(routing, 'acme/app', 't3')).toBe('t3')
    expect(againProvider({ ...routing, fallbackProvider: 'inspect' }, 'acme/app', 't3')).toBe('inspect')
    expect(againProvider({ ...routing, fallbackProvider: 'inspect' }, 'acme/web', 'inspect')).toBe('orca')
  })

  it('asks for the same work again, while it is still needed and nobody has', () => {
    const failed = session({ kind: 'prompt', prompt: 'Fix it.\n\nAll of it.', status: 'failed' })
    const pr = (over = {}) => ({ ...pullRequest(1), agentSessions: [failed], ...over })
    expect(againRequest(pr(), failed)).toEqual({ kind: 'prompt', prompt: 'Fix it.\n\nAll of it.' })
    expect(againRequest(pr(), { ...failed, status: 'finished' })).toBeNull()
    expect(againRequest(pr({ fromFork: true }), failed)).toBeNull()
    const later = { ...failed, agentId: 'later', createdAt: '2026-11-20T11:00:00Z' }
    expect(againRequest(pr({ agentSessions: [later, failed] }), failed)).toBeNull()
    expect(againRequest(pr({ agentSessions: [{ ...later, prompt: 'Something else' }, failed] }), failed)).not.toBeNull()

    const conflict = session({ kind: 'conflict', status: 'failed' })
    expect(againRequest(pr({ conflict: true }), conflict)).toEqual({ kind: 'conflict' })
    expect(againRequest(pr(), conflict)).toBeNull()

    const thread = session({ kind: 'thread', prompt: 'src/a.ts:12\n\nKeep the name.', threadId: 'PRRT_1', status: 'failed' })
    expect(againRequest(pr(), thread)).toMatchObject({ kind: 'thread', thread: { id: 'PRRT_1', path: 'src/a.ts:12', comments: [] }, prompt: 'Keep the name.' })
    expect(againRequest(pr(), { ...thread, threadId: null })).toBeNull()
  })

  it('keeps which review thread an agent was sent', async () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-agents-')), 'db.sqlite'))
    vi.spyOn(agentProviders.cursor, 'start').mockResolvedValue(session({ provider: 'cursor', kind: 'thread' }))
    const thread = {
      id: 'PRRT_1',
      path: 'a.ts',
      line: 1,
      startLine: null,
      url: null,
      outdated: false,
      diffHunk: null,
      truncated: false,
      comments: [{ author: 'ada', body: 'Why?' }],
    }
    await launchAgent(db, pullRequest(1), { kind: 'thread', thread, prompt: null }, null)
    expect(db.agentSessions()[0]?.session.threadId).toBe('PRRT_1')
    vi.restoreAllMocks()
  })

  it('offers the chosen fallback when it is ready, and another that is when it is not', async () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-agents-')), 'db.sqlite'))
    db.setDefaultProvider('t3')
    db.setFallbackProvider('inspect')
    vi.spyOn(agentProviders.t3, 'start').mockRejectedValue(new AgentUnavailable('unreachable', 'T3 Code is not running.'))
    vi.spyOn(agentProviders.cursor, 'health').mockResolvedValue({ state: 'ready', detail: null })
    const inspect = vi.spyOn(agentProviders.inspect, 'health').mockResolvedValue({ state: 'ready', detail: null })
    db.setRepoAgent('acme/app', { provider: null, environmentId: null, checkout: '/code/app', orcaAgent: null, orcaEnvironment: null })
    const pr = { ...pullRequest(1), key: 'acme/app#1', repo: 'acme/app' }
    const launch = () => launchAgent(db, pr, { kind: 'prompt', prompt: 'Fix it.' }, null)
    await expect(launch()).rejects.toMatchObject({ provider: 't3', fallback: 'inspect' })
    inspect.mockResolvedValue({ state: 'unconfigured', detail: 'No key.' })
    await expect(launch()).rejects.toMatchObject({ provider: 't3', fallback: 'cursor' })
    inspect.mockResolvedValue({ state: 'ready', detail: null })
    db.setDefaultProvider('cursor')
    const start = vi.spyOn(agentProviders.cursor, 'start').mockRejectedValue(new AgentRefused('Grok Build 429: Usage limit reached.'))
    await expect(launch()).rejects.toMatchObject({ message: 'Grok Build 429: Usage limit reached.', provider: 'cursor', fallback: 'inspect' })
    // Anything else may have started an agent, so no other is offered.
    start.mockRejectedValue(new Error('Grok Build started without returning an agent link.'))
    await expect(launch()).rejects.not.toHaveProperty('fallback')
    vi.restoreAllMocks()
  })

  it('stores the default, each repository choice, and drops a repository with nothing set', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-agents-')), 'db.sqlite'))
    expect(db.agentRouting()).toEqual({
      defaultProvider: 'cursor',
      fallbackProvider: null,
      repos: {},
      checkouts: {},
      environments: {},
      defaultEnvironmentId: null,
      orcaAgents: {},
      defaultOrcaAgent: null,
      orcaEnvironments: {},
      defaultOrcaEnvironment: null,
      orcaCleanup: true,
      disabledProviders: [],
    })
    db.setDefaultProvider('t3')
    db.setFallbackProvider('inspect')
    db.setRepoAgent('acme/app', { provider: null, environmentId: null, checkout: '~/code/app', orcaAgent: null, orcaEnvironment: null })
    db.setRepoAgent('acme/web', { provider: 'cursor', environmentId: 'env-1', checkout: null, orcaAgent: null, orcaEnvironment: null })
    db.setRepoAgent('acme/api', { provider: 'orca', environmentId: null, checkout: null, orcaAgent: 'codex', orcaEnvironment: null })
    db.setDefaultEnvironment('env-2')
    db.setDefaultOrcaAgent('claude')
    // Everything chosen goes with the routing, so Settings can show it without asking the providers.
    const routing = {
      defaultProvider: 't3',
      fallbackProvider: 'inspect',
      repos: { 'acme/web': 'cursor', 'acme/api': 'orca' },
      checkouts: { 'acme/app': '~/code/app' },
      environments: { 'acme/web': 'env-1' },
      defaultEnvironmentId: 'env-2',
      orcaAgents: { 'acme/api': 'codex' },
      defaultOrcaAgent: 'claude',
      orcaEnvironments: {},
      defaultOrcaEnvironment: null,
      orcaCleanup: true,
      disabledProviders: [],
    }
    expect(db.agentRouting()).toEqual(routing)
    expect(db.snapshot().agents).toEqual(routing)
    expect(db.repoAgents().get('acme/app')).toEqual({ provider: null, environmentId: null, checkout: '~/code/app', orcaAgent: null, orcaEnvironment: null })
    db.setRepoAgent('acme/app', { provider: null, environmentId: null, checkout: null, orcaAgent: null, orcaEnvironment: null })
    expect(db.repoAgents().has('acme/app')).toBe(false)
  })

  it('keeps the provider, environment, link and unreachable mark of a saved session', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-agents-')), 'db.sqlite'))
    db.saveAgentSession('acme/app#1', session({ environmentId: 'env-1', url: 'https://t3.example/thread' }))
    db.saveAgentSession('acme/app#1', session({ environmentId: 'env-1', url: 'https://t3.example/thread', unreachableSince: '2026-11-20T10:05:00Z' }))
    expect(db.agentSessions()[0]?.session).toMatchObject({
      provider: 't3',
      environmentId: 'env-1',
      url: 'https://t3.example/thread',
      unreachableSince: '2026-11-20T10:05:00Z',
    })
  })

  it('keeps how a saved session is filed in its provider’s app', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-agents-')), 'db.sqlite'))
    db.saveAgentSession('acme/app#1', session())
    expect(db.agentSessions()[0]?.session.organized).toBeNull()
    db.saveAgentSession('acme/app#1', session({ organized: { settled: true, snoozed: false, archived: false } }))
    expect(db.agentSessions()[0]?.session.organized).toEqual({ settled: true, snoozed: false, archived: false })
  })
})

describe('session status', () => {
  it('treats a session waiting for an answer as active and the first to show', () => {
    expect(sessionActive('waiting')).toBe(true)
    expect(leadingStatus(['finished', 'running', 'waiting'])).toBe('waiting')
  })

  it('links a T3 Code session to its thread once it has one', () => {
    expect(sessionLinks(session())).toEqual({ webUrl: null, appUrl: null })
    expect(sessionLinks(session({ url: 'https://t3.example/thread' })).webUrl).toBe('https://t3.example/thread')
    expect(sessionLinks(session({ provider: 'cursor', agentId: 'bc-1' })).webUrl).toBe('https://cursor.com/agents/bc-1')
  })
})

describe('T3 Code thread links', () => {
  const link = 'https://app.t3.codes/threads/env-1/mcp%3Athread-1'

  it('hands off to the T3 Code app until this browser is paired', () => {
    expect(sessionLinks(session({ url: link }))).toEqual({ webUrl: link, appUrl: null })
  })

  it('shows the thread from the T3 Code on this machine once paired, and keeps the hand-off', () => {
    expect(sessionLinks(session({ url: link }), 'http://127.0.0.1:3773')).toEqual({
      webUrl: 'http://127.0.0.1:3773/threads/env-1/mcp%3Athread-1',
      appUrl: link,
    })
  })

  it('has no local page for a session without a link, or a link that is not a thread', () => {
    expect(t3ThreadUrl('http://127.0.0.1:3773', null)).toBeNull()
    expect(t3ThreadUrl('http://127.0.0.1:3773', 'https://app.t3.codes/pair')).toBeNull()
    expect(t3ThreadUrl(null, link)).toBeNull()
  })

  it('reads where T3 Code answers from what it wrote when it started', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pr-dash-t3-'))
    expect(t3Origin(home)).toBeNull()
    mkdirSync(path.join(home, 'userdata'))
    writeFileSync(path.join(home, 'userdata', 'server-runtime.json'), JSON.stringify({ origin: 'http://127.0.0.1:3773', port: 3773 }))
    expect(t3Origin(home)).toBe('http://127.0.0.1:3773')
    writeFileSync(path.join(home, 'userdata', 'server-runtime.json'), JSON.stringify({ origin: 'file:///etc' }))
    expect(t3Origin(home)).toBeNull()
  })
})

describe('refreshing sessions', () => {
  it('marks a session whose provider is out of reach, without changing its status', async () => {
    const saved: AgentSession[] = []
    const down = provider('t3', async () => {
      throw new AgentUnavailable('unreachable', 'T3 Code is not running on this machine.')
    })
    await refreshSessions(
      { t3: down, cursor: down, inspect: down, orca: down },
      [{ prKey: 'acme/app#1', session: session({ status: 'running' }) }],
      (_key, next) => saved.push(next),
    )
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ status: 'running', updatedAt: '2026-11-20T10:00:00Z' })
    expect(saved[0]?.unreachableSince).toBeTruthy()
  })

  it('keeps the first time a provider stopped answering, and clears it once it answers', async () => {
    const saved: AgentSession[] = []
    const since = '2026-11-20T10:05:00Z'
    const down = provider('t3', async () => {
      throw new AgentUnavailable('unreachable', 'down')
    })
    const up = provider('t3', async (current) => ({ ...current, status: 'finished' }))
    const item = { prKey: 'acme/app#1', session: session({ status: 'running', unreachableSince: since }) }
    await refreshSessions({ t3: down, cursor: down, inspect: down, orca: down }, [item], (_key, next) => saved.push(next))
    expect(saved).toHaveLength(0)
    await refreshSessions({ t3: up, cursor: up, inspect: up, orca: up }, [item], (_key, next) => saved.push(next))
    expect(saved[0]).toMatchObject({ status: 'finished', unreachableSince: null })
  })

  it('leaves a session alone when its read fails for another reason', async () => {
    const saved: AgentSession[] = []
    const broken = provider('t3', async () => {
      throw new Error('unreadable')
    })
    await refreshSessions(
      { t3: broken, cursor: broken, inspect: broken, orca: broken },
      [{ prKey: 'acme/app#2', session: session({ status: 'running' }) }],
      (_key, next) => saved.push(next),
    )
    expect(saved).toHaveLength(0)
  })

  describe('a code tour that finishes', () => {
    const tour = 'Here it is.\n\n```pr-dash-tour\n{"summary":"Adds a check.","files":[],"steps":[]}\n```'
    const running = session({ kind: 'tour', status: 'running' })

    function settling(result: string | null, settle: AgentProvider['settle']) {
      const asked: string[] = []
      const t3: AgentProvider = {
        ...provider('t3', async (current) => ({ ...current, status: 'finished', result })),
        settle: async (current) => {
          asked.push(current.agentId)
          await settle?.(current)
        },
      }
      return { asked, providers: { t3, cursor: t3, inspect: t3, orca: t3 } }
    }

    it('settles its thread once the tour is written', async () => {
      const saved: AgentSession[] = []
      const { asked, providers } = settling(tour, async () => undefined)
      await refreshSessions(providers, [{ prKey: 'acme/app#1', session: running }], (_key, next) => saved.push(next))
      expect(asked).toEqual(['mcp:thread-1'])
      expect(saved[0]).toMatchObject({ status: 'finished', organized: { settled: true, snoozed: false, archived: false } })
    })

    it('leaves its thread alone when it wrote no tour, or ended before this read', async () => {
      const none = settling('I could not read the diff.', async () => undefined)
      await refreshSessions(none.providers, [{ prKey: 'acme/app#1', session: running }], () => undefined)
      expect(none.asked).toHaveLength(0)

      const ended = settling(tour, async () => undefined)
      await refreshSessions(
        ended.providers,
        [{ prKey: 'acme/app#1', session: session({ kind: 'tour', status: 'finished', updatedAt: new Date().toISOString() }) }],
        () => undefined,
      )
      expect(ended.asked).toHaveLength(0)
    })

    it('is still saved when its thread cannot be settled', async () => {
      const saved: AgentSession[] = []
      const { providers } = settling(tour, async () => {
        throw new AgentUnavailable('unconfigured', 'not signed in')
      })
      await refreshSessions(providers, [{ prKey: 'acme/app#1', session: running }], (_key, next) => saved.push(next))
      expect(saved[0]).toMatchObject({ status: 'finished' })
      expect(saved[0]?.organized?.settled).not.toBe(true)
    })
  })

  describe('a session that ended', () => {
    const at = Date.parse('2026-11-21T10:00:00Z')
    const ended = session({ status: 'finished', result: 'Done.' })

    it('is picked up again when its thread is continued', async () => {
      const saved: AgentSession[] = []
      const continued = provider('t3', async (current) => ({ ...current, status: 'running', runId: 'run-2', updatedAt: '2026-11-21T10:00:00Z' }))
      await refreshSessions(
        { t3: continued, cursor: continued, inspect: continued, orca: continued },
        [{ prKey: 'acme/app#1', session: ended }],
        (_key, next) => saved.push(next),
        at,
      )
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject({ status: 'running', runId: 'run-2', result: 'Done.' })
    })

    it('is not saved when nothing changed, so it keeps the time it last changed', async () => {
      const saved: AgentSession[] = []
      const still = provider('t3', async (current) => ({ ...current, updatedAt: '2026-11-21T10:00:00Z' }))
      await refreshSessions(
        { t3: still, cursor: still, inspect: still, orca: still },
        [{ prKey: 'acme/app#1', session: ended }],
        (_key, next) => saved.push(next),
        at,
      )
      expect(saved).toHaveLength(0)
    })

    it('is saved when it is settled in the provider’s app, keeping the time it last changed', async () => {
      const saved: AgentSession[] = []
      const settled = provider('t3', async (current) => ({
        ...current,
        organized: { settled: true, snoozed: false, archived: false },
        updatedAt: '2026-11-21T10:00:00Z',
      }))
      await refreshSessions(
        { t3: settled, cursor: settled, inspect: settled, orca: settled },
        [{ prKey: 'acme/app#1', session: ended }],
        (_key, next) => saved.push(next),
        at,
      )
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject({ organized: { settled: true }, updatedAt: ended.updatedAt })
      const again: AgentSession[] = []
      await refreshSessions(
        { t3: settled, cursor: settled, inspect: settled, orca: settled },
        [{ prKey: 'acme/app#1', session: saved[0]! }],
        (_key, next) => again.push(next),
        at,
      )
      expect(again).toHaveLength(0)
    })

    it('is not read once it is a week old, or once its thread is gone', async () => {
      let reads = 0
      const counting = provider('t3', async (current) => {
        reads += 1
        return current
      })
      await refreshSessions(
        { t3: counting, cursor: counting, inspect: counting, orca: counting },
        [
          { prKey: 'acme/app#1', session: session({ status: 'finished', updatedAt: '2026-11-14T09:00:00Z' }) },
          { prKey: 'acme/app#2', session: session({ status: 'expired' }) },
        ],
        () => undefined,
        at,
      )
      expect(reads).toBe(0)
    })

    it('is not marked out of date when its provider does not answer', async () => {
      const saved: AgentSession[] = []
      const down = provider('t3', async () => {
        throw new AgentUnavailable('unreachable', 'down')
      })
      await refreshSessions(
        { t3: down, cursor: down, inspect: down, orca: down },
        [{ prKey: 'acme/app#1', session: ended }],
        (_key, next) => saved.push(next),
        at,
      )
      expect(saved).toHaveLength(0)
    })
  })
})

describe('T3 Code threads', () => {
  const now = '2026-11-20T10:10:00Z'

  it('reads a finished thread: status, reply and link', () => {
    const next = t3Session(
      session(),
      {
        thread: { status: 'completed', link: 'https://t3.example/thread', latestRunId: 'run-1', activeRunId: null, pendingRequestCount: 0 },
        messages: [
          { role: 'user', runId: 'run-1', text: 'Fix it' },
          { role: 'assistant', runId: 'run-1', text: 'Fixed and pushed.' },
        ],
      },
      now,
    )
    expect(next).toMatchObject({ status: 'finished', result: 'Fixed and pushed.', url: 'https://t3.example/thread', updatedAt: now })
  })

  it('says a thread that failed without a reply could not run', () => {
    const next = t3Session(session(), { thread: { status: 'failed' }, messages: [{ role: 'user', text: 'Fix it' }] }, now)
    expect(next.status).toBe('failed')
    expect(next.result).toMatch(/could not run this thread/)
  })

  it('shows a thread with a pending request as waiting, with what it asked', () => {
    const next = t3Session(
      session(),
      { thread: { status: 'running', pendingRequestCount: 1, latestRunId: 'run-1' }, messages: [{ role: 'assistant', runId: 'run-1', text: 'May I push?' }] },
      now,
    )
    expect(next).toMatchObject({ status: 'waiting', result: 'May I push?' })
  })

  it('follows the latest run, and ignores a reply from an earlier one', () => {
    const next = t3Session(
      session({ result: null }),
      { thread: { status: 'running', latestRunId: 'run-2', activeRunId: 'run-2' }, messages: [{ role: 'assistant', runId: 'run-1', text: 'Old reply' }] },
      now,
    )
    expect(next).toMatchObject({ status: 'running', runId: 'run-2', result: null })
  })

  it('goes by the active run for a status it does not know', () => {
    expect(t3Session(session(), { thread: { status: 'compacting', activeRunId: 'run-1' } }, now).status).toBe('running')
    expect(t3Session(session(), { thread: { status: 'idle', activeRunId: null } }, now).status).toBe('finished')
    expect(t3Session(session(), { thread: { status: 'preparing' } }, now).status).toBe('creating')
  })

  it('reads the repository from a GitHub remote', () => {
    expect(originRepo('git@github.com:acme/app.git')).toBe('acme/app')
    expect(originRepo('https://github.com/acme/app')).toBe('acme/app')
    expect(originRepo('https://github.com/acme/app.git\n')).toBe('acme/app')
    expect(originRepo('https://gitlab.com/acme/app.git')).toBeNull()
  })

  it('tells the agent to push its new branch onto the pull request branch', () => {
    expect(worktreeNote('feat/login')).toContain('git push origin HEAD:feat/login')
  })

  it('lists the projects T3 Code has, newest first, without deleted or archived ones', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pr-dash-t3-'))
    mkdirSync(path.join(home, 'userdata'))
    const state = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'))
    state.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, archived_at TEXT);
      INSERT INTO projection_projects VALUES
        ('p1', 'app', '/code/app', '2026-11-01', NULL, NULL),
        ('p2', 'web', '/code/web', '2026-11-02', NULL, NULL),
        ('p3', 'gone', '/code/gone', '2026-11-03', '2026-11-04', NULL),
        ('p4', 'shelved', '/code/shelved', '2026-11-03', NULL, '2026-11-04');
    `)
    state.close()
    expect(t3Projects(home)).toEqual([
      { id: 'p2', title: 'web', root: '/code/web' },
      { id: 'p1', title: 'app', root: '/code/app' },
    ])
  })

  it('reads no projects when T3 Code has no state, or its state is not the shape expected', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pr-dash-t3-'))
    expect(t3Projects(home)).toEqual([])
    mkdirSync(path.join(home, 'userdata'))
    const state = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'))
    state.exec('CREATE TABLE something_else (id TEXT)')
    state.close()
    expect(t3Projects(home)).toEqual([])
  })
})

describe('how a T3 Code thread is filed', () => {
  const now = '2026-11-21T10:00:00Z'

  it('reads settled, snoozed and archived from the thread', () => {
    const next = t3Session(session(), { thread: { status: 'completed', settled: true, snoozed: false, archived: false } }, now)
    expect(next.organized).toEqual({ settled: true, snoozed: false, archived: false })
    expect(t3Session(session(), { thread: { status: 'completed', archived: true } }, now).organized).toEqual({ settled: false, snoozed: false, archived: true })
  })

  it('goes by when a snooze ends, so one that has run out no longer counts', () => {
    expect(t3Organized({ snoozed: true, snoozedUntil: '2026-11-21T12:00:00Z' }, now)?.snoozed).toBe(true)
    expect(t3Organized({ snoozed: true, snoozedUntil: '2026-11-21T09:00:00Z' }, now)?.snoozed).toBe(false)
  })

  it('is unknown from a T3 Code that does not say', () => {
    expect(t3Session(session(), { thread: { status: 'completed' } }, now).organized).toBeNull()
  })

  it('comes through from another environment', () => {
    const shown = remoteThread({ thread: { status: 'completed', settled: true, snoozed: false, snoozedUntil: null, archived: false } })
    expect(t3Session(session(), shown, now).organized).toEqual({ settled: true, snoozed: false, archived: false })
  })
})

describe('T3 Code threads on a linked environment', () => {
  it('runs a repository where it says, or else where the default says', () => {
    expect(environmentFor(null, null)).toBeNull()
    expect(environmentFor('env-1', null)).toBe('env-1')
    expect(environmentFor('env-1', LOCAL_ENVIRONMENT)).toBeNull()
    expect(environmentFor(null, 'env-2')).toBe('env-2')
    expect(environmentFor('env-1', 'env-2')).toBe('env-2')
  })

  it('stores the default environment without disturbing the default provider', () => {
    const db = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-agents-')), 'db.sqlite'))
    expect(db.defaultEnvironment()).toBeNull()
    db.setDefaultEnvironment('env-1')
    expect(db.defaultEnvironment()).toBe('env-1')
    expect(db.agentRouting().defaultProvider).toBe('cursor')
    db.setDefaultProvider('t3')
    expect(db.defaultEnvironment()).toBe('env-1')
    db.setDefaultEnvironment(null)
    expect(db.defaultEnvironment()).toBeNull()
    expect(db.agentRouting().defaultProvider).toBe('t3')
    // A repository held to this machine is kept, though it names no provider or folder.
    db.setRepoAgent('acme/app', { provider: null, environmentId: LOCAL_ENVIRONMENT, checkout: null, orcaAgent: null, orcaEnvironment: null })
    expect(db.repoAgents().get('acme/app')?.environmentId).toBe(LOCAL_ENVIRONMENT)
  })

  it('reads a thread there as it reads one here, taking the latest reply of the latest run', () => {
    const shown = remoteThread({
      thread: { status: 'completed', latestRunId: 'run-2', activeRunId: null, pendingRequestCount: 0 },
      // Oldest first, as T3 Code's messages view gives them. The position orders them.
      items: [
        { position: 0, type: 'user_message', runId: 'run-1', text: 'Fix it' },
        { position: 4, type: 'assistant_message', runId: 'run-1', text: 'Looking.' },
        { position: 9, type: 'user_message', runId: 'run-2', text: 'Try again' },
        { position: 12, type: 'assistant_message', runId: 'run-2', text: 'Checking one more file, then I will push.' },
        { position: 15, type: 'assistant_message', runId: 'run-2', text: 'Pushed the fix.' },
      ],
    })
    const link = remoteThreadLink('env-1', 'mcp:launch:abc')
    const read = t3Session(session({ environmentId: 'env-1', url: link, runId: 'run-1' }), shown, '2026-11-27T10:00:00Z')
    expect(read).toMatchObject({ status: 'finished', runId: 'run-2', result: 'Pushed the fix.', url: link })
    expect(t3Session(session(), remoteThread({ thread: { status: 'waiting', activeRunId: 'run-1' } })).status).toBe('waiting')
  })

  it('links such a thread to T3 Code, never to a page on this machine', () => {
    const link = remoteThreadLink('env-1', 'mcp:launch:abc')
    expect(link).toBe('https://app.t3.codes/threads/env-1/mcp%3Alaunch%3Aabc')
    // Once PR Dash knows where that machine's T3 Code answers, the link is the thread's page there.
    expect(remoteThreadLink('env-1', 'mcp:launch:abc', 'https://devbox.example.ts.net')).toBe('https://devbox.example.ts.net/threads/env-1/mcp%3Alaunch%3Aabc')
    expect(sessionLinks(session({ environmentId: 'env-1', url: link }), 'http://127.0.0.1:3773')).toEqual({ webUrl: link, appUrl: null })
  })

  it('takes the pairing code out of a pairing link', () => {
    expect(pairingCode('http://127.0.0.1:3773/pair#token=abc123')).toBe('abc123')
    expect(pairingCode('http://127.0.0.1:3773/pair')).toBeNull()
    expect(pairingCode('not a link')).toBeNull()
  })

  it('keeps its sign-in to T3 Code in a file only the user can read, until it runs out', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-t3-')), 'nested', 't3-connection.json')
    expect(readConnection(file)).toBeNull()
    const connection = { clientId: 'client-1', accessToken: 'secret', expiresAt: '2026-12-27T10:00:00.000Z' }
    saveConnection(connection, file)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readConnection(file, Date.parse('2026-12-01T00:00:00Z'))).toEqual(connection)
    expect(readConnection(file, Date.parse('2026-12-28T00:00:00Z'))).toBeNull()
    saveConnection(null, file)
    expect(readConnection(file)).toBeNull()
  })

  it('keeps a sign-in that was started on disk, so it outlives a restart of the server, for a quarter of an hour', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-t3-')), 't3-connect-pending.json')
    expect(readPending(file)).toBeNull()
    const at = Date.parse('2026-11-27T17:00:00Z')
    const started = {
      state: 'state-1',
      verifier: 'verifier-1',
      clientId: 'client-1',
      redirectUri: 'http://127.0.0.1:4317/agents/t3/connected',
      origin: 'http://127.0.0.1:3773',
      at,
    }
    savePending(started, file)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readPending(file, at + 60_000)).toEqual(started)
    expect(readPending(file, at + 16 * 60_000)).toBeNull()
    savePending(null, file)
    expect(readPending(file, at)).toBeNull()
  })

  it("remembers where another machine's T3 Code answers and the SSH login for it", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'pr-dash-t3-')), 'nested', 't3-environments.json')
    expect(readRemotes(file)).toEqual({})
    saveRemote('env-1', { origin: 'https://devbox.example.ts.net', ssh: 'dev@devbox' }, file)
    saveRemote('env-2', { origin: 'https://other.example.ts.net', ssh: 'me@other' }, file)
    expect(readRemotes(file)).toEqual({
      'env-1': { origin: 'https://devbox.example.ts.net', ssh: 'dev@devbox' },
      'env-2': { origin: 'https://other.example.ts.net', ssh: 'me@other' },
    })
  })

  it('reads a tool reply sent as JSON or as an event stream', () => {
    const reply = { jsonrpc: '2.0', id: 1, result: { structuredContent: { ok: true } } }
    expect(parseRpc(JSON.stringify(reply))).toEqual(reply)
    expect(parseRpc(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)).toEqual(reply)
    expect(parseRpc('<html>')).toBeNull()
  })
})
