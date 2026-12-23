import type { Job } from './machines.ts'

/** How much of a day each number of `busy` covers. */
export const BUSY_STEP_MS = 5 * 60_000

/** `spent` is how long agents waited for heavy jobs begun that day and `lost` how much of that was the machine being shared, both in milliseconds. */
export type FleetDay = {
  day: string
  from: number
  spent: number
  lost: number
  /** The most heavy jobs going at once in each step of the day, from its midnight. */
  busy: number[]
}

/** How many times something was timed, and how long it usually took. */
export type Timed = { jobs: number; ms: number }

/** One kind of work in one repository: how long it takes with nothing else going, with about one other job, and with two or more. */
export type Slowed = { kind: string; project: string | null; alone: Timed; one: Timed | null; more: Timed | null; lost: number }

/** A change to a machine, and the time it would win back. `atOnce` is how many jobs could go together if they took turns. */
export type FleetFix = { id: 'second' | 'double' | 'turns'; saved: number; atOnce?: number }

export type FleetMachine = {
  id: string
  name: string
  days: FleetDay[]
  /** The most time lost first. Only what has been timed often enough to compare. */
  slowed: Slowed[]
  /** Worked out by running the same jobs again. Empty when too little is lost to tell. */
  fixes: FleetFix[]
  /** What the machine costs an hour, where its manifest says. */
  price: { perHour: number; currency: string } | null
}

/** `/api/fleet`: the last 30 days on each machine that ran something heavy, the most time lost first. */
export type FleetReport = { machines: FleetMachine[] }

/** Fewer than these say nothing about how long something usually takes. */
const ENOUGH_ALONE = 10
const ENOUGH_SHARED = 5
/** Under this much lost there is nothing to fix. */
const WORTH_FIXING_MS = 60 * 60_000
/** How many at once are tried when jobs take turns. */
const TURNS = [2, 3, 4, 6]

const middle = (values: number[]) => {
  const sorted = [...values].sort((left, right) => left - right)
  const half = sorted.length >> 1
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2
}

/** How many other jobs were going during each, on average over its time. `jobs` are in the order they began. */
export function company(jobs: Job[]): number[] {
  const shared = jobs.map(() => 0)
  let going: number[] = []
  jobs.forEach((job, index) => {
    going = going.filter((other) => jobs[other]!.at + jobs[other]!.ms > job.at)
    for (const other of going) {
      const both = Math.min(jobs[other]!.at + jobs[other]!.ms, job.at + job.ms) - job.at
      shared[other]! += both
      shared[index]! += both
    }
    going.push(index)
  })
  return shared.map((both, index) => both / jobs[index]!.ms)
}

/** Longer than nearly all of these took. */
const nearlyAll = (values: number[]) => [...values].sort((left, right) => left - right)[Math.floor(values.length * 0.95)]!

/** How many times longer a job takes with so many others going: points of a line that never falls, the first at none. */
export type Curve = { others: number; times: number }[]

/** Jobs are put together by their company up to each of these, the last being anything over. */
const STEPS = [0.5, 1.5, 2.5, 4, 6, Infinity]
/** Fewer jobs than these are no point of the line. */
const ENOUGH_POINT = 20

export function timesAt(curve: Curve, others: number): number {
  const next = curve.findIndex((point) => point.others >= others)
  if (next === -1) return curve.at(-1)!.times
  if (next === 0) return curve[0]!.times
  const [from, to] = [curve[next - 1]!, curve[next]!]
  return from.times + ((to.times - from.times) * (others - from.others)) / (to.others - from.others)
}

/** `own` is how long a job would have taken with nothing else going. */
export type Weighed = { job: Job; own: number }

/** Each kind of work with how it is slowed, how the machine slows as it fills, and each job with how much of its time was its own. */
export function weigh(jobs: Job[]): { slowed: Slowed[]; curve: Curve; weighed: Weighed[] } {
  const others = company(jobs)
  const step = (index: number) => STEPS.findIndex((most) => others[index]! < most)
  const groups = new Map<string, number[]>()
  jobs.forEach((job, index) => {
    const key = JSON.stringify([job.kind, job.project])
    const group = groups.get(key)
    if (group) group.push(index)
    else groups.set(key, [index])
  })
  const timesOf = (indexes: number[], fits: (step: number) => boolean) => indexes.filter((index) => fits(step(index))).map((index) => jobs[index]!.ms)
  const known = [...groups.values()].flatMap((indexes) => {
    const alone = timesOf(indexes, (at) => at === 0)
    return alone.length >= ENOUGH_ALONE ? [{ indexes, alone: { jobs: alone.length, ms: middle(alone) }, longest: nearlyAll(alone) }] : []
  })

  const curve: Curve = [{ others: 0, times: 1 }]
  for (let at = 1; at < STEPS.length; at += 1) {
    const here = known.flatMap(({ indexes, alone }) =>
      indexes.filter((index) => step(index) === at).map((index) => ({ others: others[index]!, times: jobs[index]!.ms / alone.ms })),
    )
    if (here.length < ENOUGH_POINT) continue
    const last = curve.at(-1)!
    curve.push({ others: middle(here.map((item) => item.others)), times: Math.max(last.times, middle(here.map((item) => item.times))) })
  }

  const weighed: Weighed[] = jobs.map((job) => ({ job, own: job.ms }))
  const slowed = known.flatMap(({ indexes, alone, longest }): Slowed[] => {
    let lost = 0
    for (const index of indexes) {
      const { ms } = jobs[index]!
      const times = timesAt(curve, others[index]!)
      // On a machine that has seized up everything takes an hour, which says nothing of how long it would have taken.
      if (step(index) > 0) weighed[index]!.own = Math.min(ms / times, longest)
      lost += ms - weighed[index]!.own
    }
    const timed = (times: number[]) => (times.length >= ENOUGH_SHARED ? { jobs: times.length, ms: middle(times) } : null)
    const [one, more] = [timed(timesOf(indexes, (at) => at === 1)), timed(timesOf(indexes, (at) => at > 1))]
    const { kind, project } = jobs[indexes[0]!]!
    return one || more ? [{ kind, project, alone, one, more, lost }] : []
  })
  return { slowed: slowed.sort((left, right) => right.lost - left.lost), curve, weighed }
}

/** An agent away from the last job of its session for longer than this began the next when it did for some other reason. */
const APART_MS = 30 * 60_000

/** What each job waits for: the one before it in its session, and how long after that one began or ended it began. */
function chain(weighed: Weighed[]): { before: number | null; after: 'began' | 'ended'; gap: number }[] {
  const latest = new Map<string, number>()
  return weighed.map(({ job }, index) => {
    const before = latest.get(job.session) ?? null
    latest.set(job.session, index)
    if (before === null) return { before, after: 'ended', gap: 0 }
    const { at, ms } = weighed[before]!.job
    return job.at >= at + ms ? { before, after: 'ended', gap: job.at - at - ms } : { before, after: 'began', gap: job.at - at }
  })
}

/**
 * Runs the jobs again and gives the time lost to waiting and to sharing. An agent asks for its next job as long after the
 * last as it did, so one that is held up asks later. `atOnce` is how many may go together, the rest waiting their turn.
 * `size` is how many times bigger the machine is, where two others are felt as one on twice the size.
 */
export function replay(weighed: Weighed[], curve: Curve, { atOnce = Infinity, size = 1 }: { atOnce?: number; size?: number } = {}): number {
  type Going = { left: number; index: number }
  const links = chain(weighed)
  const followers = new Map<string, number[]>()
  const asks: { at: number; index: number }[] = []
  const ask = (at: number, index: number) => {
    let place = asks.length
    while (place > 0 && asks[place - 1]!.at > at) place -= 1
    asks.splice(place, 0, { at, index })
  }
  links.forEach(({ before, after }, index) => {
    if (before === null) ask(weighed[index]!.job.at, index)
    else followers.set(`${before} ${after}`, [index])
  })
  const release = (index: number, after: 'began' | 'ended', at: number) => {
    for (const next of followers.get(`${index} ${after}`) ?? []) {
      const { gap } = links[next]!
      ask(gap > APART_MS ? Math.max(at, weighed[next]!.job.at) : at + gap, next)
    }
  }
  const speed = () => 1 / timesAt(curve, (going.length - 1) / size)
  const asked: number[] = []
  let going: Going[] = []
  const queue: number[] = []
  let now = 0
  let total = 0
  while (asks.length > 0 || going.length > 0) {
    const pace = going.length > 0 ? speed() : 1
    const ends = Math.min(...going.map((item) => now + item.left / pace))
    const then = Math.min(ends, asks[0]?.at ?? Infinity)
    for (const item of going) item.left -= (then - now) * pace
    now = then
    // A hundredth of a millisecond is what is left after rounding.
    const over = going.filter(({ left }) => left <= 0.01)
    going = going.filter(({ left }) => left > 0.01)
    for (const { index } of over) {
      total += now - asked[index]! - weighed[index]!.own
      release(index, 'ended', now)
    }
    while (asks.length > 0 && asks[0]!.at <= now) {
      const { index } = asks.shift()!
      asked[index] = now
      queue.push(index)
      release(index, 'began', now)
    }
    while (queue.length > 0 && going.length < atOnce) {
      const index = queue.shift()!
      going.push({ left: weighed[index]!.own, index })
    }
  }
  return total
}

/** Sessions shared out between two machines, each to the one with fewer jobs so far that day. */
export function halved(weighed: Weighed[], dayOf: (at: number) => string): [Weighed[], Weighed[]] {
  const halves: [Weighed[], Weighed[]] = [[], []]
  const homes = new Map<string, 0 | 1>()
  let day = ''
  let counts = [0, 0]
  for (const item of weighed) {
    const today = dayOf(item.job.at)
    if (today !== day) {
      day = today
      counts = [0, 0]
      homes.clear()
    }
    const home = homes.get(item.job.session) ?? (counts[0]! <= counts[1]! ? 0 : 1)
    homes.set(item.job.session, home)
    counts[home]! += item.own
    halves[home].push(item)
  }
  return halves
}

/** What each change would win back, the most first. What the machine lost is measured, and only the share of it each saves comes from running it again. */
export function fixesFor(weighed: Weighed[], curve: Curve, lost: number, dayOf: (at: number) => string): FleetFix[] {
  const now = replay(weighed, curve)
  if (lost < WORTH_FIXING_MS || now <= 0) return []
  const saved = (then: number) => Math.max(0, lost * (1 - then / now))
  const turns = TURNS.map((atOnce) => ({ id: 'turns' as const, atOnce, saved: saved(replay(weighed, curve, { atOnce })) }))
  return [
    { id: 'second' as const, saved: saved(halved(weighed, dayOf).reduce((sum, half) => sum + replay(half, curve), 0)) },
    { id: 'double' as const, saved: saved(replay(weighed, curve, { size: 2 })) },
    turns.reduce((best, item) => (item.saved > best.saved ? item : best)),
  ].sort((left, right) => right.saved - left.saved)
}

/** The most of these going at once in each step from `from` to `to`. */
export function busiest(jobs: Job[], from: number, to: number): number[] {
  const steps = new Array<number>(Math.ceil((to - from) / BUSY_STEP_MS)).fill(0)
  const during = jobs.filter((job) => job.at < to && job.at + job.ms > from)
  for (const job of during) {
    // The count is highest at the moment something begins, or as a step begins.
    const first = Math.max(0, Math.floor((job.at - from) / BUSY_STEP_MS))
    const last = Math.min(steps.length - 1, Math.floor((job.at + job.ms - 1 - from) / BUSY_STEP_MS))
    for (let step = first; step <= last; step += 1) {
      const at = Math.max(job.at, from + step * BUSY_STEP_MS)
      const going = during.filter((other) => other.at <= at && other.at + other.ms > at).length
      steps[step] = Math.max(steps[step]!, going)
    }
  }
  return steps
}
