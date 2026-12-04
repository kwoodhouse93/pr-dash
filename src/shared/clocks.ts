/*
 * The Christmas scene's clocks tell the time. Kept apart from scene.ts so the desktop sidebar can load it on its own.
 */

/** Turns the hands of any clock in the scene to the time. */
export function setClocks(root: ParentNode, now = new Date()) {
  const minutes = now.getHours() * 60 + now.getMinutes()
  for (const hand of root.querySelectorAll('[data-hand]')) {
    const angle = hand.getAttribute('data-hand') === 'hour' ? ((minutes % 720) / 720) * 360 : (minutes % 60) * 6
    hand.setAttribute('transform', `rotate(${angle} ${hand.getAttribute('data-x')} ${hand.getAttribute('data-y')})`)
  }
}
