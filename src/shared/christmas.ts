/**
 * Christmas decorations, offered through December. They only draw on top of the page and change which sound a
 * merge makes: nothing here changes what the dashboard does.
 *
 * The choices are kept with the other preferences in the browser. Turning the decorations on is remembered for
 * the year it was done in, so they come down by themselves and are offered again the next December.
 */

import { SCENE_DEFAULTS, type Scene, sceneOf } from './scene.ts'

export const LIGHT_PATTERNS = ['steady', 'twinkle', 'chase', 'alternate', 'wave', 'glow'] as const
export type LightPattern = (typeof LIGHT_PATTERNS)[number]
export const LIGHT_COLOURS = ['multi', 'warm', 'accent'] as const
export type LightColours = (typeof LIGHT_COLOURS)[number]
export const SNOW_AMOUNTS = ['flurry', 'snowfall', 'blizzard'] as const
export type SnowAmount = (typeof SNOW_AMOUNTS)[number]

/** The decorations that are simply on or off. */
export const EXTRAS = ['gifts', 'sleighbells', 'baubles', 'trees', 'candles', 'sleigh', 'countdown'] as const
export type Extra = (typeof EXTRAS)[number]

export type Christmas = {
  /** Whether the decorations are up. */
  on: boolean
  /** The year they were last turned on or off in. A choice from an earlier year no longer counts. */
  year: number
  lights: LightPattern | 'off'
  colours: LightColours
  snow: SnowAmount | 'off'
  /** What the desktop sidebar shows at its foot. */
  scene: Scene
} & Record<Extra, boolean>

export const CHRISTMAS_DEFAULTS: Omit<Christmas, 'on' | 'year'> = {
  lights: 'twinkle',
  colours: 'multi',
  snow: 'flurry',
  gifts: true,
  sleighbells: true,
  baubles: true,
  trees: true,
  candles: true,
  sleigh: true,
  countdown: true,
  scene: SCENE_DEFAULTS,
}

/** Saved choices read back, or null when the decorations have never been turned on in this browser. */
export function christmasOf(raw: unknown): Christmas | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<Record<keyof Christmas, unknown>>
  if (typeof value.year !== 'number') return null
  const extras = Object.fromEntries(EXTRAS.map((name) => [name, typeof value[name] === 'boolean' ? value[name] : CHRISTMAS_DEFAULTS[name]])) as Record<
    Extra,
    boolean
  >
  return {
    on: value.on === true,
    year: value.year,
    lights: value.lights === 'off' || LIGHT_PATTERNS.includes(value.lights as LightPattern) ? (value.lights as Christmas['lights']) : CHRISTMAS_DEFAULTS.lights,
    colours: LIGHT_COLOURS.includes(value.colours as LightColours) ? (value.colours as LightColours) : CHRISTMAS_DEFAULTS.colours,
    snow: value.snow === 'off' || SNOW_AMOUNTS.includes(value.snow as SnowAmount) ? (value.snow as Christmas['snow']) : CHRISTMAS_DEFAULTS.snow,
    scene: sceneOf(value.scene, (raw as { fireplace?: unknown }).fireplace),
    ...extras,
  }
}

/** December. */
export function isChristmasSeason(now: Date): boolean {
  return now.getMonth() === 11
}

/** The next season with a theme, and the day it starts, or null while one is on. */
export function nextSeason(now: Date): { name: string; starts: Date } | null {
  return isChristmasSeason(now) ? null : { name: 'Christmas', starts: new Date(now.getFullYear(), 11, 1) }
}

/** Whether the choices were made this season. Earlier years' are kept only as the starting point for this one. */
export function chosenThisYear(christmas: Christmas | null, now: Date): christmas is Christmas {
  return christmas !== null && isChristmasSeason(now) && christmas.year === now.getFullYear()
}

/** The decorations to draw now, or null for none. Seasonal themes turned off in Settings takes them all down. */
export function activeChristmas(christmas: Christmas | null, seasonal: boolean, now: Date): Christmas | null {
  return seasonal && chosenThisYear(christmas, now) && christmas.on ? christmas : null
}

/** Whether to offer the button that puts the decorations up. */
export function offerChristmas(christmas: Christmas | null, seasonal: boolean, now: Date): boolean {
  return seasonal && isChristmasSeason(now) && !activeChristmas(christmas, seasonal, now)
}

/** Turns the decorations on or off, keeping any choices made before. */
export function switchChristmas(christmas: Christmas | null, on: boolean, now: Date): Christmas {
  return { ...CHRISTMAS_DEFAULTS, ...christmas, on, year: now.getFullYear() }
}

/** Sleeps until Christmas Day: 0 on the day itself, and null once it has passed. */
export function sleepsToChristmas(now: Date): number | null {
  if (!isChristmasSeason(now) || now.getDate() > 25) return null
  return 25 - now.getDate()
}

/** Baubles that fill a tree before the next one is started. */
export const TREE_SIZE = 5

/** How many baubles each tree has for a day's merges: full trees, then the one being filled. */
export function mergeTrees(merges: number, most = 6): number[] {
  const trees: number[] = []
  for (let left = Math.min(merges, most * TREE_SIZE); left > 0; left -= TREE_SIZE) trees.push(Math.min(TREE_SIZE, left))
  return trees
}

/** A candle for every two agents started: the first of the two puts it out unlit and the second lights it. */
export function agentCandles(agents: number, most = 8): boolean[] {
  const shown = Math.min(agents, most * 2)
  return Array.from({ length: Math.ceil(shown / 2) }, (_, index) => index * 2 + 2 <= shown)
}
