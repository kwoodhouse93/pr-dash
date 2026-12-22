import { inSight } from './desktop-window.ts'
/**
 * The merge sleigh: when a merge lands, a sleigh and two reindeer fly across the top of the window, leaving a
 * trail of glitter. Christmas decorations choose whether it flies. Nothing flies with animations off.
 */

import { reducedMotion } from './animations.ts'

const FLIGHT_MS = 4600
const GLITTER_EVERY_MS = 45

let flying = false
let enabled = false

export function setMergeSleigh(on: boolean) {
  enabled = on
}

/** A reindeer facing left at a gallop, drawn at its own origin. `lead` gives it a red nose. */
function reindeer(x: number, lead: boolean): string {
  return `<g class="xmas-deer" transform="translate(${x} 0)">
    <g class="xmas-deer-bob">
      <path class="xmas-antler" d="M7 12 5 5M5.6 8 2.5 6.5M8.4 12l2.6-7M10.2 7.6l3-1.6"/>
      <path class="xmas-leg" d="M13 33 7 39l-3 .4M16 34l-2.5 8.5M30 33.5l6 5.5 3-.3M33 32l8.5 4.5"/>
      <path class="xmas-body" d="M9.5 27.5 6 17.8c-.7-1.8-2.2-2.6-4-2.4l-3.6.5c-.8.2-.9 1.2-.1 1.6l3.5 1.6L6 29c1.8 4.4 6 6.6 12 6.6h10c5.6 0 9.4-2.6 9.4-6.3 0-3.4-3.3-5.6-8.4-5.6H14c-2 0-3.6 1.4-4.5 3.8Z"/>
      <path class="xmas-tail" d="m37 26.5 3.2-2.2"/>
      ${lead ? '<circle class="xmas-nose" cx="-1.6" cy="15.9" r="1.9"/>' : ''}
    </g>
  </g>`
}

const SLEIGH = `<svg class="xmas-sleigh-art" viewBox="-6 0 246 62" aria-hidden="true">
  <path class="xmas-rein" d="M161 37C130 33 100 30 78 29.5M161 37C120 31 60 27 25 28.5"/>
  ${reindeer(0, true)}
  ${reindeer(52, false)}
  <g class="xmas-sleigh-body">
    <rect class="xmas-present" x="185" y="22" width="13" height="12" rx="1"/>
    <rect class="xmas-present b" x="197" y="17" width="13" height="17" rx="1"/>
    <path class="xmas-present-ribbon" d="M191.5 22v12M203.5 17v17M197 25h13"/>
    <path class="xmas-sleigh-shell" d="M160 50 162.5 35c.8-5.2 5.8-6.4 8.8-3l6 6.5h36l6.6-12.4c2-3.8 7.4-3.6 9 .4l1.4 3.5L226 50Z"/>
    <path class="xmas-sleigh-trim" d="M164 45h60"/>
    <path class="xmas-runner" d="M168 50v4.2M218 50v4.2M150 50c-1 4.8 2 4.6 6 4.6h70c6 0 8.6-3.4 9.4-8.6"/>
  </g>
</svg>`

/** Flies the sleigh across, once at a time. */
export function flySleigh() {
  if (!enabled || flying || reducedMotion() || !inSight() || typeof document.body.animate !== 'function') return
  flying = true
  const sleigh = document.createElement('div')
  sleigh.className = 'xmas-sleigh'
  sleigh.setAttribute('aria-hidden', 'true')
  sleigh.innerHTML = SLEIGH
  document.body.append(sleigh)

  const across = window.innerWidth + 320
  // From the right, rising, dipping and rising again, tilted with the way it is going.
  const path = [
    [0, 64, 4],
    [0.2, 34, 6],
    [0.45, 52, -4],
    [0.7, 26, 6],
    [1, 40, -2],
  ] as const
  const flight = sleigh.animate(
    path.map(([at, y, tilt]) => ({ offset: at, transform: `translate(${window.innerWidth + 20 - across * at}px, ${y}px) rotate(${tilt}deg)` })),
    { duration: FLIGHT_MS, easing: 'linear' },
  )

  const trail = window.setInterval(() => {
    const box = sleigh.getBoundingClientRect()
    glitter(box.right - 18, box.top + box.height * 0.75)
  }, GLITTER_EVERY_MS)

  flight.finished.finally(() => {
    window.clearInterval(trail)
    sleigh.remove()
    flying = false
  })
}

/** A speck of glitter that twinkles, drifts down and goes out. */
function glitter(x: number, y: number) {
  const speck = document.createElement('i')
  speck.className = Math.random() < 0.35 ? 'xmas-glitter white' : 'xmas-glitter'
  speck.setAttribute('aria-hidden', 'true')
  const size = 4 + Math.random() * 6
  speck.style.cssText = `left:${x + (Math.random() - 0.5) * 16}px;top:${y + (Math.random() - 0.5) * 12}px;width:${size}px;height:${size}px`
  document.body.append(speck)
  const animation = speck.animate(
    [
      { transform: 'scale(0.2) rotate(0deg)', opacity: 1 },
      { transform: 'scale(1) rotate(45deg)', opacity: 1, offset: 0.2 },
      { transform: `translate(${(Math.random() - 0.5) * 30}px, ${20 + Math.random() * 30}px) scale(0) rotate(120deg)`, opacity: 0 },
    ],
    { duration: 800 + Math.random() * 600, easing: 'ease-out' },
  )
  animation.finished.finally(() => speck.remove())
}
