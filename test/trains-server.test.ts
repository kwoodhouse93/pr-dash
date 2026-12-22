import { describe, expect, it } from 'vitest'
import type { KeptTrains } from '../src/server/kept-trains.ts'
import { createTrains } from '../src/server/trains.ts'
import type { TrainSource, TrainsSnapshot } from '../src/shared/trains.ts'
import type { DepartedPull } from '../src/shared/types.ts'

const REPO = 'acme/api'
const NOW = Date.parse('2026-12-15T12:00:00Z')

const config = {
  timezone: 'Europe/London',
  repos: {
    [REPO]: {
      defaultBranch: 'main',
      prodBranch: 'prod',
      slots: ['16:00'],
      verify: { workflow: 'verify.yml', jobs: ['test'] },
      releaseWorkflow: 'release.yml',
      holdWorkflow: 'release-hold.yml',
      cutWorkflow: 'release-train-cut.yml',
    },
  },
}

function merged(number: number): DepartedPull {
  return {
    key: `${REPO}#${number}`,
    repo: REPO,
    repoName: 'api',
    number,
    title: `PR ${number}`,
    url: `https://github.com/${REPO}/pull/${number}`,
    author: 'ada',
    list: 'mine',
    outcome: 'merged',
    at: new Date(NOW - 60 * 60 * 1000).toISOString(),
    linearIssues: [],
    initiativeIds: [],
    agentSessions: [],
  }
}

type Pull = { number: number; merged_at: string | null; merge_commit_sha: string | null; base: { ref: string }; head: { ref: string } }

/** A GitHub that answers the reads the trains make, from what each test sets. Prod is at p0; main has `commits` on top, oldest first. */
type Pending = { environment: { id: number; name: string }; current_user_can_approve: boolean }

type State = {
  commits: { sha: string; message: string }[]
  pulls: Pull[]
  verify: Record<string, 'success' | 'failure'>
  /** Commits whose staging run has not finished. */
  running?: string[]
  pending?: Pending[]
  /** The commit a train waits for approval on. */
  waiting?: string
  /** How many commits GitHub counts, when it is more than it lists. */
  total?: number
  hold?: { by: string; reason: string } | null
  /** How the cut workflow's run stands, once one was asked for. */
  cut?: { status: string; conclusion: string | null }
  /** When the train that waits was cut, 11:00 unless said. */
  waitingSince?: string
}

function github(state: State) {
  const reads: string[] = []
  const sent: { path: string; body: unknown }[] = []
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    if (init?.method === 'POST') {
      sent.push({ path, body: JSON.parse(String(init.body)) })
      if (path.endsWith('/release-train-cut.yml/dispatches')) return json({ workflow_run_id: 555, html_url: `https://github.com/${REPO}/actions/runs/555` })
      return new Response(null, { status: 204 })
    }
    if (path.endsWith('/pending_deployments')) return json(state.pending ?? [])
    reads.push(`${path}${url.search}`)
    if (path === '/repos/acme/config/contents/trains.json') return json({ content: Buffer.from(JSON.stringify(config)).toString('base64') })
    if (path === `/repos/${REPO}/actions/runs/555`) return json({ id: 555, created_at: '2026-12-15T12:00:01Z', ...state.cut })
    if (path === `/repos/${REPO}/git/ref/heads/prod`) return json({ object: { sha: 'p0' } })
    if (path === `/repos/${REPO}/actions/workflows/release.yml/runs`) {
      const run = {
        id: 900,
        head_branch: 'v2',
        head_sha: state.waiting,
        status: 'waiting',
        conclusion: null,
        html_url: '',
        created_at: state.waitingSince ?? '2026-12-15T11:00:00Z',
        updated_at: '2026-12-15T11:00:00Z',
      }
      return json({ workflow_runs: state.waiting ? [run] : [] })
    }
    if (path === `/repos/${REPO}/actions/variables/RELEASE_HOLD` && state.hold) return json({ value: JSON.stringify(state.hold) })
    if (path === `/repos/${REPO}/compare/prod...main`) {
      return json({
        total_commits: state.total ?? state.commits.length,
        commits: state.commits.map((commit) => ({ sha: commit.sha, commit: { message: commit.message, author: { name: 'ada' } } })),
      })
    }
    if (path === `/repos/${REPO}/actions/workflows/verify.yml/runs`) {
      const sha = url.searchParams.get('head_sha')!
      return json({
        workflow_runs: [
          {
            id: Number.parseInt(sha.replace(/\D/g, ''), 10) || 1,
            head_sha: sha,
            status: state.running?.includes(sha) ? 'in_progress' : 'completed',
            conclusion: state.verify[sha],
            html_url: `https://github.com/${REPO}/actions/runs/${sha}`,
            created_at: '2026-12-15T11:00:00Z',
          },
        ],
      })
    }
    const jobs = path.match(/\/actions\/runs\/(\d+)\/jobs$/)
    if (jobs) {
      const sha = state.commits.find((commit) => (Number.parseInt(commit.sha.replace(/\D/g, ''), 10) || 1) === Number(jobs[1]))?.sha ?? ''
      const conclusion = state.verify[sha] ?? 'success'
      return json({ jobs: [{ name: 'test', status: 'completed', conclusion, html_url: `https://github.com/${REPO}/actions/runs/${jobs[1]}/job/1` }] })
    }
    const pull = path.match(new RegExp(`^/repos/${REPO}/pulls/(\\d+)$`))
    if (pull) {
      const found = state.pulls.find((item) => item.number === Number(pull[1]))
      return found ? json(found) : new Response('', { status: 404 })
    }
    if (path === `/repos/${REPO}/pulls`) {
      const head = url.searchParams.get('head')!.split(':')[1]
      return json(state.pulls.filter((item) => item.head.ref === head))
    }
    return new Response('', { status: 404 })
  }
  return { fetcher, reads, sent }
}

function trains(gh: ReturnType<typeof github>, departed: DepartedPull[], clock = { now: NOW }, keep?: KeptTrains, path = 'trains.json') {
  const source: TrainSource = { repo: 'acme/config', path }
  return createTrains({
    db: { trainSource: () => source, setTrainSource: () => {}, snapshot: () => ({ departed }) },
    token: () => 'token',
    keep,
    fetch: gh.fetcher as typeof fetch,
    now: () => clock.now,
  })
}

const pull = (number: number, over: Partial<Pull> = {}): Pull => ({
  number,
  merged_at: '2026-12-15T11:00:00Z',
  merge_commit_sha: null,
  base: { ref: 'main' },
  head: { ref: `branch-${number}` },
  ...over,
})

describe('the trains read', () => {
  it('finds a pull request by its merge commit when its title carries no number, so it is not called live', async () => {
    const gh = github({
      commits: [{ sha: 'c1', message: 'An edited squash title' }],
      pulls: [pull(7, { merge_commit_sha: 'c1' })],
      verify: { c1: 'failure' },
    })
    const snapshot = await trains(gh, [merged(7)]).read()
    expect(snapshot.shipping[0]).toMatchObject({ number: 7, status: 'failed' })
  })

  it('calls a pull request live when its commit has left the branch for production', async () => {
    const gh = github({ commits: [], pulls: [pull(7, { merge_commit_sha: 'c1' })], verify: {} })
    const snapshot = await trains(gh, [merged(7)]).read()
    expect(snapshot.shipping[0]?.status).toBe('live')
  })

  it('picks up a rerun that passed after its checks failed', async () => {
    const state = {
      commits: [{ sha: 'c1', message: 'Fix checkout (#7)' }],
      pulls: [pull(7)],
      verify: { c1: 'failure' } as Record<string, 'success' | 'failure'>,
    }
    const gh = github(state)
    const clock = { now: NOW }
    const read = trains(gh, [merged(7)], clock)
    expect((await read.read()).shipping[0]?.status).toBe('failed')
    state.verify.c1 = 'success'
    clock.now += 60_000
    expect((await read.read()).shipping[0]?.status).toBe('ready')
  })

  it('gives a pull request merged into another one the place of the one it merged into, up the stack', async () => {
    const gh = github({
      commits: [{ sha: 'c1', message: 'Bottom of the stack (#5)' }],
      pulls: [pull(5), pull(6, { base: { ref: 'branch-5' } }), pull(7, { base: { ref: 'branch-6' } })],
      verify: { c1: 'success' },
    })
    const snapshot = await trains(gh, [merged(7)]).read()
    expect(snapshot.shipping[0]).toMatchObject({ number: 7, status: 'ready' })
  })

  it('says which pull request one is waiting on when it merged into one still open', async () => {
    const gh = github({
      commits: [],
      pulls: [pull(5, { merged_at: null }), pull(7, { base: { ref: 'branch-5' } })],
      verify: {},
    })
    const snapshot = await trains(gh, [merged(7)]).read()
    expect(snapshot.shipping[0]).toMatchObject({ status: 'unknown', detail: 'It merged into #5, which is not merged yet.' })
  })

  describe('what the next train carries', () => {
    const commits = [1, 2, 3, 4].map((number) => ({ sha: `c${number}`, message: `Change ${number} (#${number})` }))
    const nextOf = async (state: Partial<State>) => {
      const snapshot = await trains(github({ commits, pulls: [], verify: {}, ...state }), []).read()
      const next = snapshot.lines[0]!.next
      return next && { ready: next.ready.map((item) => item.number), staging: next.staging.map((item) => [item.number, item.check?.state]) }
    }
    const verify = { c1: 'success', c2: 'failure', c3: 'success', c4: 'failure' } as const

    it.each([
      { name: 'everything up to the newest commit that passed staging', state: { verify }, want: { ready: [3, 2, 1], staging: [[4, 'failed']] } },
      { name: 'only what came after the train under way', state: { verify, waiting: 'c2' }, want: { ready: [3], staging: [[4, 'failed']] } },
      {
        name: 'nothing yet when all that came after the train failed',
        state: { verify, waiting: 'c3' },
        want: { ready: [], staging: [[4, 'failed']] },
      },
      { name: 'nothing when there are no commits', state: { commits: [] }, want: { ready: [], staging: [] } },
      { name: 'no answer when GitHub did not list every commit', state: { verify, total: 300 }, want: null },
    ])('is $name', async ({ state, want }) => {
      expect(await nextOf(state)).toEqual(want)
    })
  })
})

describe('the last read, kept for the next start', () => {
  const memory = () => {
    let text = 'null'
    const keep: KeptTrains = {
      read: () => JSON.parse(text) as TrainsSnapshot | null,
      write: (snapshot) => {
        text = JSON.stringify(snapshot)
      },
    }
    return keep
  }
  const state: State = { commits: [{ sha: 'c1', message: 'Fix checkout (#7)' }], pulls: [pull(7)], verify: { c1: 'success' } }

  it('is given by a new start without asking GitHub, marked as kept', async () => {
    const keep = memory()
    const before = await trains(github(state), [merged(7)], undefined, keep).read()
    const gh = github(state)
    expect(trains(gh, [], undefined, keep).kept()).toEqual({ ...before, kept: true })
    expect(gh.reads).toEqual([])
  })

  it('is not given for another config', async () => {
    const keep = memory()
    await trains(github(state), [], undefined, keep).read()
    expect(trains(github(state), [], undefined, keep, 'other.json').kept()).toBeNull()
  })

  it('is not replaced by a read that failed', async () => {
    const keep = memory()
    await trains(github(state), [], undefined, keep).read()
    const down = { ...github(state), fetcher: async () => new Response('', { status: 500 }) }
    const after = trains(down, [], undefined, keep)
    expect((await after.read()).error).not.toBeNull()
    expect(after.kept()?.lines).toHaveLength(1)
  })

  it('fills in what an older version did not keep', async () => {
    const keep = memory()
    const before = await trains(github(state), [], undefined, keep).read()
    const { recent: _, ...old } = before.lines[0]!
    keep.write({ ...before, lines: [old as (typeof before.lines)[number]] })
    expect(trains(github(state), [], undefined, keep).kept()?.lines[0]?.recent).toEqual([])
  })
})

describe('asking things of the trains', () => {
  const quiet = () => github({ commits: [], pulls: [], verify: {}, pending: [] })

  it('approves only the environments GitHub says you may review', async () => {
    const gh = github({
      commits: [],
      pulls: [],
      verify: {},
      pending: [
        { environment: { id: 11, name: 'production' }, current_user_can_approve: true },
        { environment: { id: 12, name: 'audit' }, current_user_can_approve: false },
      ],
    })
    await trains(gh, []).approve(REPO, 42, 'approved', '')
    expect(gh.sent).toEqual([
      { path: `/repos/${REPO}/actions/runs/42/pending_deployments`, body: { environment_ids: [11], state: 'approved', comment: 'Approved from pr-dash.' } },
    ])
  })

  it('refuses a train that no longer waits, or one you may not approve, before asking GitHub', async () => {
    const gone = quiet()
    await expect(trains(gone, []).approve(REPO, 42, 'approved', '')).rejects.toThrow('no longer waiting for approval')
    const theirs = github({ commits: [], pulls: [], verify: {}, pending: [{ environment: { id: 11, name: 'production' }, current_user_can_approve: false }] })
    await expect(trains(theirs, []).approve(REPO, 42, 'rejected', 'no')).rejects.toThrow('cannot approve')
    expect([...gone.sent, ...theirs.sent]).toEqual([])
  })

  it('runs the hold workflow on the default branch, with a reason to set a hold and none to lift one', async () => {
    const gh = quiet()
    const read = trains(gh, [])
    await read.hold(REPO, 'set', ' Database upgrade ')
    await read.hold(REPO, 'release', 'ignored')
    expect(gh.sent).toEqual([
      { path: `/repos/${REPO}/actions/workflows/release-hold.yml/dispatches`, body: { ref: 'main', inputs: { action: 'set', reason: 'Database upgrade' } } },
      { path: `/repos/${REPO}/actions/workflows/release-hold.yml/dispatches`, body: { ref: 'main', inputs: { action: 'release' } } },
    ])
    await expect(read.hold(REPO, 'set', '  ')).rejects.toThrow('Say why')
  })

  it('says a hold is being set until GitHub shows it, reading only the hold while it waits', async () => {
    const state: State = { commits: [], pulls: [], verify: {} }
    const gh = github(state)
    const clock = { now: NOW }
    const read = trains(gh, [], clock)
    const asked = await read.hold(REPO, 'set', 'Database upgrade')
    expect(asked.lines[0]).toMatchObject({ hold: null, holdChange: { action: 'set', late: false } })
    gh.reads.length = 0
    clock.now += 3_000
    expect((await read.read()).lines[0]?.holdChange).toMatchObject({ action: 'set', late: false })
    expect(gh.reads).toEqual([`/repos/${REPO}/actions/variables/RELEASE_HOLD`])
    state.hold = { by: 'ada', reason: 'Database upgrade' }
    clock.now += 3_000
    expect((await read.read()).lines[0]).toMatchObject({ hold: { by: 'ada' }, holdChange: null })
  })

  it('says a lift is late after a minute and a half, and stops speaking of it after ten', async () => {
    const gh = github({ commits: [], pulls: [], verify: {}, hold: { by: 'ada', reason: 'Database upgrade' } })
    const clock = { now: NOW }
    const read = trains(gh, [], clock)
    await read.hold(REPO, 'release', '')
    clock.now += 89_000
    expect((await read.read()).lines[0]?.holdChange).toMatchObject({ action: 'release', late: false })
    clock.now += 1_000
    expect((await read.read()).lines[0]?.holdChange).toMatchObject({ action: 'release', late: true })
    clock.now += 10 * 60_000
    expect((await read.read()).lines[0]).toMatchObject({ hold: { by: 'ada' }, holdChange: null })
  })

  describe('cutting a train', () => {
    const start = async (over: Partial<State> = {}) => {
      const state: State = {
        commits: [{ sha: 'c1', message: 'Fix (#1)' }],
        pulls: [],
        verify: { c1: 'success' },
        cut: { status: 'in_progress', conclusion: null },
        ...over,
      }
      const gh = github(state)
      const clock = { now: NOW }
      const read = trains(gh, [], clock)
      return { state, gh, clock, read, asked: await read.cut(REPO) }
    }

    it('runs the cut workflow on the default branch, whatever the time, and refuses a second while it runs', async () => {
      const { gh, read, asked } = await start()
      const sent = [
        {
          path: `/repos/${REPO}/actions/workflows/release-train-cut.yml/dispatches`,
          body: { ref: 'main', inputs: { force: 'true' }, return_run_details: true },
        },
      ]
      expect(gh.sent).toEqual(sent)
      expect(asked.lines[0]?.cut).toMatchObject({ state: 'cutting', url: `https://github.com/${REPO}/actions/runs/555` })
      await expect(read.cut(REPO)).rejects.toThrow('already being cut')
      expect(gh.sent).toEqual(sent)
    })

    it('refuses while trains are held', async () => {
      await expect(start({ hold: { by: 'grace', reason: 'staging is down' } })).rejects.toThrow('held by grace')
    })

    it('reads only the run until it finishes, then finds the train it started', async () => {
      const { state, gh, clock, read } = await start({ waiting: undefined })
      gh.reads.length = 0
      clock.now += 3_000
      expect((await read.read()).lines[0]?.cut?.state).toBe('cutting')
      expect(gh.reads).toEqual([`/repos/${REPO}/actions/runs/555`])
      Object.assign(state, { waiting: 'c1', waitingSince: '2026-12-15T12:00:30Z', cut: { status: 'completed', conclusion: 'success' } })
      clock.now += 3_000
      expect((await read.read()).lines[0]).toMatchObject({ cut: null, current: { tag: 'v2', stage: 'waiting' } })
      await expect(read.cut(REPO)).resolves.toBeDefined()
    })

    it.each([
      { conclusion: 'success', want: 'none' },
      { conclusion: 'failure', want: 'failed' },
    ])('says $want for ten minutes when the run ends in $conclusion and only an older train waits', async ({ conclusion, want }) => {
      const { state, clock, read } = await start({ waiting: 'c1' })
      state.cut = { status: 'completed', conclusion }
      clock.now += 3_000
      expect((await read.read()).lines[0]?.cut?.state).toBe(want)
      clock.now += 10 * 60_000
      expect((await read.read()).lines[0]?.cut).toBeNull()
    })
  })

  describe('running staging checks again', () => {
    const commits = [
      { sha: 'c1', message: 'Older (#1)' },
      { sha: 'c2', message: 'Newest (#2)' },
    ]
    const cases: { name: string; state: Pick<State, 'verify' | 'running'>; want: number | null }[] = [
      { name: 'the newest commit failed', state: { verify: { c1: 'failure', c2: 'failure' } }, want: 2 },
      { name: 'only an older commit failed', state: { verify: { c1: 'failure', c2: 'success' } }, want: null },
      { name: 'a job of the newest commit failed while its run goes on', state: { verify: { c1: 'failure', c2: 'failure' }, running: ['c2'] }, want: null },
    ]
    for (const tt of cases) {
      it(`offers ${tt.want ? 'its run' : 'nothing'} when ${tt.name}`, async () => {
        const snapshot = await trains(github({ commits, pulls: [], ...tt.state }), []).read()
        expect(snapshot.lines[0]?.rerunId).toBe(tt.want)
      })
    }

    it('runs the failed jobs of the newest commit and refuses an older one', async () => {
      const gh = github({ commits, pulls: [], verify: { c1: 'failure', c2: 'failure' } })
      const read = trains(gh, [])
      await expect(read.rerun(REPO, 1)).rejects.toThrow('Only the newest commit on main')
      expect(gh.sent).toEqual([])
      await read.rerun(REPO, 2)
      expect(gh.sent).toEqual([{ path: `/repos/${REPO}/actions/runs/2/rerun-failed-jobs`, body: {} }])
    })
  })

  it('touches no repository the config does not name', async () => {
    const gh = quiet()
    const read = trains(gh, [])
    await expect(read.rerun('acme/other', 77)).rejects.toThrow('acme/other is not in the train config.')
    await expect(read.cut('acme/other')).rejects.toThrow('not in the train config')
    await expect(read.hold('acme/other', 'release', '')).rejects.toThrow('not in the train config')
    expect(gh.sent).toEqual([])
  })
})
