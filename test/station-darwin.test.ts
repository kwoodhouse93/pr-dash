import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBootTime, parseSwapUsage, parseVmStat, pressureFromLevel } from '../src/station/darwin.ts'

/** Read from an 18 GB Mac that was swapping hard. */
const fixture = (file: string) => readFileSync(path.join(import.meta.dirname, 'fixtures/station/darwin', file), 'utf8')

describe('darwin parsing', () => {
  it('counts active, wired and compressed pages, at the page size vm_stat gives', () => {
    expect(parseVmStat(fixture('vm_stat.txt'))).toBe((175713 + 276096 + 506944) * 16384)
    expect(parseVmStat('Pages active: 10.\n')).toBeNull()
  })

  it('reads swap', () => {
    expect(parseSwapUsage(fixture('swapusage.txt'))).toEqual({ usedBytes: Math.round(15491.62 * 1024 ** 2), totalBytes: 16384 * 1024 ** 2 })
    expect(parseSwapUsage('total = 0.00M  used = 0.00M  free = 0.00M')).toEqual({ usedBytes: 0, totalBytes: 0 })
  })

  it("maps macOS's pressure levels onto fine, busy and struggling", () => {
    expect(pressureFromLevel('1\n')).toBe(0)
    expect(pressureFromLevel('2\n')).toBe(0.1)
    expect(pressureFromLevel('4\n')).toBe(0.3)
    expect(pressureFromLevel(null)).toBeNull()
  })

  it('reads boot time', () => {
    expect(parseBootTime(fixture('boottime.txt'))).toBe(1788772854527)
    expect(parseBootTime('nonsense')).toBeNull()
  })
})
