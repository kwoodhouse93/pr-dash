import { readdirSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const STATION = path.join(import.meta.dirname, '../src/station')
const SHARED = path.join(import.meta.dirname, '../src/shared/machines.ts')

/**
 * The station is copied onto machines as one file with nothing installed beside it, so it may use Node's
 * own modules, its own files and the machines contract, and nothing from npm or the rest of PR Dash.
 */
describe('station imports', () => {
  const files = readdirSync(STATION, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))

  it('has files to check', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  it.each(files)('%s imports only Node built-ins, the station and the machines contract', (file) => {
    const text = readFileSync(path.join(STATION, file), 'utf8')
    const specifiers = [...text.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1])
    const outside = specifiers.filter((specifier) => {
      if (specifier.startsWith('node:')) return !builtinModules.includes(specifier.slice(5))
      if (!specifier.startsWith('.')) return true
      const target = path.resolve(path.dirname(path.join(STATION, file)), specifier)
      return target !== SHARED && !target.startsWith(`${STATION}${path.sep}`)
    })
    expect(outside).toEqual([])
  })
})
