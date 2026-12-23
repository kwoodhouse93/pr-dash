import {
  agentBlocker,
  isAgentProvider,
  LOCAL_ENVIRONMENT,
  parseAgentRequest,
  PROMPT_LIMIT,
  providerEnabled,
  providerLabel,
  T3_CONNECTED_PATH,
  type ThreadFix,
} from '../../shared/agents.ts'
import { threadFix } from '../../shared/feedback.ts'
import type { AgentProviderId, PullRequest } from '../../shared/types.ts'
import { agentThreads } from '../agent-threads.ts'
import { STOPPED_KEPT_MS } from '../t3-threads.ts'
import { sessionKey } from '../../shared/agent-threads.ts'
import { agentChecks, launchAgent, wholeStackOf } from '../agents.ts'
import { messageOf, Refused } from '../errors.ts'
import { loadGithubToken } from '../github-client.ts'
import { fetchPullFeedback } from '../github-feedback.ts'
import { installedOrcaAgents, openOrcaWorktree, orcaEnvironments, replyToOrcaAgent } from '../orca.ts'
import { beginT3Connect, disconnectT3, finishT3Connect } from '../t3-mcp.ts'
import { t3Origins } from '../t3-remotes.ts'
import { type Answers, isTalkProvider, type SessionRef } from '../../shared/transcript.ts'
import { sessionImage } from '../session-images.ts'
import { readTalk, sendTalk, stopTalk } from '../session-talk.ts'
import { answerT3 } from '../t3-transcript.ts'
import { t3Environments, t3PairLink, t3RemotePairLink } from '../t3.ts'
import { listedPull, read, repoNamed, type Routes, tagged } from './http.ts'

/** How far back the Agents page is told what each session was doing. */
const RECENT_MS = 24 * 60 * 60_000

/** How the page names a session. */
type Named = { provider?: unknown; thread?: unknown; environment?: unknown }

function sessionOf({ provider, thread, environment }: Named): SessionRef {
  if (typeof thread !== 'string' || !thread || !isTalkProvider(provider)) throw new Refused('Say which session this is for.')
  return { provider, threadId: thread, environmentId: typeof environment === 'string' && environment ? environment : null }
}

export const agentRoutes: Routes = (app, db, { loopbackOnly, address, machines, t3Threads, cloudSessions, machineStreams, sessionTokens, caches, history }) => {
  app.post('/api/pulls/agents', async (c) => {
    const body = await read<{ key: string; provider: unknown }>(c)
    const parsed = parseAgentRequest(body)
    if (!body.key || !parsed) throw new Refused('A pull request and an agent kind are required.')
    if (body.provider != null && !isAgentProvider(body.provider)) throw new Refused('That is not an agent provider.')
    const listed = listedPull(db, body.key)
    // A stack's agent belongs to its bottom pull request, so only one runs on a stack at a time.
    const stack = parsed.kind === 'stack-threads' ? wholeStackOf(db, listed) : null
    const pr = stack?.[0] ?? listed
    // Fixing every thread reads them as they stand now, not as the browser last saw them.
    const unresolved = async (item: PullRequest) =>
      (await fetchPullFeedback(loadGithubToken(), item.repo, item.number)).threads.filter((thread) => !thread.isResolved).map(threadFix)
    const request =
      parsed.kind === 'threads'
        ? { ...parsed, threads: await unresolved(pr) }
        : parsed.kind === 'stack-threads' && stack
          ? { ...parsed, stack: await Promise.all(stack.map(async (item) => ({ pr: item, threads: await unresolved(item) }))) }
          : parsed.kind === 'thread' && parsed.thread.id && parsed.thread.comments.length === 0
            ? { ...parsed, thread: openThread(await unresolved(pr), parsed.thread.id) }
            : parsed
    const blocked = agentBlocker(pr, request)
    if (blocked) throw new Refused(blocked, 409)
    const session = await launchAgent(db, pr, request, body.provider ?? null)
    return c.json({ snapshot: db.snapshot(), agentId: session.agentId, provider: session.provider, url: session.url, environmentId: session.environmentId })
  })

  // The slow half of Settings' Agents card. The choices it sits beside come with the snapshot.
  app.get('/api/agents/checks', async (c) => c.json(await agentChecks(db)))

  // Without readers handed in, as in tests, no provider is asked. `shown` is the Agents page asking, which also shows what
  // each session is doing and has been.
  app.get('/api/agents/threads', (c) => {
    const open = machineStreams?.open()
    const snap = open?.size ? db.snapshot() : null
    const pulls = snap ? [...snap.pullRequests, ...snap.reviewPullRequests] : []
    const shown = c.req.query('shown') === '1'
    const answer = agentThreads(
      { t3: t3Threads, cloud: cloudSessions, open, pulls, tokens: sessionTokens, caches: caches?.() },
      t3Origins(),
      machines?.list() ?? [],
      db.agentRouting(),
      { activity: shown },
    )
    if (!shown || !history) return c.json(answer)
    // A stopped thread's program is closed, so what it used is as the history last saw it.
    const used = history.tokens(Date.now() - STOPPED_KEPT_MS)
    const stopped = answer.stopped?.map((thread) => ({ ...thread, tokens: used[sessionKey(thread.provider, thread.environmentId, thread.threadId)] }))
    return c.json({ ...answer, stopped, recent: history.recent(Date.now() - RECENT_MS) })
  })

  app.get('/api/agents/session', async (c) => {
    // A conversation can hold anything the agent read, so it is only given to a dashboard on this machine.
    if (!loopbackOnly) throw new Refused('Conversations are only shown when the dashboard runs on this machine.', 403)
    const { before, ...session } = c.req.query()
    return tagged(c, JSON.stringify(await readTalk(sessionOf(session), before ?? null)))
  })

  app.get('/api/agents/session/image', async (c) => {
    if (!loopbackOnly) throw new Refused('Conversations are only shown when the dashboard runs on this machine.', 403)
    const { src = '', ...named } = c.req.query()
    const { provider, threadId } = sessionOf(named)
    if (provider !== 't3') throw new Refused('Only images in T3 Code can be shown.')
    const { type, bytes } = await sessionImage(threadId, src)
    return c.body(new Uint8Array(bytes), 200, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=300' })
  })

  /** The session a message, an answer or a stop is for. It can set an agent to work, so like reading one it is only for a dashboard here. */
  const talkingTo = (body: Named) => {
    if (!loopbackOnly) throw new Refused('Sessions are only answered and stopped when the dashboard runs on this machine.', 403)
    return sessionOf(body)
  }

  app.post('/api/agents/session/message', async (c) => {
    const body = await read<Named & { text: unknown; sendId: unknown }>(c)
    const session = talkingTo(body)
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) throw new Refused('Write a message first.')
    if (text.length > PROMPT_LIMIT) throw new Refused(`Keep the message under ${PROMPT_LIMIT} characters.`)
    if (typeof body.sendId !== 'string' || !body.sendId) throw new Refused('The message has no id.')
    await sendTalk(session, text, body.sendId)
    return c.json({ sent: true })
  })

  app.post('/api/agents/session/stop', async (c) => {
    await stopTalk(talkingTo(await read<Named>(c)))
    return c.json({ stopped: true })
  })

  app.post('/api/agents/session/answer', async (c) => {
    const body = await read<Named & { requestId: unknown; answers: unknown }>(c)
    const { provider, ...thread } = talkingTo(body)
    if (provider !== 't3') throw new Refused('Only a T3 Code session asks questions that can be answered here.')
    if (typeof body.requestId !== 'string' || !body.requestId) throw new Refused('Say which question this answers.')
    if (!isAnswers(body.answers)) throw new Refused('Pick or write an answer first.')
    await answerT3(thread, body.requestId, body.answers)
    return c.json({ sent: true })
  })

  app.post('/api/agents', async (c) => {
    const { defaultProvider, fallbackProvider, defaultEnvironmentId, defaultOrcaAgent, defaultOrcaEnvironment, orcaCleanup, provider, enabled } = await read<{
      provider: unknown
      enabled: unknown
      defaultProvider: unknown
      fallbackProvider: unknown
      defaultEnvironmentId: unknown
      defaultOrcaAgent: unknown
      defaultOrcaEnvironment: unknown
      orcaCleanup: unknown
    }>(c)
    const routing = db.agentRouting()
    const mustBeOn = (id: AgentProviderId) => {
      if (!providerEnabled(routing, id)) throw new Refused(`${providerLabel(id)} is switched off. Switch it on first.`, 409)
    }
    if (enabled !== undefined) {
      if (!isAgentProvider(provider) || typeof enabled !== 'boolean') throw new Refused('Say which agent provider to switch on or off.')
      if (!enabled && routing.defaultProvider === provider)
        throw new Refused(`Agents start with ${providerLabel(provider)}. Choose another provider to start them with before switching it off.`, 409)
      db.setProviderEnabled(provider, enabled)
      // A provider that is off is not one to offer in another's place.
      if (!enabled && routing.fallbackProvider === provider) db.setFallbackProvider(null)
    } else if (orcaCleanup !== undefined) {
      if (typeof orcaCleanup !== 'boolean') throw new Refused('Say whether to remove the worktrees.')
      db.setOrcaCleanup(orcaCleanup)
    } else if (fallbackProvider !== undefined) {
      if (fallbackProvider !== null && !isAgentProvider(fallbackProvider)) throw new Refused('Pick an agent provider from the list.')
      if (fallbackProvider !== null) mustBeOn(fallbackProvider)
      db.setFallbackProvider(fallbackProvider)
    } else if (defaultOrcaEnvironment !== undefined) {
      db.setDefaultOrcaEnvironment(defaultOrcaEnvironment === null ? null : await pairedOrcaServer(defaultOrcaEnvironment))
    } else if (defaultOrcaAgent !== undefined) {
      db.setDefaultOrcaAgent(defaultOrcaAgent === null ? null : await installedOrcaAgent(defaultOrcaAgent))
    } else if (defaultEnvironmentId !== undefined) {
      db.setDefaultEnvironment(defaultEnvironmentId === null ? null : await linkedEnvironment(defaultEnvironmentId))
    } else {
      if (!isAgentProvider(defaultProvider)) throw new Refused('Pick an agent provider from the list.')
      mustBeOn(defaultProvider)
      db.setDefaultProvider(defaultProvider)
    }
    return c.json(db.snapshot())
  })

  app.post('/api/agents/t3/pair', async (c) => {
    // The link lets its holder into T3 Code on this machine, so it is only made for a dashboard that is on this machine too.
    if (!loopbackOnly) throw new Refused('Pairing with T3 Code is only offered when the dashboard runs on this machine.', 403)
    // With an environment, the pairing is with the T3 Code on that machine, made over SSH with the login given.
    const { environmentId, ssh, signIn } = await read<{ environmentId: unknown; ssh: unknown; signIn: unknown }>(c)
    if (environmentId === undefined) return c.json(await t3PairLink(signIn === true))
    if (typeof environmentId !== 'string' || typeof ssh !== 'string') throw new Refused('Give the environment and an SSH login for it.')
    return c.json(await t3RemotePairLink(environmentId, ssh.trim()))
  })

  app.post('/api/agents/t3/connect', async (c) => {
    // The sign-in runs threads in T3 Code on this machine, so like pairing it is only made for a dashboard here.
    if (!loopbackOnly) throw new Refused('Connecting to T3 Code is only offered when the dashboard runs on this machine.', 403)
    return c.json({ authorizeUrl: await beginT3Connect(`${address}${T3_CONNECTED_PATH}`) })
  })

  app.post('/api/agents/t3/disconnect', async (c) => {
    await disconnectT3()
    return c.json(db.snapshot())
  })

  app.get(T3_CONNECTED_PATH, async (c) => {
    const { code, state, error, error_description: said } = c.req.query()
    try {
      if (!code || !state) throw new Error(said || (error === 'access_denied' ? 'The request was turned down in T3 Code.' : 'T3 Code sent back no answer.'))
      await finishT3Connect(code, state)
      return c.html(connectedPage('PR Dash is connected to T3 Code', 'You can close this tab and go back to PR Dash.'))
    } catch (caught) {
      return c.html(connectedPage('PR Dash could not connect to T3 Code', messageOf(caught)), 400)
    }
  })

  app.post('/api/agents/orca/open', async (c) => {
    // This shows the worktree in the Orca app on the server's machine, so it is only offered when that is this one.
    if (!loopbackOnly) throw new Refused('Opening in Orca is only offered when the dashboard runs on this machine.', 403)
    const { agentId } = await read<{ agentId: unknown }>(c)
    const session = db.agentSessions().find((item) => item.session.provider === 'orca' && item.session.agentId === agentId)?.session
    if (!session) throw new Refused('That is not an Orca agent of yours.', 404)
    await openOrcaWorktree(session)
    return c.json({ opened: true })
  })

  app.post('/api/agents/orca/reply', async (c) => {
    if (!loopbackOnly) throw new Refused('Replying through Orca is only offered when the dashboard runs on this machine.', 403)
    const { agentId, text } = await read<{ agentId: unknown; text: unknown }>(c)
    const session = db.agentSessions().find((item) => item.session.provider === 'orca' && item.session.agentId === agentId)?.session
    if (!session) throw new Refused('That is not an Orca agent of yours.', 404)
    const body = typeof text === 'string' ? text.trim() : ''
    if (!body) throw new Refused('Write a reply first.')
    if (body.length > PROMPT_LIMIT) throw new Refused(`Keep the reply under ${PROMPT_LIMIT} characters.`)
    await replyToOrcaAgent(session, body)
    return c.json({ sent: true })
  })

  app.post('/api/agents/repo', async (c) => {
    const body = await read<{ repo: string; provider: unknown; checkout: unknown; environmentId: unknown; orcaAgent: unknown; orcaEnvironment: unknown }>(c)
    const repo = repoNamed(body.repo)
    if (!db.watchedRepos().includes(repo)) throw new Refused(`${repo} is not one of your repositories.`, 404)
    if (body.provider != null && !isAgentProvider(body.provider)) throw new Refused('Pick an agent provider from the list.')
    if (body.checkout != null && typeof body.checkout !== 'string') throw new Refused('Give the folder as text.')
    const checkout = body.checkout?.trim().slice(0, 1000) || null
    // Left out, the environment stays as it was. Null follows the default.
    const kept = db.repoAgents().get(repo)
    const asked = body.environmentId
    const environmentId =
      asked === undefined ? (kept?.environmentId ?? null) : asked === null || asked === LOCAL_ENVIRONMENT ? asked : await linkedEnvironment(asked)
    // Left out, the Orca agent and machine stay as they were too. Null follows the default.
    const orcaAgent = body.orcaAgent === undefined ? (kept?.orcaAgent ?? null) : body.orcaAgent === null ? null : await installedOrcaAgent(body.orcaAgent)
    const machine = body.orcaEnvironment
    const orcaEnvironment =
      machine === undefined ? (kept?.orcaEnvironment ?? null) : machine === null || machine === LOCAL_ENVIRONMENT ? machine : await pairedOrcaServer(machine)
    db.setRepoAgent(repo, { provider: body.provider ?? null, environmentId, checkout, orcaAgent, orcaEnvironment })
    return c.json(db.snapshot())
  })
}

/** The id, once T3 Code says it is linked to that environment. */
async function linkedEnvironment(id: unknown): Promise<string> {
  const linked = await t3Environments().catch((error) => {
    throw new Refused(`T3 Code could not say what it is linked to: ${messageOf(error)}`, 503)
  })
  if (typeof id !== 'string' || !linked.some((environment) => environment.id === id)) throw new Refused('Pick an environment T3 Code is linked to.')
  return id
}

function connectedPage(heading: string, detail: string): string {
  const text = (value: string) => value.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`)
  return `<!doctype html><meta charset="utf-8"><title>${text(heading)}</title><body style="font: 16px system-ui; margin: 15vh auto; max-width: 32em; padding: 0 16px"><h1 style="font-size: 20px">${text(heading)}</h1><p>${text(detail)}</p>`
}

/** The agent, once Orca says it is installed here. */
async function installedOrcaAgent(id: unknown): Promise<string> {
  if (typeof id !== 'string' || !(await installedOrcaAgents()).some((agent) => agent.id === id)) {
    throw new Refused('Pick an agent Orca has installed.')
  }
  return id
}

/** The id, once this machine's Orca says it is paired with that server. It need not answer now. */
async function pairedOrcaServer(id: unknown): Promise<string> {
  if (typeof id !== 'string' || !(await orcaEnvironments()).some((environment) => environment.id === id)) {
    throw new Refused('Pick a server Orca is paired with.')
  }
  return id
}

function openThread(threads: ThreadFix[], id: string): ThreadFix {
  const thread = threads.find((item) => item.id === id)
  if (!thread) throw new Refused('That review thread is resolved, or GitHub no longer lists it.', 409)
  return thread
}

const isAnswers = (value: unknown): value is Answers =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0 &&
  Object.values(value).every((answer) => typeof answer === 'string' || (Array.isArray(answer) && answer.every((part) => typeof part === 'string')))
