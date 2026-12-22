import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keepTrains } from '../src/server/kept-trains.ts'

describe('keepTrains', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kept-trains-'))
  })
  afterEach(() => rmSync(dir, { recursive: true }))

  it('reads back what was written, and leaves nothing else behind', () => {
    const trains = { source: 'acme/config/trains.json', lines: [], shipping: [], readAt: '2026-12-15T12:00:00Z', error: null }
    const file = path.join(dir, 'data', 'trains.json')
    keepTrains(file).write(trains)
    expect(keepTrains(file).read()).toEqual(trains)
    expect(readdirSync(path.dirname(file))).toEqual(['trains.json'])
  })

  it.each([
    { name: 'missing', text: null },
    { name: 'cut short', text: '{"lines": [' },
    { name: 'something else', text: '{"lines": 3}' },
  ])('has nothing when the file is $name', ({ text }) => {
    const file = path.join(dir, 'trains.json')
    if (text != null) writeFileSync(file, text)
    expect(keepTrains(file).read()).toBeNull()
  })
})
