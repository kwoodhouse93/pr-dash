import { beforeEach, describe, expect, it } from 'vitest'
import { Trail } from '../desktop/src/trail.ts'

const DASH = 0
const PULL = 1
const LINEAR = 2

describe('the window’s back and forward', () => {
  let clock = 0
  let trail: Trail
  const byHand = { shown: true, chosen: true }
  const at = (tab: number, index: number, url: string) => ({ tab, index, url })

  beforeEach(() => {
    clock = 0
    trail = new Trail(() => clock)
    trail.showed(DASH, '/')
  })

  it('goes back through tabs and pages in the order they were looked at', () => {
    trail.moved(DASH, { urls: ['/', '/?pull=1'], index: 1 }, byHand)
    trail.showed(PULL, 'gh/1')
    trail.moved(PULL, { urls: ['gh/1', 'gh/1/files'], index: 1 }, byHand)
    trail.showed(DASH, '/?pull=1')
    expect(trail.can(1)).toBe(false)
    expect(trail.go(-1)).toEqual(at(PULL, 1, 'gh/1/files'))
    expect(trail.go(-1)).toEqual(at(PULL, 0, 'gh/1'))
    expect(trail.go(-1)).toEqual(at(DASH, 1, '/?pull=1'))
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/'))
    expect(trail.go(-1)).toBeNull()
    expect(trail.go(1)).toEqual(at(DASH, 1, '/?pull=1'))
  })

  it('does not count the page it goes back to as a new step', () => {
    trail.moved(DASH, { urls: ['/', '/queue'], index: 1 }, byHand)
    trail.go(-1)
    trail.moved(DASH, { urls: ['/', '/queue'], index: 0 }, byHand)
    expect(trail.can(-1)).toBe(false)
    expect(trail.go(1)).toEqual(at(DASH, 1, '/queue'))
  })

  it('goes from a page chosen on the rail straight back to the tab that covered the dashboard', () => {
    trail.showed(PULL, 'gh/1')
    trail.showed(DASH, '/', true)
    clock = 50
    trail.moved(DASH, { urls: ['/', '/queue'], index: 1 }, byHand)
    expect(trail.go(-1)).toEqual(at(PULL, 0, 'gh/1'))
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/'))
  })

  it('does the same when the page turned before the dashboard came forward', () => {
    trail.showed(PULL, 'gh/1')
    trail.moved(DASH, { urls: ['/', '/queue'], index: 1 }, { shown: false, chosen: true })
    trail.showed(DASH, '/queue', true)
    expect(trail.go(-1)).toEqual(at(PULL, 0, 'gh/1'))
  })

  it('counts a page chosen a while after the dashboard came forward', () => {
    trail.showed(PULL, 'gh/1')
    trail.showed(DASH, '/', true)
    clock = 5000
    trail.moved(DASH, { urls: ['/', '/queue'], index: 1 }, byHand)
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/'))
  })

  it('writes over a page that sent itself on', () => {
    trail.showed(LINEAR, 'linear/login')
    trail.moved(LINEAR, { urls: ['linear/login', 'linear/inbox'], index: 1 }, { shown: true, chosen: false })
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/'))
  })

  it('follows a page whose address changes in place', () => {
    trail.moved(DASH, { urls: ['/?q=hook'], index: 0 }, byHand)
    trail.showed(PULL, 'gh/1')
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/?q=hook'))
  })

  it('drops pages a tab’s history no longer has', () => {
    trail.moved(DASH, { urls: ['/', '/queue'], index: 1 }, byHand)
    trail.showed(PULL, 'gh/1')
    // The page went back by itself, and then somewhere else.
    trail.moved(DASH, { urls: ['/', '/queue'], index: 0 }, { shown: false, chosen: true })
    trail.moved(DASH, { urls: ['/', '/agents'], index: 1 }, { shown: false, chosen: true })
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/'))
  })

  it('keeps its place when a full history drops its oldest page', () => {
    trail.moved(DASH, { urls: ['/', '/queue'], index: 1 }, byHand)
    trail.moved(DASH, { urls: ['/', '/queue', '/agents'], index: 2 }, byHand)
    trail.moved(DASH, { urls: ['/queue', '/agents', '/settings'], index: 2 }, byHand)
    expect(trail.go(-1)).toEqual(at(DASH, 1, '/agents'))
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/queue'))
    expect(trail.can(-1)).toBe(false)
  })

  it('leaves out a closed tab, and keeps the last page of one put away', () => {
    trail.showed(PULL, 'gh/1')
    trail.moved(PULL, { urls: ['gh/1', 'gh/1/files'], index: 1 }, byHand)
    trail.showed(LINEAR, 'linear')
    trail.showed(DASH, '/')
    trail.slept(PULL, 'gh/1/files')
    trail.closed(LINEAR)
    expect(trail.go(-1)).toEqual(at(PULL, 0, 'gh/1/files'))
    expect(trail.go(-1)).toEqual(at(DASH, 0, '/'))
    expect(trail.can(-1)).toBe(false)
  })

  it('starts again from the tab showing at launch', () => {
    trail.showed(PULL, 'gh/1')
    trail.restart()
    expect(trail.can(-1)).toBe(false)
  })
})
