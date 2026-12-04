// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { setClocks } from '../src/shared/clocks.ts'
import { SCENE_DEFAULTS, sceneSvg } from '../src/shared/scene.ts'

it('turns the hands of both clocks to the time', () => {
  const root = document.createElement('div')
  root.innerHTML = sceneSvg({ ...SCENE_DEFAULTS, show: 'fireplace', above: 'clock', mantelpiece: ['clock'] })
  setClocks(root, new Date(2026, 11, 4, 15, 30))
  const turns = [...root.querySelectorAll('[data-hand]')].map((hand) => [
    hand.getAttribute('data-hand'),
    hand.getAttribute('transform')?.split(' ')[0],
  ])
  expect(turns).toEqual([
    ['hour', 'rotate(105'],
    ['minute', 'rotate(180'],
    ['hour', 'rotate(105'],
    ['minute', 'rotate(180'],
  ])
})
