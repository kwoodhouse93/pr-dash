import { describe, expect, it } from 'vitest'
import {
  activeChristmas,
  agentCandles,
  CHRISTMAS_DEFAULTS,
  christmasOf,
  chosenThisYear,
  mergeTrees,
  nextSeason,
  offerChristmas,
  sleepsToChristmas,
  switchChristmas,
} from '../src/shared/christmas.ts'

const december = new Date(2026, 11, 4)
const november = new Date(2026, 10, 30)
const nextDecember = new Date(2027, 11, 1)

describe('christmas', () => {
  it('is offered through December only, and not once it is up or with seasonal themes off', () => {
    expect(offerChristmas(null, true, december)).toBe(true)
    expect(offerChristmas(null, true, november)).toBe(false)
    expect(offerChristmas(null, false, december)).toBe(false)
    expect(offerChristmas(switchChristmas(null, true, december), true, december)).toBe(false)
  })

  it('puts everything up the first time, and keeps choices made before', () => {
    expect(switchChristmas(null, true, december)).toEqual({ ...CHRISTMAS_DEFAULTS, on: true, year: 2026 })
    const chosen = { ...switchChristmas(null, false, december), snow: 'off' as const, gifts: false }
    expect(switchChristmas(chosen, true, december)).toMatchObject({ on: true, snow: 'off', gifts: false })
  })

  it('comes down with the year, and seasonal themes off takes it down', () => {
    const up = switchChristmas(null, true, december)
    expect(activeChristmas(up, true, december)).toBe(up)
    expect(activeChristmas(up, false, december)).toBeNull()
    expect(activeChristmas(up, true, nextDecember)).toBeNull()
    expect(chosenThisYear(up, nextDecember)).toBe(false)
    expect(offerChristmas(up, true, nextDecember)).toBe(true)
  })

  it('reads saved choices back, filling what is missing or wrong', () => {
    expect(christmasOf(null)).toBeNull()
    expect(christmasOf({ on: true })).toBeNull()
    expect(christmasOf({ on: true, year: 2026, lights: 'disco', snow: 'off', baubles: false })).toEqual({
      ...CHRISTMAS_DEFAULTS,
      on: true,
      year: 2026,
      snow: 'off',
      baubles: false,
    })
  })

  it('says when the next season with a theme starts, and nothing while one is on', () => {
    expect(nextSeason(november)).toEqual({ name: 'Christmas', starts: new Date(2026, 11, 1) })
    expect(nextSeason(december)).toBeNull()
  })

  it('counts sleeps to Christmas Day, and stops after it', () => {
    expect(sleepsToChristmas(december)).toBe(21)
    expect(sleepsToChristmas(new Date(2026, 11, 25))).toBe(0)
    expect(sleepsToChristmas(new Date(2026, 11, 26))).toBeNull()
  })

  it('fills a tree with five merges before starting the next', () => {
    expect(mergeTrees(0)).toEqual([])
    expect(mergeTrees(3)).toEqual([3])
    expect(mergeTrees(7)).toEqual([5, 2])
    expect(mergeTrees(100, 2)).toEqual([5, 5])
  })

  it('gives a candle for every two agents, lit by the second', () => {
    expect(agentCandles(0)).toEqual([])
    expect(agentCandles(1)).toEqual([false])
    expect(agentCandles(4)).toEqual([true, true])
    expect(agentCandles(7)).toEqual([true, true, true, false])
  })
})
