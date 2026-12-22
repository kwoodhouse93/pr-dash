/**
 * The snowplough: a small truck that drives along the ground from left to right, its blade clearing
 * the snow that has settled there and throwing it on ahead. Driven by the button by the snow, one at a time.
 */

import { reducedMotion } from './animations.ts'
import { groundLevel, plough } from './snow.ts'

/** How fast it drives, in pixels a second, and how wide it is drawn. */
const SPEED = 240
const WIDTH = 96
/** Where the blade's front edge is, as a share of the drawing's width. */
const BLADE = 90 / 96

const ART = `<svg class="xmas-plough-art" viewBox="0 0 96 48" aria-hidden="true">
  <path class="xmas-plough-hopper" d="M6 30V18l4-4h28l3 4v12Z"/>
  <path class="xmas-plough-stripe" d="M10 22h28"/>
  <path class="xmas-plough-cab" d="M42 30V15c0-1.7 1.3-3 3-3h14c1.4 0 2.6 1 2.9 2.4L64 23h9c1.1 0 2 .9 2 2v5Z"/>
  <path class="xmas-plough-glass" d="M51 15h8.4l1.8 7.5H51Z"/>
  <rect class="xmas-plough-beacon" x="51" y="8.5" width="6" height="3.5" rx="1.2"/>
  <rect class="xmas-plough-frame" x="4" y="29" width="72" height="5" rx="1"/>
  <path class="xmas-plough-arm" d="M74 31.5h6"/>
  <path class="xmas-plough-blade" d="M79 22c7 3 10.5 11 10 25h-9.5c.8-9-1-17-4.5-22.5Z"/>
  <path class="xmas-plough-blade-edge" d="M80 46.5h9.6"/>
  <g class="xmas-plough-wheel" transform="translate(20 40)"><circle r="7.5"/><circle class="hub" r="2.6"/><path class="spoke" d="M0-5.2V5.2M-5.2 0H5.2"/></g>
  <g class="xmas-plough-wheel" transform="translate(60 40)"><circle r="7.5"/><circle class="hub" r="2.6"/><path class="spoke" d="M0-5.2V5.2M-5.2 0H5.2"/></g>
</svg>`

let driving: Promise<void> | null = null

/** Drives the plough across the window, clearing the snow there. Settles once it has gone. */
export function driveSnowplough(): Promise<void> {
  if (driving) return driving
  if (reducedMotion() || typeof document.body.animate !== 'function') return Promise.resolve()
  const truck = document.createElement('div')
  truck.className = 'xmas-plough'
  truck.setAttribute('aria-hidden', 'true')
  truck.innerHTML = ART
  truck.style.bottom = `${window.innerHeight - groundLevel()}px`
  document.body.append(truck)

  const end = window.innerWidth + 20
  const drive = truck.animate([{ transform: `translateX(${-WIDTH - 10}px)` }, { transform: `translateX(${end}px)` }], {
    duration: ((end + WIDTH + 10) / SPEED) * 1000,
    easing: 'linear',
  })

  // Each frame the blade clears from where it was to where it is now.
  let blade = -1
  let frame = 0
  const clear = () => {
    const box = truck.getBoundingClientRect()
    const now = box.left + box.width * BLADE
    if (now > 0) plough(Math.max(0, blade), now)
    blade = now
    frame = requestAnimationFrame(clear)
  }
  frame = requestAnimationFrame(clear)

  driving = drive.finished
    .catch(() => undefined)
    .then(() => {
      cancelAnimationFrame(frame)
      truck.remove()
      driving = null
    })
  return driving
}
