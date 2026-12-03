import { describe, expect, it } from 'vitest'
import { formatSpan, personalBests, summarizeActivity, summarizeAgents, type Activity, type ActivityEvent, type AgentRun } from '../src/shared/activity.ts'

let next = 1
function event(at: Date, over: Partial<ActivityEvent> = {}): ActivityEvent {
  const number = over.number ?? next++
  return {
    key: `acme/app#${number}`,
    repo: 'acme/app',
    repoName: 'app',
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    at: at.toISOString(),
    readyAt: null,
    ...over,
  }
}
/** Local time on a day in November 2026; the 25th is a Wednesday. */
const on = (day: number, hour = 10, minute = 0) => new Date(2026, 10, day, hour, minute)
const now = on(25, 15).getTime()
const many = (count: number, at: Date) => Array.from({ length: count }, () => event(at))

describe('activity summary', () => {
  it('counts this week against the same point of last week', () => {
    const activity: Activity = {
      merged: [event(on(16)), event(on(18, 9)), event(on(18, 17)), event(on(20)), event(on(23)), event(on(25))],
      reviewed: [],
      agents: [],
    }
    const summary = summarizeActivity(activity, now, '6w')
    expect(summary.week.merged).toBe(2)
    // Monday and Wednesday morning of last week; Wednesday evening and Friday had not happened by this point.
    expect(summary.lastWeek.merged).toBe(2)
    expect(summary.total.merged).toBe(6)
    expect(summary.since).toBe(on(16).getTime())
  })

  it('counts a pull request reviewed twice in a day once, and again on another day', () => {
    const activity: Activity = {
      merged: [],
      reviewed: [event(on(24, 9), { number: 7 }), event(on(24, 16), { number: 7 }), event(on(25, 9), { number: 7 })],
      agents: [],
    }
    const summary = summarizeActivity(activity, now, '6w')
    const byDay = new Map(summary.buckets.map((bucket) => [bucket.start, bucket.reviewed]))
    expect(byDay.get(on(24, 0).getTime())).toBe(1)
    expect(byDay.get(on(25, 0).getTime())).toBe(1)
    expect(summary.week.reviewed).toBe(1)
    expect(summary.total.reviewed).toBe(1)
  })

  it('gives a day to each column, ending today, and a week to each on the year', () => {
    const activity: Activity = { merged: [event(on(25))], reviewed: [], agents: [] }
    const days = summarizeActivity(activity, now, '6w').buckets
    expect(days).toHaveLength(42)
    expect(days.at(-1)).toMatchObject({ start: on(25, 0).getTime(), span: 'day', merged: 1 })
    const weeks = summarizeActivity(activity, now, 'year').buckets
    expect(weeks).toHaveLength(53)
    expect(weeks.at(-1)).toMatchObject({ start: on(23, 0).getTime(), span: 'week', merged: 1 })
  })

  it('takes the median from ready to merged, and to the first review of each pull request', () => {
    const ready = on(24, 8)
    const activity: Activity = {
      merged: [
        event(on(24, 9), { readyAt: ready.toISOString() }),
        event(on(24, 11), { readyAt: ready.toISOString() }),
        event(on(24, 18), { readyAt: ready.toISOString() }),
        event(on(24, 19)),
      ],
      reviewed: [event(on(24, 8, 30), { number: 90, readyAt: ready.toISOString() }), event(on(25, 8), { number: 90, readyAt: ready.toISOString() })],
      agents: [],
    }
    const summary = summarizeActivity(activity, now, '6w')
    expect(summary.readyToMerged).toBe(3 * 3_600_000)
    expect(summary.readyToReviewed).toBe(30 * 60_000)
    expect(summary.records.find((record) => record.id === 'fastest-review')).toMatchObject({ value: '30m', detail: 'app #90, ready to reviewed' })
    expect(summary.records.find((record) => record.id === 'fastest-merge')?.value).toBe('1h')
  })

  it('keeps the records and splits the range by repository', () => {
    const activity: Activity = {
      merged: [...many(3, on(10)), ...many(2, on(24)), event(on(24), { repo: 'acme/api', repoName: 'api', key: 'acme/api#1' })],
      reviewed: many(4, on(24, 14)),
      agents: [],
    }
    const summary = summarizeActivity(activity, now, '6w')
    expect(summary.records.find((record) => record.id === 'merged-day')).toMatchObject({ value: '3 pull requests', detail: 'Tue, 10 Nov 2026' })
    expect(summary.records.find((record) => record.id === 'reviewed-week')).toMatchObject({ value: '4 pull requests', detail: 'Week of Mon, 23 Nov 2026' })
    expect(summary.records.find((record) => record.id === 'busiest-hour')?.value).toBe('10am to 11am')
    expect(summary.repos).toEqual([
      { repo: 'acme/app', repoName: 'app', merged: 5, reviewed: 4 },
      { repo: 'acme/api', repoName: 'api', merged: 1, reviewed: 0 },
    ])
  })

  it('formats a span in its two largest units', () => {
    expect(formatSpan(20_000)).toBe('1m')
    expect(formatSpan(4 * 60_000)).toBe('4m')
    expect(formatSpan(5 * 3_600_000 + 10 * 60_000)).toBe('5h 10m')
    expect(formatSpan(51 * 3_600_000)).toBe('2d 3h')
  })
})

describe('personal bests', () => {
  const past = many(3, on(10))

  it('reports the merge that takes today past the best day, once', () => {
    const three: Activity = { merged: [...past, ...many(3, on(25))], reviewed: [], agents: [] }
    const four: Activity = { merged: [...three.merged, event(on(25, 14))], reviewed: [], agents: [] }
    const five: Activity = { merged: [...four.merged, event(on(25, 14, 30))], reviewed: [], agents: [] }
    expect(personalBests({ merged: [...past, ...many(2, on(25))], reviewed: [], agents: [] }, three, now)).toEqual([])
    expect(personalBests(three, four, now)).toEqual([
      { kind: 'merged', span: 'day', count: 4, was: 3 },
      { kind: 'merged', span: 'week', count: 4, was: 3 },
    ])
    expect(personalBests(four, five, now)).toEqual([])
  })

  it('does not call the first days on record a best', () => {
    const before: Activity = { merged: [], reviewed: [event(on(24))], agents: [] }
    const after: Activity = { merged: [], reviewed: [...before.reviewed, ...many(2, on(25))], agents: [] }
    expect(personalBests(before, after, now)).toEqual([])
  })

  it('reports a week that passes the best week without a best day in it', () => {
    const weeks = [...many(2, on(9)), ...many(2, on(10)), ...many(2, on(11))]
    const before: Activity = { merged: [], reviewed: [...weeks, ...many(2, on(23)), ...many(2, on(24)), ...many(2, on(25))], agents: [] }
    const after: Activity = { merged: [], reviewed: [...before.reviewed, event(on(25, 14))], agents: [] }
    expect(personalBests(before, after, now)).toEqual([
      { kind: 'reviewed', span: 'day', count: 3, was: 2 },
      { kind: 'reviewed', span: 'week', count: 7, was: 6 },
    ])
  })
})

describe('agent summary', () => {
  let id = 1
  function run(at: Date, over: Partial<AgentRun> = {}): AgentRun {
    const number = over.number ?? 1
    return {
      id: `agent-${id++}`,
      key: `acme/app#${number}`,
      repo: 'acme/app',
      repoName: 'app',
      number,
      url: `https://github.com/acme/app/pull/${number}`,
      kind: 'threads',
      provider: 't3',
      environmentId: null,
      status: 'finished',
      at: at.toISOString(),
      changedAt: new Date(at.getTime() + 10 * 60_000).toISOString(),
      ...over,
    }
  }

  it('counts every agent started, by how each ended', () => {
    const activity: Activity = {
      merged: [event(on(24), { number: 1 })],
      reviewed: [],
      agents: [
        run(on(18, 9)),
        run(on(18, 17), { status: 'failed', kind: 'ci' }),
        run(on(24), { kind: 'thread' }),
        run(on(24), { status: 'expired', kind: 'stack-threads', number: 2 }),
        run(on(25), { status: 'waiting', provider: 'cursor', number: 3 }),
      ],
    }
    const summary = summarizeAgents(activity, now, '6w')
    expect(summary.week).toBe(3)
    // Wednesday evening of last week had not happened by this point.
    expect(summary.lastWeek).toBe(1)
    expect(summary.total).toBe(5)
    expect(summary.buckets.at(-1)).toMatchObject({ finished: 0, failed: 0, cancelled: 0, running: 1 })
    expect(summary.buckets.at(-2)).toMatchObject({ finished: 1, cancelled: 1 })
    // Two finished of the four that have ended; the one still waiting is not held against them.
    expect(summary.finishedShare).toBe(0.5)
    expect(summary.timeToFinish).toBe(10 * 60_000)
    expect([summary.helped, summary.helpedMerged]).toEqual([3, 1])
    expect(summary.tasks).toEqual([
      { task: 'threads', finished: 2, failed: 0, cancelled: 1, running: 1 },
      { task: 'ci', finished: 0, failed: 1, cancelled: 0, running: 0 },
    ])
    expect(summary.places.map((row) => [row.provider, row.finished + row.failed + row.cancelled + row.running])).toEqual([
      ['t3', 4],
      ['cursor', 1],
    ])
  })

  it('keeps records over everything, and leaves agents before the range out of the rest', () => {
    const old = Array.from({ length: 3 }, () => run(new Date(2026, 7, 12, 10)))
    const summary = summarizeAgents({ merged: [], reviewed: [], agents: [...old, run(on(24), { changedAt: on(24, 10, 2).toISOString() })] }, now, '6w')
    expect(summary.repos).toEqual([{ repo: 'acme/app', repoName: 'app', finished: 1, failed: 0, cancelled: 0, running: 0 }])
    expect(summary.records.map((record) => [record.id, record.value])).toEqual([
      ['agents-day', '3 agents'],
      ['agents-week', '3 agents'],
      ['agents-quickest', '2m'],
      ['agents-hour', '10am to 11am'],
    ])
    expect(summary.records[2]?.detail).toBe('app #1, review threads')
  })

  it('has nothing to say with no agents', () => {
    const summary = summarizeAgents({ merged: [], reviewed: [], agents: [] }, now, '6w')
    expect(summary).toMatchObject({ week: 0, total: 0, since: null, finishedShare: null, timeToFinish: null, helped: 0, records: [] })
  })
})
