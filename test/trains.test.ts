import { describe, expect, it } from 'vitest'
import {
  type BranchView,
  type CommitInfo,
  deploySteps,
  nextCut,
  parseTrainConfig,
  parseTrainSource,
  runStage,
  shipStatus,
  todaySlots,
  trainPulls,
  verifyJobs,
} from '../src/shared/trains.ts'

describe('parseTrainSource', () => {
  const cases: { name: string; raw: string; want?: { repo: string; path: string }; error?: RegExp }[] = [
    { name: 'a file at the root', raw: 'acme/deploys/trains.json', want: { repo: 'acme/deploys', path: 'trains.json' } },
    { name: 'a nested file, with slashes around it', raw: ' /acme/deploys/config/trains.json/ ', want: { repo: 'acme/deploys', path: 'config/trains.json' } },
    { name: 'no path', raw: 'acme/deploys', error: /owner\/repo\/path/ },
    { name: 'a climb out of the repository', raw: 'acme/deploys/../trains.json', error: /owner\/repo\/path/ },
    { name: 'not JSON', raw: 'acme/deploys/trains.yaml', error: /\.json/ },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      if (tt.error) expect(() => parseTrainSource(tt.raw)).toThrow(tt.error)
      else expect(parseTrainSource(tt.raw)).toEqual(tt.want)
    })
  }
})

describe('parseTrainConfig', () => {
  const repo = { defaultBranch: 'main', prodBranch: 'prod', releaseWorkflow: 'release.yml', slots: ['14:00', '10:00'] }

  it('reads what it uses and fills in the rest', () => {
    const config = parseTrainConfig(
      JSON.stringify({
        timezone: 'Europe/London',
        repos: {
          'acme/api': { ...repo, verify: { workflow: 'ci.yml', jobs: ['build'] }, progress: [{ title: 'Deploy', job: 'deploy' }, { title: 'bad' }] },
        },
      }),
    )
    expect(config).toEqual({
      timezone: 'Europe/London',
      repos: [
        {
          repo: 'acme/api',
          name: 'api',
          defaultBranch: 'main',
          prodBranch: 'prod',
          slots: ['10:00', '14:00'],
          skip: [],
          verify: { workflow: 'ci.yml', jobs: ['build'] },
          releaseWorkflow: 'release.yml',
          holdVariable: 'RELEASE_HOLD',
          holdWorkflow: null,
          cutWorkflow: null,
          progress: [{ title: 'Deploy', job: 'deploy' }],
        },
      ],
    })
  })

  it('reads the hold and cut workflows when they are named', () => {
    const config = parseTrainConfig(
      JSON.stringify({ repos: { 'acme/api': { ...repo, holdWorkflow: 'release-hold.yml', cutWorkflow: 'release-train-cut.yml' } } }),
    )
    expect(config.repos[0]).toMatchObject({ holdWorkflow: 'release-hold.yml', cutWorkflow: 'release-train-cut.yml' })
  })

  const bad: { name: string; body: string; error: RegExp }[] = [
    { name: 'not JSON', body: '{', error: /not valid JSON/ },
    { name: 'no repos', body: '{}', error: /"repos" object/ },
    { name: 'a missing branch', body: JSON.stringify({ repos: { 'acme/api': { ...repo, prodBranch: undefined } } }), error: /acme\/api needs prodBranch/ },
    { name: 'a bad slot', body: JSON.stringify({ repos: { 'acme/api': { ...repo, slots: ['9am'] } } }), error: /slot "9am"/ },
    { name: 'an unknown time zone', body: JSON.stringify({ timezone: 'Mars/Olympus', repos: {} }), error: /time zone/ },
  ]
  for (const tt of bad) {
    it(`refuses ${tt.name}`, () => {
      expect(() => parseTrainConfig(tt.body)).toThrow(tt.error)
    })
  }
})

describe('nextCut', () => {
  const repo = { slots: ['10:00', '16:00'], skip: ['Fri 16:00'] }
  const cases: { name: string; now: string; timezone: string; want: string | null }[] = [
    { name: 'later the same day', now: '2026-12-15T11:00:00Z', timezone: 'Europe/London', want: '2026-12-15T16:00:00.000Z' },
    { name: 'the next morning after the last slot', now: '2026-12-15T16:30:00Z', timezone: 'Europe/London', want: '2026-12-16T10:00:00.000Z' },
    { name: 'past a skipped Friday slot and the weekend', now: '2026-12-18T11:00:00Z', timezone: 'Europe/London', want: '2026-12-21T10:00:00.000Z' },
    { name: 'in summer time', now: '2026-07-14T08:30:00Z', timezone: 'Europe/London', want: '2026-07-14T09:00:00.000Z' },
    { name: 'on the morning the clocks go forward', now: '2027-03-29T00:00:00Z', timezone: 'Europe/London', want: '2027-03-29T09:00:00.000Z' },
    { name: 'in another zone', now: '2026-12-15T11:00:00Z', timezone: 'America/New_York', want: '2026-12-15T15:00:00.000Z' },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      const at = nextCut(repo, tt.timezone, Date.parse(tt.now))
      expect(at == null ? null : new Date(at).toISOString()).toBe(tt.want)
    })
  }

  it('has nothing to say without slots', () => {
    expect(nextCut({ slots: [], skip: [] }, 'UTC', Date.now())).toBeNull()
  })
})

describe('todaySlots', () => {
  const repo = { slots: ['10:00', '16:00'], skip: ['Fri 16:00'] }
  const day = (now: string) => todaySlots(repo, 'Europe/London', Date.parse(now)).map((at) => new Date(at).toISOString())

  it('lists every slot of a weekday, before and after they pass', () => {
    expect(day('2026-12-15T17:00:00Z')).toEqual(['2026-12-15T10:00:00.000Z', '2026-12-15T16:00:00.000Z'])
  })

  it('leaves out a skipped slot', () => {
    expect(day('2026-12-18T08:00:00Z')).toEqual(['2026-12-18T10:00:00.000Z'])
  })

  it('has none at a weekend', () => {
    expect(day('2026-12-19T12:00:00Z')).toEqual([])
  })
})

describe('runStage', () => {
  const cases: { status: string; conclusion: string | null; want: string }[] = [
    { status: 'waiting', conclusion: null, want: 'waiting' },
    { status: 'in_progress', conclusion: null, want: 'deploying' },
    { status: 'queued', conclusion: null, want: 'deploying' },
    { status: 'completed', conclusion: 'success', want: 'shipped' },
    { status: 'completed', conclusion: 'cancelled', want: 'cancelled' },
    { status: 'completed', conclusion: 'failure', want: 'stopped' },
  ]
  for (const tt of cases) {
    it(`${tt.status} ${tt.conclusion ?? ''} is ${tt.want}`, () => {
      expect(runStage(tt)).toBe(tt.want)
    })
  }
})

describe('verifyJobs', () => {
  const job = (name: string, status: string, conclusion: string | null) => ({ name, status, conclusion })
  const cases: { name: string; jobs: ReturnType<typeof job>[]; want: string; reason?: string }[] = [
    { name: 'every wanted job passed', jobs: [job('build', 'completed', 'success'), job('deploy / web', 'completed', 'success')], want: 'passed' },
    { name: 'a called job is still running', jobs: [job('build', 'completed', 'success'), job('deploy / web', 'in_progress', null)], want: 'running' },
    { name: 'a wanted job has not run', jobs: [job('build', 'completed', 'success')], want: 'running', reason: 'deploy has not run' },
    {
      name: 'a called job failed',
      jobs: [job('build', 'completed', 'success'), job('deploy / web', 'completed', 'failure')],
      want: 'failed',
      reason: 'deploy / web failure',
    },
    {
      name: 'a wanted job was only skipped',
      jobs: [job('build', 'completed', 'success'), job('deploy', 'completed', 'skipped')],
      want: 'failed',
      reason: 'deploy was skipped',
    },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      const result = verifyJobs(tt.jobs, ['build', 'deploy'])
      expect(result.state).toBe(tt.want)
      if (tt.reason) expect(result.reason).toBe(tt.reason)
    })
  }
})

describe('deploySteps', () => {
  const jobs = [
    { name: 'deploy / api', status: 'completed', conclusion: 'success', html_url: 'https://example.test/1' },
    {
      name: 'deploy',
      status: 'in_progress',
      conclusion: null,
      html_url: 'https://example.test/2',
      steps: [{ name: 'Move prod', status: 'in_progress', conclusion: null }],
    },
  ]

  it('follows the configured jobs and steps', () => {
    const steps = deploySteps(jobs, [
      { title: 'API', job: 'deploy / api' },
      { title: 'Move prod', job: 'deploy', step: 'Move prod' },
      { title: 'Worker', job: 'deploy / worker' },
    ])
    expect(steps.map((step) => [step.title, step.state])).toEqual([
      ['API', 'done'],
      ['Move prod', 'running'],
      ['Worker', 'waiting'],
    ])
  })

  it('lists every job when none are configured', () => {
    expect(deploySteps(jobs, []).map((step) => step.title)).toEqual(['deploy / api', 'deploy'])
  })
})

function commit(sha: string, message: string, login: string | null = 'ada'): CommitInfo {
  return { sha, commit: { message, author: { name: 'Ada' } }, author: login ? { login } : null }
}

describe('trainPulls', () => {
  it('lists pull requests newest first, once each, and names a commit without one by its subject', () => {
    const pulls = trainPulls([
      commit('a', 'Add the cart (#10)\n\nbody'),
      commit('b', 'Bump a version', null),
      commit('c', 'Fix the cart again (#10)'),
      commit('d', 'Speed up search (#12)'),
    ])
    expect(pulls).toEqual([
      { number: 12, title: 'Speed up search', sha: 'd', author: 'ada' },
      { number: 10, title: 'Fix the cart again', sha: 'c', author: 'ada' },
      { number: null, title: 'Bump a version', sha: 'b', author: 'Ada' },
    ])
  })
})

describe('shipStatus', () => {
  // Oldest first: #1, #2 and #3 are in the waiting train, #4 passed staging, #5 failed it, #6 is still checking.
  const view: BranchView = {
    unshipped: ['s1', 's2', 's3', 's4', 's5', 's6'],
    complete: true,
    pullOf: new Map([
      ['s1', 1],
      ['s2', 2],
      ['s3', 3],
      ['s4', 4],
      ['s5', 5],
      ['s6', 6],
    ]),
    train: { sha: 's3', tag: 'v2.0.0', stage: 'waiting' },
    newestVerified: 's4',
    verify: new Map([
      ['s5', { state: 'failed', reason: 'test failure', job: 'test', url: 'https://example.test/job/5', since: '2026-12-15T10:00:00Z' }],
      ['s6', { state: 'running', reason: 'test is running', job: 'test', url: 'https://example.test/job/6', since: '2026-12-15T11:00:00Z' }],
    ]),
  }
  const cases: { name: string; commit: string | null; onBranch: boolean | null; view?: Partial<BranchView>; want: Partial<ReturnType<typeof shipStatus>> }[] = [
    { name: 'in the waiting train', commit: 's2', onBranch: null, want: { status: 'waiting', train: 'v2.0.0', detail: null } },
    {
      name: 'in a deploying train',
      commit: 's1',
      onBranch: null,
      view: { train: { sha: 's3', tag: 'v2.0.0', stage: 'deploying' } },
      want: { status: 'deploying', train: 'v2.0.0', detail: null },
    },
    { name: 'verified and ready for the next train', commit: 's4', onBranch: null, want: { status: 'ready', train: null, detail: null } },
    {
      name: 'failed staging checks, with the job to look at',
      commit: 's5',
      onBranch: null,
      want: { status: 'failed', train: null, detail: 'test failure', detailUrl: 'https://example.test/job/5', job: 'test', since: null },
    },
    {
      name: 'still checking, since its run started',
      commit: 's6',
      onBranch: null,
      want: { status: 'verifying', detail: 'test is running', detailUrl: 'https://example.test/job/6', since: '2026-12-15T11:00:00Z' },
    },
    {
      name: 'covered by a newer verified commit though its own checks failed',
      commit: 's5',
      onBranch: null,
      view: { newestVerified: 's6' },
      want: { status: 'ready', train: null, detail: null },
    },
    {
      name: 'waiting by its merge commit, though its title names no pull request',
      commit: 's7',
      onBranch: null,
      view: { unshipped: [...view.unshipped, 's7'] },
      want: { status: 'verifying', train: null },
    },
    { name: 'gone from the unshipped commits on the branch', commit: null, onBranch: true, want: { status: 'live', train: null, detail: null } },
    { name: 'merged into another branch', commit: null, onBranch: false, want: { status: 'unknown', train: null, detail: 'It merged into another branch.' } },
    {
      name: 'not listed when the list is cut short',
      commit: null,
      onBranch: true,
      view: { complete: false },
      want: { status: 'unknown', train: null, detail: 'Too many commits wait for production to place it.' },
    },
  ]
  for (const tt of cases) {
    it(tt.name, () => {
      expect(shipStatus(tt.commit, tt.onBranch, { ...view, ...tt.view })).toMatchObject(tt.want)
    })
  }
})
