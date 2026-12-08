/**
 * Animations that never end, such as the Christmas lights, the fire in the scene and the ring around a running
 * check, are moved on by hand 30 times a second instead of on every frame the screen draws. On a 120 Hz display
 * that is a quarter of the work, and they look the same. They stand still while the window is out of sight, and
 * carry on from where they were. Shared by the dashboard and the desktop sidebar, which bundles this file.
 */

const STEP_MS = 1000 / 30
const held = new Set<Animation>()
let timer = 0
let last = 0
let lookAgain = true

export function startDecorClock() {
  document.addEventListener('animationstart', noticed, true)
  document.addEventListener('visibilitychange', wake)
  wake()
}

function noticed() {
  lookAgain = true
  wake()
}

function wake() {
  if (document.hidden) {
    clearInterval(timer)
    timer = 0
  } else if (!timer) {
    lookAgain = true
    last = performance.now()
    timer = window.setInterval(tick, STEP_MS)
  }
}

function tick() {
  const now = performance.now()
  const elapsed = now - last
  last = now
  if (lookAgain) {
    lookAgain = false
    takeOver()
  }
  for (const animation of held) {
    const target = (animation.effect as KeyframeEffect | null)?.target
    // Gone with its element, or replaced when its style changed.
    if (animation.playState === 'idle' || !target?.isConnected) {
      held.delete(animation)
      continue
    }
    animation.currentTime = (Number(animation.currentTime) || 0) + elapsed
  }
  if (!held.size) {
    clearInterval(timer)
    timer = 0
  }
}

function takeOver() {
  for (const animation of document.getAnimations()) {
    if (held.has(animation) || !(animation instanceof CSSAnimation) || animation.playState !== 'running') continue
    if (animation.effect?.getTiming().iterations !== Infinity) continue
    animation.pause()
    held.add(animation)
  }
}
