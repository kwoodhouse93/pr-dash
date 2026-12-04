import { describe, expect, it } from 'vitest'
import { BAUBLES_MOST, decorate, onTheTree, SCENE_DEFAULTS, sceneOf, sceneSvg } from '../src/shared/scene.ts'

describe('sidebar scene', () => {
  it('starts with the defaults, and keeps it off where the old fireplace was turned off', () => {
    expect(sceneOf(undefined)).toEqual(SCENE_DEFAULTS)
    expect(sceneOf(undefined, false).show).toBe('off')
    expect(sceneOf({ show: 'tree' }, false).show).toBe('tree')
  })

  it('reads saved choices back, dropping what it does not know', () => {
    const scene = sceneOf({
      show: 'disco',
      surround: 'delft',
      mantelpiece: ['cards', 'cards', 'piano', 'clock', 'globe', 'candles', 'nutcracker'],
      stockings: 9,
      hearth: 'cat',
    })
    expect(scene.show).toBe(SCENE_DEFAULTS.show)
    expect(scene.surround).toBe('delft')
    expect(scene.mantelpiece).toEqual(['cards', 'clock', 'globe', 'candles'])
    expect(scene.stockings).toBe(5)
    expect(scene.hearth).toEqual(SCENE_DEFAULTS.hearth)
  })

  it('keeps only baubles that hang on the tree, in colours it has', () => {
    const scene = sceneOf({
      baubles: [
        { x: 45, y: 100, c: 'red' },
        { x: 0, y: 0, c: 'red' },
        { x: 45, y: 120, c: 'tartan' },
        { x: '45', y: 100, c: 'red' },
      ],
    })
    expect(scene.baubles).toEqual([{ x: 45, y: 100, c: 'red' }])
    expect(sceneOf({ baubles: [] }).baubles).toEqual([])
    const many = Array.from({ length: 80 }, () => ({ x: 45, y: 100, c: 'gold' }))
    expect(sceneOf({ baubles: many }).baubles).toHaveLength(BAUBLES_MOST)
  })

  it('decorates the same way for the same seed, all on the tree', () => {
    const baubles = decorate(16, ['red', 'gold'], 42)
    expect(decorate(16, ['red', 'gold'], 42)).toEqual(baubles)
    expect(baubles.every((b) => onTheTree(b.x, b.y))).toBe(true)
  })

  it('draws nothing when off, and nothing a strict content security policy refuses', () => {
    expect(sceneSvg({ ...SCENE_DEFAULTS, show: 'off' })).toBe('')
    for (const show of ['fireplace', 'tree', 'both'] as const) {
      const svg = sceneSvg({ ...SCENE_DEFAULTS, show, lightColours: 'multi' })
      expect(svg.startsWith('<svg')).toBe(true)
      expect(svg).not.toMatch(/\sstyle=|<style|<script|\son[a-z]+=/i)
    }
  })
})
