export function formatCount(value: number): string {
  const abs = Math.abs(value)
  if (abs < 1000) return String(abs)
  const scaled = abs / 1000
  const text = scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1).replace(/\.0$/, '')
  return `${text}k`
}

// Building a formatter is slow, and the tables format a few dates on every row, so each one is made once.
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const shortDateYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const clockTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const exactTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const wholeNumber = new Intl.NumberFormat('en-GB')

/** 1,234 */
export function formatNumber(value: number): string {
  return wholeNumber.format(value)
}

export function formatWhen(iso: string, now = Date.now()): string {
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return ''
  const delta = now - time
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (delta >= 0 && delta < minute) return 'just now'
  if (delta >= 0 && delta < hour) return `${Math.floor(delta / minute)}m`
  if (delta >= 0 && delta < day) return `${Math.floor(delta / hour)}h`
  if (delta >= 0 && delta < 7 * day) return `${Math.floor(delta / day)}d`
  const date = new Date(time)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return (sameYear ? shortDate : shortDateYear).format(date)
}

/** `formatWhen` as a phrase: "2h ago", "just now", or the date once it is over a week old. */
export function formatAgo(iso: string, now = Date.now()): string {
  const when = formatWhen(iso, now)
  return /^\d+[mhd]$/.test(when) ? `${when} ago` : when
}

/** Clock time only, for something due later today. */
export function formatTime(iso: string): string {
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return iso
  return clockTime.format(time)
}

export function formatExact(iso: string): string {
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return iso
  return exactTime.format(time)
}

/** Graphite PR page for a `owner/repo` key and pull request number. */
export function graphitePrUrl(repo: string, number: number): string {
  return `https://app.graphite.com/github/pr/${repo}/${number}`
}

/** Plain-text id, `repo#number`. */
export function prCopyId(repoName: string, number: number): string {
  return `${repoName}#${number}`
}

/** Trunk first, then each pull request above it, separated by a comma and a space. */
export function prCopyList(prs: { repoName: string; number: number }[]): string {
  return prs.map((pr) => prCopyId(pr.repoName, pr.number)).join(', ')
}

export function copyPrIdsLabel(count: number): string {
  return `Copy ${count} PR ID${count === 1 ? '' : 's'}`
}

/** A finished span, to the nearest useful unit: `40s`, `4m`, `1h 12m`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** A running span that ticks: `6:12`, then `1h 04m`. */
export function formatClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/**
 * How long a pull request has been open for review, as a colour: nothing under 3 hours, warming to full yellow at 24, red past 48.
 * `warmth` runs 0 to 1 across the yellow range.
 */
export function ageHeat(iso: string | null | undefined, now = Date.now()): { level: 'none' | 'warm' | 'hot'; warmth: number } {
  const time = iso ? Date.parse(iso) : Number.NaN
  if (Number.isNaN(time)) return { level: 'none', warmth: 0 }
  const hours = (now - time) / 3_600_000
  if (hours > 48) return { level: 'hot', warmth: 1 }
  if (hours <= 3) return { level: 'none', warmth: 0 }
  return { level: 'warm', warmth: Math.min(1, (hours - 3) / 21) }
}

const HOUR_MS = 3_600_000

/** How far a pull request is through the two days it has before its age turns red, from 0 to 1. */
export function ageFill(iso: string | null | undefined, now = Date.now()): number {
  const time = iso ? Date.parse(iso) : Number.NaN
  if (Number.isNaN(time)) return 0
  return Math.min(1, Math.max(0, (now - time) / (48 * HOUR_MS)))
}

/** How much cobweb a pull request has gathered waiting: none, then more past 5, 14 and 30 days. */
export function cobwebTier(iso: string | null | undefined, now = Date.now()): 0 | 1 | 2 | 3 {
  const time = iso ? Date.parse(iso) : Number.NaN
  if (Number.isNaN(time)) return 0
  const days = (now - time) / (24 * HOUR_MS)
  return days > 30 ? 3 : days > 14 ? 2 : days > 5 ? 1 : 0
}
