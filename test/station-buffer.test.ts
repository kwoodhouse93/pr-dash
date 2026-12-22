import { describe, expect, it } from 'vitest'
import type { Sample } from '../src/shared/machines.ts'
import { BUFFER_MS, createBuffer } from '../src/station/buffer.ts'

const at = (ms: number) => ({ at: ms }) as Sample

describe('sample buffer', () => {
  it('gives samples after a time, oldest first', () => {
    const buffer = createBuffer()
    for (const ms of [1000, 2000, 3000]) buffer.push(at(ms))
    expect(buffer.since(1000).map((sample) => sample.at)).toEqual([2000, 3000])
    expect(buffer.since(0).map((sample) => sample.at)).toEqual([1000, 2000, 3000])
    expect(buffer.since(3000)).toEqual([])
    expect(buffer.latest()?.at).toBe(3000)
  })

  it('keeps only the last 15 minutes', () => {
    const buffer = createBuffer()
    for (let ms = 0; ms <= BUFFER_MS * 2; ms += 1000) buffer.push(at(ms))
    const kept = buffer.since(0)
    expect(kept).toHaveLength(BUFFER_MS / 1000)
    expect(kept[0].at).toBe(BUFFER_MS + 1000)
  })

  it('is empty to begin with', () => {
    expect(createBuffer().latest()).toBeNull()
    expect(createBuffer().since(0)).toEqual([])
  })
})
