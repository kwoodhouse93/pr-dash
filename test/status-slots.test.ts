import { describe, expect, it, vi } from 'vitest'
import type { TrainLine, TrainRun, TrainsSnapshot } from '../src/shared/trains.ts'
import { agentsStatus, machinesStatus, queueStatus, releasesStatus } from '../src/web/status-slots.ts'

vi.mock('../src/web/toasts.tsx', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }))

const now = Date.parse('2026-12-15T12:00:00Z')

const run = (stage: TrainRun['stage'], updatedAt = '2026-12-15T11:00:00Z'): TrainRun => ({
  id: 1,
  tag: 'v1.0.0',
  sha: 'a'.repeat(40),
  url: 'https://github.com/acme/api/actions/runs/1',
  stage,
  startedAt: '2026-12-15T10:50:00Z',
  updatedAt,
})

const line = (over: Partial<TrainLine>): TrainLine => ({
  repo: 'acme/api',
  name: 'api',
  live: null,
  current: null,
  next: null,
  recent: [],
  hold: null,
  nextCut: null,
  unshipped: 0,
  day: null,
  holdUrl: null,
  holdChange: null,
  cutUrl: null,
  cut: null,
  rerunId: null,
  error: null,
  ...over,
})

const trains = (...lines: TrainLine[]): TrainsSnapshot => ({ source: 'acme/deploys/trains.json', lines, shipping: [], readAt: null, error: null })
const current = (stage: 'waiting' | 'deploying') => ({ ...run(stage), pulls: [], steps: [], canApprove: false })

describe('the status bar', () => {
  it('counts the agents at work, and puts the ones waiting for you first in a narrow window', () => {
    expect(agentsStatus(['finished'])).toEqual({ words: 'No agents running', short: '0', tone: 'quiet' })
    expect(agentsStatus(['running', 'creating'])).toEqual({ words: '2 running', short: '2', tone: 'busy' })
    expect(agentsStatus(['running', 'running', 'waiting'])).toEqual({ words: '2 running, 1 waiting for you', short: '1', tone: 'waiting' })
  })

  it('turns red for a merge that is held, and still counts the others', () => {
    expect(queueStatus([])).toEqual({ words: 'Merge queue empty', short: '0', tone: 'quiet' })
    expect(queueStatus([{ status: 'active' }, { status: 'queued' }])).toEqual({ words: '2 merging', short: '2', tone: 'busy' })
    expect(queueStatus([{ status: 'active' }, { status: 'failed' }])).toEqual({ words: '1 merging, 1 held', short: '!', tone: 'bad' })
  })

  it('names the machines in the worst state', () => {
    expect(machinesStatus([])).toMatchObject({ tone: 'quiet' })
    expect(
      machinesStatus([
        { name: 'one', state: 'fine' },
        { name: 'two', state: 'stopped' },
      ]),
    ).toEqual({ words: 'Machines fine', short: '✓', tone: 'quiet' })
    expect(
      machinesStatus([
        { name: 'one', state: 'busy' },
        { name: 'two', state: 'struggling' },
      ]),
    ).toEqual({ words: 'two struggling', short: '!', tone: 'bad' })
  })

  it('says what is deploying, and leaves a train that waits for someone else alone', () => {
    expect(releasesStatus(null, now)).toEqual({ words: 'Nothing deploying', short: '0', tone: 'quiet' })
    expect(releasesStatus(trains(line({ current: current('waiting') })), now).tone).toBe('quiet')
    expect(releasesStatus(trains(line({ current: current('deploying') })), now)).toEqual({ words: 'api deploying', short: '1', tone: 'busy' })
  })

  it('says a train stopped until another starts or a day has passed', () => {
    expect(releasesStatus(trains(line({ recent: [run('stopped')] })), now)).toEqual({ words: 'api train stopped', short: '!', tone: 'bad' })
    expect(releasesStatus(trains(line({ recent: [run('stopped')], current: current('deploying') })), now).tone).toBe('busy')
    expect(releasesStatus(trains(line({ recent: [run('stopped', '2026-12-14T11:00:00Z')] })), now).tone).toBe('quiet')
    expect(releasesStatus(trains(line({ recent: [run('shipped'), run('stopped')] })), now).tone).toBe('quiet')
  })
})
