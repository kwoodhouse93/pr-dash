// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentChecks } from '../src/shared/agents.ts'
import type { AgentRouting, Snapshot } from '../src/shared/types.ts'
import { AgentProvider, useAgentLaunch, useAgentName } from '../src/web/agent-launch.tsx'
import { AgentSettingsPanel, RepoAgentSetting, useAgentSetup } from '../src/web/agent-settings.tsx'
import { api } from '../src/web/api.ts'

vi.mock('../src/web/api.ts', () => ({
  api: {
    agentChecks: vi.fn(),
    setDefaultAgent: vi.fn(),
    setFallbackAgent: vi.fn(),
    setDefaultEnvironment: vi.fn(),
    setDefaultOrcaAgent: vi.fn(),
    setDefaultOrcaEnvironment: vi.fn(),
    setOrcaCleanup: vi.fn(),
    setAgentProviderEnabled: vi.fn(),
    setRepoAgent: vi.fn(),
    pairT3: vi.fn(),
    t3SignInCode: vi.fn(),
    pairT3Remote: vi.fn(),
    connectT3: vi.fn(),
    disconnectT3: vi.fn(),
  },
}))

const toasts = vi.hoisted(() => ({ toastError: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('../src/web/toasts.tsx', () => toasts)

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const REPOS = ['acme/app', 'acme/web', 'acme/api']

/** What the snapshot carries: acme/web has a folder set by hand, acme/api leaves it to T3 Code's own project. */
function routing(patch: Partial<AgentRouting> = {}): AgentRouting {
  return {
    defaultProvider: 'cursor',
    repos: { 'acme/web': 't3', 'acme/api': 't3' },
    checkouts: { 'acme/web': '~/code/web' },
    environments: {},
    defaultEnvironmentId: null,
    ...patch,
  }
}

function checks(patch: Partial<AgentChecks> = {}): AgentChecks {
  return {
    t3Origin: 'http://127.0.0.1:3773',
    providers: [
      { id: 'cursor', health: { state: 'unconfigured', detail: 'Set CURSOR_API_KEY on the server to start Grok Build agents.' } },
      { id: 'inspect', health: { state: 'ready', detail: null } },
      { id: 't3', health: { state: 'ready', detail: 't3 v0.1.10' } },
      { id: 'orca', health: { state: 'unreachable', detail: 'Orca is not running on this machine. Start it, then try again.' } },
    ],
    t3: { connectedUntil: null, environments: [], environmentsProblem: null },
    orca: {
      agents: [
        { id: 'claude', name: 'Claude', default: true },
        { id: 'codex', name: 'Codex', default: false },
      ],
      environments: [],
    },
    repos: {
      'acme/app': { environmentId: null, project: null, checkout: null, checkoutProblem: null },
      'acme/web': { environmentId: null, project: null, checkout: '~/code/web', checkoutProblem: 'T3 Code has no project for ~/code/web.' },
      'acme/api': { environmentId: null, project: { title: 'api', folder: '~/code/api' }, checkout: null, checkoutProblem: null },
    },
    ...patch,
  }
}

/** The providers and each repository's agent as the app holds them: one setup between them, whose checks are kept outside and whose saved snapshot brings the new routing. */
function Panel({
  repos = REPOS,
  routing: initial = routing(),
  onSnapshot,
  ...rest
}: {
  repos?: string[]
  routing?: AgentRouting
  onSnapshot?: (snapshot: Snapshot) => void
  t3Origin?: string | null
  onT3Origin?: (origin: string | null) => void
  pairPrompt?: boolean
}) {
  const [answer, setAnswer] = useState<AgentChecks | null>(null)
  const [route, setRoute] = useState(initial)
  const setup = useAgentSetup({
    repos,
    routing: route,
    checks: answer,
    onChecks: setAnswer,
    onSnapshot: (snapshot) => {
      if (snapshot.agents) setRoute(snapshot.agents)
      onSnapshot?.(snapshot)
    },
  })
  return (
    <>
      <AgentSettingsPanel setup={setup} {...rest} />
      {repos.map((repo) => (
        <RepoAgentSetting key={repo} setup={setup} repo={repo} />
      ))}
    </>
  )
}

describe('agent settings and launch', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  async function render(node: React.ReactNode) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(node)
    })
  }

  it('shows each provider with its health, and what T3 Code still needs for a repository', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    await render(<Panel />)
    const health = [...document.querySelectorAll('.agent-provider')].map((row) => [
      row.getAttribute('data-state'),
      row.querySelector('.agent-health')?.textContent,
    ])
    expect(health).toEqual([
      ['unconfigured', 'Grok BuildNot set up'],
      ['ready', 'InspectReady'],
      ['ready', 'T3 Codet3 v0.1.10Ready'],
      ['unreachable', 'OrcaNot answering'],
    ])
    expect(document.querySelector('.agent-provider p')?.textContent).toBe('Set CURSOR_API_KEY on the server to start Grok Build agents.')
    const rows = [...document.querySelectorAll('.agent-repo')]
    // acme/app follows the default, Cursor, so it needs no folder.
    expect(rows[0]?.querySelector('.agent-problem')).toBeNull()
    expect(rows[1]?.querySelector('.agent-problem')?.textContent).toBe('T3 Code has no project for ~/code/web.')
    expect(rows[0]?.querySelector('.agent-folder')).toBeNull()
    // acme/web has a folder set here, which can be put back only to a T3 Code project it does not have.
    expect(rows[1]?.querySelector('.agent-folder')?.hasAttribute('data-set')).toBe(true)
    expect([...(rows[1]?.querySelectorAll('button') ?? [])].map((button) => button.textContent)).toEqual(['Change'])
    // acme/api has a T3 Code project, so it shows that and asks for nothing.
    expect(rows[2]?.querySelector('.agent-folder')?.textContent).toBe('~/code/api')
    expect(rows[2]?.querySelector('input')).toBeNull()
    expect(rows[2]?.querySelector('.agent-problem')).toBeNull()
  })

  const button = (within: ParentNode | null | undefined, label: string) =>
    [...(within?.querySelectorAll('button') ?? [])].find((found) => found.textContent === label) as HTMLElement
  const type = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  it('draws every line before the providers answer, and fills them in without adding any', async () => {
    let answer: (value: AgentChecks) => void = () => {}
    vi.mocked(api.agentChecks).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await render(<Panel />)
    const lines = () => ['.agent-provider', '.agent-repo', '.agent-pairing'].map((line) => document.querySelectorAll(line).length)
    expect(lines()).toEqual([4, 3, 1])
    expect([...document.querySelectorAll('.agent-health-state')].map((state) => state.textContent)).toEqual(Array(4).fill('Checking…'))
    // What was chosen is known already, so it shows and can be changed while the answer is on its way.
    expect([...document.querySelectorAll<HTMLSelectElement>('.agent-repo select')].map((select) => [select.value, select.disabled])).toEqual([
      ['', false],
      ['t3', false],
      ['t3', false],
    ])
    const rows = [...document.querySelectorAll('.agent-repo')]
    expect(rows[1]?.querySelector('.agent-folder')?.textContent).toBe('~/code/web')
    // Whether T3 Code has a project for acme/api is not known yet, so its folder is a placeholder.
    expect(rows[2]?.querySelector('.agent-folder')?.getAttribute('aria-busy')).toBe('true')
    expect(document.querySelector('.agent-problem')).toBeNull()
    await act(async () => answer(checks()))
    expect(lines()).toEqual([4, 3, 1])
    expect(rows[2]?.querySelector('.agent-folder')?.textContent).toBe('~/code/api')
  })

  it('holds a place for the environments before T3 Code answers, when one is already chosen', async () => {
    vi.mocked(api.agentChecks).mockReturnValue(new Promise(() => {}))
    await render(<Panel routing={routing({ defaultEnvironmentId: 'env-1' })} />)
    const fallback = document.querySelector<HTMLSelectElement>('[aria-label="Where T3 Code threads start"]')
    expect([fallback?.value, fallback?.disabled]).toEqual(['env-1', true])
    expect(document.querySelector('.agent-connection')?.textContent).toBe('Threads on other machines: checking…')
    expect(document.querySelector('.agent-connection')?.hasAttribute('data-flagged')).toBe(false)
    expect(document.querySelectorAll('.agent-repo [aria-label^="Where T3 Code threads start"]').length).toBe(2)
  })

  it('drops what T3 Code said about a folder once another folder is set, and asks about the new one', async () => {
    vi.mocked(api.agentChecks)
      .mockResolvedValueOnce(checks())
      .mockReturnValue(new Promise(() => {}))
    vi.mocked(api.setRepoAgent).mockResolvedValue({ agents: routing({ checkouts: { 'acme/web': '~/code/elsewhere' } }) } as Snapshot)
    await render(<Panel />)
    const row = document.querySelectorAll('.agent-repo')[1]
    expect(row?.querySelector('.agent-problem')).not.toBeNull()
    await act(async () => button(row, 'Change').click())
    await act(async () => type(row?.querySelector('input') as HTMLInputElement, '~/code/elsewhere'))
    await act(async () => button(row, 'Save').click())
    expect(row?.querySelector('.agent-folder')?.textContent).toBe('~/code/elsewhere')
    expect(row?.querySelector('.agent-problem')).toBeNull()
    expect(api.agentChecks).toHaveBeenCalledTimes(2)
  })

  const devbox = { id: 'env-1', label: 'devbox', host: 'devbox.example.ts.net', reachable: true, detail: null, ssh: null }

  it('says nothing about environments while T3 Code is linked to none', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    await render(<Panel />)
    expect(document.querySelector('[aria-label="Where T3 Code threads start"]')).toBeNull()
    expect(document.querySelector('.agent-repo [aria-label^="Where T3 Code threads start"]')).toBeNull()
    expect(document.body.textContent).not.toMatch(/Connect/)
  })

  it('picks where threads start, for every repository and for one', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks({ t3: { connectedUntil: '2026-12-27T10:00:00Z', environments: [devbox], environmentsProblem: null } }))
    vi.mocked(api.setDefaultEnvironment).mockResolvedValue({} as Snapshot)
    vi.mocked(api.setRepoAgent).mockResolvedValue({} as Snapshot)
    await render(<Panel />)
    const pick = (select: Element | null | undefined, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
      select?.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const fallback = document.querySelector('[aria-label="Where T3 Code threads start"]')
    expect([...(fallback?.querySelectorAll('option') ?? [])].map((option) => option.textContent)).toEqual(['This machine', 'devbox (devbox.example.ts.net)'])
    await act(async () => pick(fallback, 'env-1'))
    expect(api.setDefaultEnvironment).toHaveBeenCalledWith('env-1')
    const rows = [...document.querySelectorAll('.agent-repo')]
    // acme/app follows the default, Cursor, which runs in no environment.
    expect(rows[0]?.querySelector('[aria-label^="Where T3 Code threads start"]')).toBeNull()
    await act(async () => pick(rows[2]?.querySelector('[aria-label^="Where T3 Code threads start"]'), 'local'))
    expect(api.setRepoAgent).toHaveBeenCalledWith('acme/api', { provider: 't3', checkout: null, environmentId: 'local' })
    expect(document.querySelector('.agent-connection[data-state="connected"]')?.textContent).toMatch(/^Threads on other machines: connected until /)
  })

  it('picks the provider to offer when another cannot start', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    vi.mocked(api.setFallbackAgent).mockResolvedValue({ agents: routing({ fallbackProvider: 'inspect' }) } as Snapshot)
    await render(<Panel />)
    const select = () => document.querySelector<HTMLSelectElement>('[aria-label="Agent provider to offer when another cannot start"]')!
    expect(select().value).toBe('')
    await act(async () => {
      select().value = 'inspect'
      select().dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(api.setFallbackAgent).toHaveBeenCalledWith('inspect')
    expect(select().value).toBe('inspect')
  })

  it("picks which of Orca's agents runs, for every repository and for one", async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    vi.mocked(api.setDefaultOrcaAgent).mockResolvedValue({} as Snapshot)
    vi.mocked(api.setRepoAgent).mockResolvedValue({} as Snapshot)
    await render(<Panel routing={routing({ repos: { 'acme/web': 't3', 'acme/api': 'orca' }, defaultOrcaAgent: 'codex' })} />)
    const pick = (select: Element | null | undefined, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
      select?.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const options = (select: Element | null | undefined) => [...(select?.querySelectorAll('option') ?? [])].map((option) => option.textContent)
    const fallback = document.querySelector('[aria-label="Which agent Orca starts"]')
    expect(options(fallback)).toEqual(["Orca's default (Claude)", 'Claude', 'Codex'])
    await act(async () => pick(fallback, ''))
    expect(api.setDefaultOrcaAgent).toHaveBeenCalledWith(null)
    const rows = [...document.querySelectorAll('.agent-repo')]
    // Only a repository whose agents start in Orca chooses one of Orca's agents.
    expect(rows[0]?.querySelector('[aria-label^="Which agent Orca starts for"]')).toBeNull()
    const repo = rows[2]?.querySelector('[aria-label="Which agent Orca starts for acme/api"]')
    expect(options(repo)).toEqual(['Default (Codex)', 'Claude', 'Codex'])
    await act(async () => pick(repo, 'claude'))
    expect(api.setRepoAgent).toHaveBeenCalledWith('acme/api', { provider: 'orca', checkout: null, orcaAgent: 'claude' })
  })

  it('picks which machine runs Orca agents once Orca is paired with a server, and whether merged worktrees go', async () => {
    const devbox = { id: 'srv-1', name: 'Devbox', reachable: false, detail: 'The host did not answer.' }
    vi.mocked(api.agentChecks).mockResolvedValue(checks({ orca: { agents: [], environments: [devbox] } }))
    vi.mocked(api.setDefaultOrcaEnvironment).mockResolvedValue({} as Snapshot)
    vi.mocked(api.setOrcaCleanup).mockResolvedValue({} as Snapshot)
    vi.mocked(api.setRepoAgent).mockResolvedValue({} as Snapshot)
    await render(<Panel routing={routing({ repos: { 'acme/web': 't3', 'acme/api': 'orca' } })} />)
    const pick = (select: Element | null | undefined, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
      select?.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const options = (select: Element | null | undefined) => [...(select?.querySelectorAll('option') ?? [])].map((option) => option.textContent)
    const fallback = document.querySelector('[aria-label="Where Orca agents start"]')
    expect(options(fallback)).toEqual(['This machine', 'Devbox (not answering)'])
    await act(async () => pick(fallback, 'srv-1'))
    expect(api.setDefaultOrcaEnvironment).toHaveBeenCalledWith('srv-1')
    const rows = [...document.querySelectorAll('.agent-repo')]
    // T3 Code is linked to no environment, so only the Orca repository chooses where it runs.
    expect(rows[1]?.querySelector('[aria-label^="Where T3 Code threads start"]')).toBeNull()
    const repo = rows[2]?.querySelector('[aria-label="Where Orca agents start for acme/api"]')
    expect(options(repo)).toEqual(['Default', 'This machine', 'Devbox (not answering)'])
    await act(async () => pick(repo, 'local'))
    expect(api.setRepoAgent).toHaveBeenCalledWith('acme/api', { provider: 'orca', checkout: null, orcaEnvironment: 'local' })
    const cleanup = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Remove Orca worktrees once a pull request merges"]')!
    expect(cleanup.getAttribute('aria-checked')).toBe('true')
    await act(async () => cleanup.click())
    expect(api.setOrcaCleanup).toHaveBeenCalledWith(false)
  })

  it('offers no machine to choose while Orca is paired with none', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    await render(<Panel routing={routing({ repos: { 'acme/api': 'orca' } })} />)
    expect(document.querySelector('[aria-label="Where Orca agents start"]')).toBeNull()
    expect(document.querySelector('[aria-label^="Where Orca agents start for"]')).toBeNull()
  })

  it('shows the project a repository has on another environment, and no folder to set', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(
      checks({
        t3: { connectedUntil: null, environments: [devbox], environmentsProblem: null },
        repos: {
          'acme/api': { environmentId: 'env-1', project: { title: 'api', folder: '/data/code/api' }, checkout: null, checkoutProblem: null },
          'acme/web': { environmentId: 'env-1', project: null, checkout: '~/code/web', checkoutProblem: null },
          'acme/app': { environmentId: null, project: { title: 'app', folder: '~/code/app' }, checkout: null, checkoutProblem: null },
        },
      }),
    )
    const remote = routing({
      repos: { 'acme/api': 't3', 'acme/web': 't3', 'acme/app': 't3' },
      environments: { 'acme/app': 'local' },
      defaultEnvironmentId: 'env-1',
    })
    await render(<Panel repos={['acme/api', 'acme/web', 'acme/app']} routing={remote} />)
    const rows = [...document.querySelectorAll('.agent-repo')]
    expect(rows[0]?.querySelector('.agent-folder')?.textContent).toBe('/data/code/api')
    expect(button(rows[0], 'Change')).toBeUndefined()
    expect(rows[1]?.querySelector('.agent-folder')?.textContent).toBe('No project found on devbox')
    // Held to this machine, it keeps its folder and the way to change it.
    expect(button(rows[2], 'Change')).toBeDefined()
    // Threads start on the devbox and PR Dash is not signed in to T3 Code, so T3 Code is flagged.
    expect(document.querySelectorAll('.agent-provider')[2]?.hasAttribute('data-flagged')).toBe(true)
    expect(document.querySelector('.agent-connection[data-state="unconnected"][data-flagged]')?.textContent).toBe('Threads on other machines: not connected')
  })

  it('keeps what was chosen on show, and says why, when T3 Code cannot say what it is linked to', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(
      checks({ t3: { connectedUntil: '2026-12-27T10:00:00Z', environments: [], environmentsProblem: 'T3 Code did not answer in time.' } }),
    )
    await render(<Panel routing={routing({ defaultEnvironmentId: 'env-1', environments: { 'acme/api': 'local' } })} />)
    const fallback = document.querySelector<HTMLSelectElement>('[aria-label="Where T3 Code threads start"]')
    // Not being able to ask is not the same as the link being gone.
    expect(fallback?.selectedOptions[0]?.textContent).toBe('The environment chosen before')
    expect(fallback?.disabled).toBe(false)
    expect(document.body.textContent).toContain('T3 Code could not say what it is linked to: T3 Code did not answer in time.')
    expect(document.body.textContent).not.toMatch(/no longer linked/i)
    // Each repository still says where it runs, and can be moved.
    expect(document.querySelectorAll('.agent-repo [aria-label^="Where T3 Code threads start"]').length).toBe(2)
  })

  it('pairs with the T3 Code on another machine through an SSH login, and offers that login again', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks({ t3: { connectedUntil: '2026-12-27T10:00:00Z', environments: [devbox], environmentsProblem: null } }))
    vi.mocked(api.pairT3Remote).mockRejectedValueOnce(
      new Error('Tailscale wants this SSH login approved first. Open https://login.tailscale.com/a/abc123 and then pair again.'),
    )
    vi.mocked(api.pairT3Remote).mockResolvedValue({ pairUrl: 'https://devbox.example.ts.net/pair#token=xyz', origin: 'https://devbox.example.ts.net' })
    const tab = { location: { replace: vi.fn() }, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    await render(<Panel routing={routing({ defaultEnvironmentId: 'env-1' })} />)
    const line = [...document.querySelectorAll('.agent-provider-line')].find((found) => found.textContent?.startsWith('Open threads on devbox here'))
    await act(async () => button(line, 'Pair').click())
    const login = document.querySelector<HTMLInputElement>('[aria-label="SSH login for devbox"]')
    await act(async () => type(login as HTMLInputElement, ' dev@devbox.example.ts.net '))
    await act(async () => login?.form?.requestSubmit())
    // Tailscale holds the login until it is approved, which is a link to press, not an address to copy.
    expect(document.querySelector<HTMLAnchorElement>('.repo-error a')?.href).toBe('https://login.tailscale.com/a/abc123')
    expect(tab.close).toHaveBeenCalled()
    vi.mocked(api.agentChecks).mockResolvedValue(
      checks({ t3: { connectedUntil: '2026-12-27T10:00:00Z', environments: [{ ...devbox, ssh: 'dev@devbox.example.ts.net' }], environmentsProblem: null } }),
    )
    await act(async () => login?.form?.requestSubmit())
    expect(api.pairT3Remote).toHaveBeenLastCalledWith('env-1', 'dev@devbox.example.ts.net')
    expect(tab.location.replace).toHaveBeenCalledWith('https://devbox.example.ts.net/pair#token=xyz')
    expect(button(document, 'Pair again')).toBeDefined()
  })

  it('offers no pairing with a machine nothing runs on', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks({ t3: { connectedUntil: null, environments: [devbox], environmentsProblem: null } }))
    await render(<Panel />)
    expect(document.body.textContent).not.toMatch(/Open threads on devbox here/)
  })

  it('speaks of its sign-in to T3 Code only once a thread somewhere else needs it', async () => {
    // Everything runs on this machine, which needs no sign-in, so being without one is not mentioned.
    vi.mocked(api.agentChecks).mockResolvedValue(checks({ t3: { connectedUntil: null, environments: [devbox], environmentsProblem: null } }))
    await render(<Panel />)
    expect(document.querySelector('[aria-label="Where T3 Code threads start"]')).not.toBeNull()
    expect(document.querySelector('.agent-connection')).toBeNull()
    expect(button(document, 'Connect')).toBeUndefined()
  })

  const onDevbox = () => routing({ defaultEnvironmentId: 'env-1' })
  const signedOut = () => checks({ t3: { connectedUntil: null, environments: [devbox], environmentsProblem: null } })
  const signedIn = () => checks({ t3: { connectedUntil: '2026-12-27T10:00:00Z', environments: [devbox], environmentsProblem: null } })

  it('in a browser, opens the approval page, puts the pairing code on the clipboard and says so', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(signedOut())
    vi.mocked(api.connectT3).mockResolvedValue({ authorizeUrl: 'http://127.0.0.1:3773/oauth/mcp/authorize?x=1' })
    vi.mocked(api.t3SignInCode).mockResolvedValue({ pairUrl: 'http://127.0.0.1:3773/pair#token=abc123', origin: 'http://127.0.0.1:3773' })
    const tab = { location: { replace: vi.fn() }, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await render(<Panel routing={onDevbox()} />)
    await act(async () => button(document, 'Connect').click())
    expect(tab.location.replace).toHaveBeenCalledWith('http://127.0.0.1:3773/oauth/mcp/authorize?x=1')
    expect(writeText).toHaveBeenCalledWith('abc123')
    expect(toasts.toastSuccess).toHaveBeenCalledWith('If T3 Code asks for a pairing code, paste it. It is on your clipboard.')
    // The code is for T3 Code's page, so Settings does not show it.
    expect(document.body.textContent).not.toMatch(/abc123|Approve PR Dash/)
    // Coming back from that tab looks again.
    vi.mocked(api.agentChecks).mockResolvedValue(signedIn())
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(button(document, 'Disconnect')).toBeDefined()
    vi.unstubAllGlobals()
  })

  it('in the desktop app, leaves the pairing code to the window and looks again when the window says the sign-in ended', async () => {
    const page = window as { prDashDesktop?: boolean }
    page.prDashDesktop = true
    vi.mocked(api.agentChecks).mockResolvedValue(signedOut())
    vi.mocked(api.connectT3).mockResolvedValue({ authorizeUrl: 'http://127.0.0.1:3773/oauth/mcp/authorize?x=1' })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await render(<Panel routing={onDevbox()} />)
    await act(async () => button(document, 'Connect').click())
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:3773/oauth/mcp/authorize?x=1', '_blank')
    expect(api.t3SignInCode).not.toHaveBeenCalled()
    vi.mocked(api.agentChecks).mockResolvedValue(signedIn())
    await act(async () => {
      window.dispatchEvent(new CustomEvent('pr-dash:t3-connect', { detail: { ended: true, unanswered: false } }))
    })
    expect(document.querySelector('.agent-connection')?.textContent).toMatch(/^Threads on other machines: connected until /)
    delete page.prDashDesktop
  })

  it('changes a folder starting from the one in use, and cancels without saving', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    vi.mocked(api.setRepoAgent).mockResolvedValue({} as Snapshot)
    await render(<Panel />)
    const row = document.querySelectorAll('.agent-repo')[2]
    await act(async () => button(row, 'Change').click())
    const input = row?.querySelector('input') as HTMLInputElement
    expect(input.value).toBe('~/code/api')
    await act(async () => type(input, '~/elsewhere'))
    await act(async () => button(row, 'Cancel').click())
    expect(row?.querySelector('input')).toBeNull()
    expect(row?.querySelector('.agent-folder')?.textContent).toBe('~/code/api')
    expect(api.setRepoAgent).not.toHaveBeenCalled()

    await act(async () => button(row, 'Change').click())
    await act(async () => type(row?.querySelector('input') as HTMLInputElement, ' ~/elsewhere '))
    await act(async () => button(row, 'Save').click())
    expect(api.setRepoAgent).toHaveBeenCalledWith('acme/api', { provider: 't3', checkout: '~/elsewhere' })
  })

  it('resets a folder set here to the folder of the T3 Code project', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(
      checks({
        repos: { 'acme/api': { environmentId: null, project: { title: 'api', folder: '~/code/api' }, checkout: '~/elsewhere', checkoutProblem: null } },
      }),
    )
    vi.mocked(api.setRepoAgent).mockResolvedValue({} as Snapshot)
    await render(<Panel repos={['acme/api']} routing={routing({ checkouts: { 'acme/api': '~/elsewhere' } })} />)
    expect(document.querySelector('.agent-folder')?.textContent).toBe('~/elsewhere')
    await act(async () => button(document, 'Reset').click())
    expect(api.setRepoAgent).toHaveBeenCalledWith('acme/api', { provider: 't3', checkout: null })
  })

  it('flags T3 Code when this browser is not paired, unless the user chose not to be asked', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    const t3 = () => document.querySelectorAll('.agent-provider')[2]
    await render(<Panel repos={[]} />)
    expect(t3()?.hasAttribute('data-flagged')).toBe(true)
    expect(t3()?.querySelector('.agent-pairing')?.textContent).toBe('Not paired')
    act(() => root?.unmount())
    await render(<Panel repos={[]} pairPrompt={false} />)
    expect(t3()?.hasAttribute('data-flagged')).toBe(false)
    act(() => root?.unmount())
    await render(<Panel repos={[]} t3Origin="http://127.0.0.1:3773" />)
    expect(t3()?.hasAttribute('data-flagged')).toBe(false)
    act(() => root?.unmount())
    // T3 Code now answers somewhere else, so the pairing is flagged even when not asking to pair.
    await render(<Panel repos={[]} t3Origin="http://127.0.0.1:4000" pairPrompt={false} />)
    expect(t3()?.hasAttribute('data-flagged')).toBe(true)
    expect(t3()?.querySelector('.agent-pairing')?.textContent).toBe('Pairing out of date')
  })

  it('saves the default provider, passes the snapshot on, and then asks for the folder T3 Code needs', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    const snapshot = { agents: { defaultProvider: 't3', repos: {} } } as Snapshot
    vi.mocked(api.setDefaultAgent).mockResolvedValue(snapshot)
    const seen: Snapshot[] = []
    await render(<Panel onSnapshot={(snap) => seen.push(snap)} />)
    const t3 = [...document.querySelectorAll('.segmented button')].find((button) => button.textContent === 'T3 Code') as HTMLElement
    await act(async () => t3.click())
    expect(api.setDefaultAgent).toHaveBeenCalledWith('t3')
    expect(seen).toEqual([snapshot])
    expect(t3.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.agent-repo .agent-folder')?.textContent).toBe('No T3 Code project')
  })

  it('pairs this browser with T3 Code: opens the pairing link in a tab and remembers where T3 Code is', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    vi.mocked(api.pairT3).mockResolvedValue({ pairUrl: 'http://127.0.0.1:3773/pair#token=ABC', origin: 'http://127.0.0.1:3773' })
    const tab = { location: { replace: vi.fn() }, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const paired: (string | null)[] = []
    await render(<Panel repos={[]} onT3Origin={(origin) => paired.push(origin)} />)
    const pair = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Pair') as HTMLElement
    await act(async () => pair.click())
    expect(tab.location.replace).toHaveBeenCalledWith('http://127.0.0.1:3773/pair#token=ABC')
    expect(paired).toEqual(['http://127.0.0.1:3773'])
  })

  it('hands the pairing link to the desktop app without opening a tab first', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    vi.mocked(api.pairT3).mockResolvedValue({ pairUrl: 'http://127.0.0.1:3773/pair#token=ABC', origin: 'http://127.0.0.1:3773' })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    ;(window as { prDashDesktop?: boolean }).prDashDesktop = true
    const paired: (string | null)[] = []
    try {
      await render(<Panel repos={[]} onT3Origin={(origin) => paired.push(origin)} />)
      await act(async () => ([...document.querySelectorAll('button')].find((button) => button.textContent === 'Pair') as HTMLElement).click())
    } finally {
      delete (window as { prDashDesktop?: boolean }).prDashDesktop
    }
    // One call, with the link itself: the app pairs out of sight and opens nothing.
    expect(open.mock.calls).toEqual([['http://127.0.0.1:3773/pair#token=ABC', '_blank']])
    expect(paired).toEqual(['http://127.0.0.1:3773'])
  })

  it('takes a pairing code by hand when pairing by itself fails', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    vi.mocked(api.pairT3).mockRejectedValue(new Error('Pairing with T3 Code is only offered when the dashboard runs on this machine.'))
    const tab = { location: { replace: vi.fn() }, close: vi.fn() }
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const paired: (string | null)[] = []
    await render(<Panel repos={[]} onT3Origin={(origin) => paired.push(origin)} />)
    await act(async () => ([...document.querySelectorAll('button')].find((button) => button.textContent === 'Pair') as HTMLElement).click())
    expect(tab.close).toHaveBeenCalled()
    expect(document.querySelector('.repo-error')?.textContent).toMatch(/only offered/)
    expect(paired).toEqual([])
    const input = document.querySelector('input[aria-label="T3 Code pairing code"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' XYZ 1 ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => ([...document.querySelectorAll('button')].find((button) => button.textContent === 'Pair') as HTMLElement).click())
    expect(open).toHaveBeenLastCalledWith('http://127.0.0.1:3773/pair#token=XYZ%201', '_blank')
    expect(paired).toEqual(['http://127.0.0.1:3773'])
  })

  it('switches a provider off, strikes it from the choices, and says which repository follows the default meanwhile', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    const off = routing({ defaultProvider: 'inspect', repos: { 'acme/web': 't3' }, disabledProviders: ['t3'] })
    vi.mocked(api.setAgentProviderEnabled).mockResolvedValue({ agents: off } as Snapshot)
    await render(<Panel routing={routing({ defaultProvider: 'inspect', repos: { 'acme/web': 't3' } })} />)
    const use = (name: string) => document.querySelector(`[role="switch"][aria-label="Use ${name}"]`) as HTMLButtonElement
    // The one agents start with stays on, and one that is not set up has nothing to switch.
    expect([use('Inspect').disabled, use('Inspect').getAttribute('aria-checked')]).toEqual([true, 'true'])
    expect([use('Grok Build').disabled, use('Grok Build').getAttribute('aria-checked')]).toEqual([true, 'false'])
    expect(use('T3 Code').getAttribute('aria-checked')).toBe('true')
    await act(async () => use('T3 Code').click())
    expect(api.setAgentProviderEnabled).toHaveBeenCalledWith('t3', false)
    const t3 = document.querySelectorAll('.agent-provider')[2]
    expect(t3?.hasAttribute('data-off')).toBe(true)
    expect(t3?.querySelector('.agent-health-state')?.textContent).toBe('Switched off')
    expect(t3?.querySelector('.agent-stranded')?.textContent).toContain('acme/web is set to T3 Code, and uses Inspect while it is off.')
    const choice = [...document.querySelectorAll('[aria-label="Default agent provider"] button')].find((button) => button.textContent === 'T3 Code')
    expect((choice as HTMLButtonElement).disabled).toBe(true)
    // The repository keeps its choice, flagged, and cannot be newly set to a provider that is off.
    const select = document.querySelector('[aria-label="Agent provider for acme/web"]') as HTMLSelectElement
    expect(select.value).toBe('t3')
    expect(select.parentElement?.querySelector('.agent-off-note')?.textContent).toBe('Uses Inspect while it is off')
    expect([...select.options].find((option) => option.value === 't3')?.disabled).toBe(true)
  })

  it('only lets a provider that is ready be chosen to start agents, by default, as the fallback or for a repository', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    await render(<Panel routing={routing({ defaultProvider: 'inspect', repos: {} })} />)
    const choices = Object.fromEntries(
      [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Default agent provider"] button')].map((button) => [button.textContent, button]),
    )
    expect([choices['Grok Build']?.disabled, choices['Grok Build']?.title]).toEqual([true, 'Grok Build is not set up'])
    expect([choices.Orca?.disabled, choices.Orca?.title]).toEqual([true, 'Orca is not answering'])
    expect([choices.Inspect?.disabled, choices['T3 Code']?.disabled]).toEqual([false, false])
    const options = (label: string) =>
      [...(document.querySelector(`[aria-label="${label}"]`) as HTMLSelectElement).options]
        .filter((option) => option.disabled)
        .map((option) => option.textContent)
    expect(options('Agent provider to offer when another cannot start')).toEqual(['Grok Build (not set up)', 'Orca (not answering)'])
    expect(options('Agent provider for acme/web')).toEqual(['Grok Build (not set up)', 'Orca (not answering)'])
  })

  it('says a paired browser is paired, and forgets it when asked', async () => {
    vi.mocked(api.agentChecks).mockResolvedValue(checks())
    const paired: (string | null)[] = []
    await render(<Panel repos={[]} t3Origin="http://127.0.0.1:3773" onT3Origin={(origin) => paired.push(origin)} />)
    // Nothing starts with T3 Code and it needs nothing, so its card is shut and says so on its line.
    const head = document.querySelectorAll('.agent-provider')[2]?.querySelector('button.agent-scan') as HTMLElement
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(head.querySelector('.agent-summary')?.textContent).toBe('This machine · paired')
    await act(async () => head.click())
    expect(head.querySelector('.agent-summary')).toBeNull()
    expect(document.body.textContent).toContain('Paired with 127.0.0.1:3773')
    await act(async () => ([...document.querySelectorAll('button')].find((button) => button.textContent === 'Forget') as HTMLElement).click())
    expect(paired).toEqual([null])
  })

  function Launcher({ repo }: { repo: string }) {
    const { launch, error } = useAgentLaunch()
    const name = useAgentName(repo)
    return (
      <>
        <button type="button" onClick={() => void launch({ key: `${repo}#7` }, { kind: 'ci' })}>
          Investigate with {name}
        </button>
        <p className="error">{error}</p>
      </>
    )
  }

  it('starts a T3 Code agent without opening a tab', async () => {
    const open = vi.spyOn(window, 'open')
    const start = vi.fn(async () => ({ url: 'https://t3.example/thread' }))
    await render(
      <AgentProvider start={start} routing={{ defaultProvider: 'cursor', repos: { 'acme/web': 't3' } }}>
        <Launcher repo="acme/web" />
      </AgentProvider>,
    )
    const button = document.querySelector('button') as HTMLElement
    expect(button.textContent).toBe('Investigate with T3 Code')
    await act(async () => button.click())
    expect(start).toHaveBeenCalledWith('acme/web#7', { kind: 'ci' }, undefined)
    expect(open).not.toHaveBeenCalled()
    expect(toasts.toastSuccess).toHaveBeenCalledWith('Started in T3 Code. Follow it in the Agents column.')
  })

  it('opens a new T3 Code thread in a tab when this browser is paired with T3 Code', async () => {
    const tab = { document: { open() {}, write() {}, close() {} }, location: { replace: vi.fn() }, opener: null, close() {} }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const start = vi.fn(async () => ({ url: 'https://app.t3.codes/threads/env-1/mcp%3Athread-1' }))
    await render(
      <AgentProvider start={start} routing={{ defaultProvider: 't3', repos: {} }} t3Origin="http://127.0.0.1:3773">
        <Launcher repo="acme/web" />
      </AgentProvider>,
    )
    await act(async () => (document.querySelector('button') as HTMLElement).click())
    expect(tab.location.replace).toHaveBeenCalledWith('http://127.0.0.1:3773/threads/env-1/mcp%3Athread-1')
  })

  it('offers another provider when the chosen one is out of reach, and starts there only when asked', async () => {
    const tab = { document: { open() {}, write() {}, close() {} }, location: { replace: vi.fn() }, opener: null, close() {} }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const start = vi.fn(async (_key: string, _request: unknown, provider?: string) => {
      if (!provider) throw Object.assign(new Error('T3 Code is not running on this machine. Start it, then try again.'), { body: { fallback: 'cursor' } })
      return { url: 'https://cursor.com/agents/bc-1' }
    })
    await render(
      <AgentProvider start={start} routing={{ defaultProvider: 't3', repos: {} }}>
        <Launcher repo="acme/app" />
      </AgentProvider>,
    )
    await act(async () => (document.querySelector('button') as HTMLElement).click())
    expect(document.querySelector('.error')?.textContent).toMatch(/not running/)
    expect(start).toHaveBeenCalledTimes(1)
    const offer = toasts.toastError.mock.calls[0]?.[1] as { alsoOffer: { label: string; onClick: () => void } }
    expect(offer.alsoOffer.label).toBe('Use Grok Build instead')
    await act(async () => offer.alsoOffer.onClick())
    expect(start).toHaveBeenLastCalledWith('acme/app#7', { kind: 'ci' }, 'cursor')
    expect(tab.location.replace).toHaveBeenCalledWith('https://cursor.com/agents/bc-1')
  })
})
