import { inSight as pageInSight, onSight } from './desktop-window.ts'

/**
 * Snow for the Christmas decorations: it drifts down over the page, settles on the merge column's buttons and
 * along the top of the status bar, and falls off a button when it is pressed. It is one canvas over everything
 * that takes no clicks, and it reads where the buttons are without changing them.
 */

import type { SnowAmount } from '../shared/christmas.ts'
import { reducedMotion } from './animations.ts'
import { themeColor } from './theme.ts'

/** What snow settles on. A split button is one perch, so its snow runs across the join between its halves. */
const PERCHES = 'td.merge .merge-split, td.merge button:not(.merge-split *)'
/** Flakes on a window of 1440 by 900. A smaller window has fewer. */
const FLAKES: Record<SnowAmount, number> = { flurry: 45, snowfall: 120, blizzard: 280 }
/** A pile is kept in columns this many pixels wide. */
const COLUMN = 3
/** How high snow builds on a button, and on the ground. */
const PILE_MOST = 5
const GROUND_MOST = 9
/** The snow is drawn at most this often. The canvas covers the whole window, so each frame is costly to show. */
const FRAME_MS = 1000 / 30

type Flake = { x: number; y: number; r: number; fall: number; sway: number; alpha: number }
type Bit = { x: number; y: number; vx: number; vy: number; r: number }

let stopWatching = () => {}
let canvas: HTMLCanvasElement | null = null
let ctx: CanvasRenderingContext2D | null = null
let width = 0
let height = 0
/** How far down the ground is: the top of the status bar, or the bottom of the window where there is no bar in sight. */
let floor = 0
let flakes: Flake[] = []
let bits: Bit[] = []
let ground: number[] = []
let wanted = 0
let frame = 0
let last = 0
let colors = { snow: '#fff', shade: 'transparent' }
let pointer = { x: -1e4, y: -1e4 }
/** Snow on each button, by column. Kept on the element, so it goes when the button does. */
const piles = new WeakMap<Element, Float32Array>()
/** Which columns of each button's top are in sight, and when that was last looked at. */
const sight = new WeakMap<Element, { at: number; open: Uint8Array }>()
/** How round each button's top corners are, read once. */
const radii = new WeakMap<Element, number>()
/** How often, in milliseconds, what covers the buttons is looked at again, and how far apart along the top. Looking is costly: the page has to be laid out and searched at each point. */
const SIGHT_MS = 400
const SIGHT_STEP = 4
let perches: Element[] = []
let perchesAt = 0

/** Starts the snow, or changes how much falls. */
export function startSnow(amount: SnowAmount) {
  if (reducedMotion()) return stopSnow()
  if (!canvas) mount()
  colors = { snow: themeColor('snow'), shade: themeColor('snow-shade') }
  wanted = Math.round(FLAKES[amount] * Math.min(1.4, (width * height) / (1440 * 900)))
  while (flakes.length < wanted) flakes.push(flake(false))
  flakes.length = wanted
  if (!frame) frame = requestAnimationFrame(tick)
}

export function stopSnow() {
  cancelAnimationFrame(frame)
  frame = 0
  canvas?.remove()
  canvas = null
  ctx = null
  flakes = []
  bits = []
  ground = []
  window.removeEventListener('resize', resize)
  window.removeEventListener('pointermove', follow, true)
  window.removeEventListener('pointerdown', shake, true)
  stopWatching()
}

function mount() {
  canvas = document.createElement('canvas')
  canvas.className = 'xmas-snow'
  canvas.setAttribute('aria-hidden', 'true')
  document.body.append(canvas)
  ctx = canvas.getContext('2d')
  resize()
  window.addEventListener('resize', resize)
  window.addEventListener('pointermove', follow, true)
  window.addEventListener('pointerdown', shake, true)
  stopWatching = onSight(wake)
}

/** The canvas has one pixel for each CSS pixel, even on a sharper screen. Soft snow looks no different, and a quarter of the pixels is far cheaper to show. */
function resize() {
  if (!canvas || !ctx) return
  width = window.innerWidth
  height = window.innerHeight
  canvas.width = width
  canvas.height = height
  floor = groundLevel()
  const columns = Math.ceil(width / COLUMN)
  ground = Array.from({ length: columns }, (_, index) => ground[index] ?? 0)
}

/** Where snow lies and the plough drives. The review page covers the status bar, so there it is the bottom of the window. */
export function groundLevel(): number {
  const bar = document.querySelector('.dv-page') ? null : document.querySelector('.status-bar')
  return bar?.getBoundingClientRect().top ?? window.innerHeight
}

function follow(event: PointerEvent) {
  pointer = { x: event.clientX, y: event.clientY }
}

/** A pressed button shrugs off its snow. */
function shake(event: PointerEvent) {
  const button = event.target instanceof Element ? event.target.closest(PERCHES) : null
  if (button) knockOff(button)
}

/** Nothing falls while the page is out of sight, and it picks up again where it was. */
function wake() {
  if (!pageInSight()) {
    cancelAnimationFrame(frame)
    frame = 0
  } else if (!frame && canvas) {
    last = 0
    frame = requestAnimationFrame(tick)
  }
}

function flake(fromTop: boolean): Flake {
  return {
    x: Math.random() * width,
    y: fromTop ? -10 - Math.random() * 60 : Math.random() * height,
    r: 0.8 + Math.random() * 2,
    fall: 0.35 + Math.random() * 0.75,
    sway: Math.random() * Math.PI * 2,
    alpha: 0.35 + Math.random() * 0.6,
  }
}

/** Where a button's top is and how its corners round off, as it is drawn right now. */
type Perch = { element: Element; left: number; top: number; right: number; radius: number; pile: Float32Array; open: Uint8Array }

function visiblePerches(now: number): Perch[] {
  // The buttons are looked up a few times a second. Where they are is read every frame, so snow moves with them.
  if (now - perchesAt > 300) {
    perches = [...document.querySelectorAll(PERCHES)]
    perchesAt = now
    floor = groundLevel()
  }
  const shown: Perch[] = []
  for (const element of perches) {
    const box = element.getBoundingClientRect()
    if (box.width === 0 || box.bottom < 0 || box.top > height) continue
    const columns = Math.max(2, Math.round(box.width / COLUMN))
    let pile = piles.get(element)
    if (!pile || pile.length !== columns) {
      pile = new Float32Array(columns)
      piles.set(element, pile)
    }
    const open = inSight(element, box, columns, now)
    if (!open.some(Boolean)) continue
    let radius = radii.get(element)
    if (radius === undefined) {
      // A split button's own box has no corners: its first half's are the ones at its ends.
      const corner = element.matches('button') ? element : (element.querySelector('button') ?? element)
      radius = Number.parseFloat(getComputedStyle(corner).borderTopLeftRadius) || 0
      radii.set(element, radius)
    }
    shown.push({ element, left: box.left, top: box.top, right: box.right, radius, pile, open })
  }
  return shown
}

/**
 * Which columns of a button's top nothing is drawn over, such as a drawer, a popup or the header: the button's
 * own edge and the space just above it where snow sits must both be what is under the pointer there.
 */
function inSight(element: Element, box: DOMRect, columns: number, now: number): Uint8Array {
  const kept = sight.get(element)
  if (kept && kept.open.length === columns && now - kept.at < SIGHT_MS) return kept.open
  const open = new Uint8Array(columns)
  const row = element.closest('tr')
  for (let start = 0; start < columns; start += SIGHT_STEP) {
    const x = Math.min(box.right - 1, box.left + (start + SIGHT_STEP / 2) * COLUMN)
    const edge = document.elementFromPoint(x, box.top + 2)
    const above = document.elementFromPoint(x, box.top - 3)
    const clear = Boolean(edge && element.contains(edge) && above && row?.contains(above))
    open.fill(clear ? 1 : 0, start, start + SIGHT_STEP)
  }
  sight.set(element, { at: now, open })
  return open
}

/** How far the button's top edge has dropped `x` pixels in from its side, where the corner rounds off. */
function cornerDrop(perch: Perch, x: number): number {
  const fromSide = Math.min(x - perch.left, perch.right - x)
  if (fromSide >= perch.radius) return 0
  const inward = perch.radius - Math.max(0, fromSide)
  return perch.radius - Math.sqrt(Math.max(0, perch.radius ** 2 - inward ** 2))
}

/** The most snow a column holds: less towards the ends, so a pile slopes off the corners. */
function columnMost(pile: Float32Array, index: number): number {
  const fromEnd = Math.min(index, pile.length - 1 - index) + 1
  return PILE_MOST * Math.min(1, fromEnd / 5)
}

function settle(pile: Float32Array, index: number, amount: number) {
  for (const [offset, share] of [
    [0, 0.9],
    [-1, 0.5],
    [1, 0.5],
    [-2, 0.2],
    [2, 0.2],
  ] as const) {
    const at = index + offset
    if (at >= 0 && at < pile.length) pile[at] = Math.min(columnMost(pile, at), pile[at]! + amount * share)
  }
}

function settleOnGround(x: number, amount: number) {
  const index = Math.floor(x / COLUMN)
  for (const [offset, share] of [
    [0, 0.5],
    [-1, 0.25],
    [1, 0.25],
  ] as const) {
    const at = index + offset
    if (at >= 0 && at < ground.length) ground[at] = Math.min(GROUND_MOST * (0.75 + 0.25 * Math.sin(at * 0.21)), ground[at]! + amount * share)
  }
}

/** How much snow lies on the ground, from 0 to 1. */
export function groundCover(): number {
  if (!ground.length) return 0
  return ground.reduce((sum, depth) => sum + depth, 0) / (ground.length * GROUND_MOST * 0.75)
}

/**
 * A plough's blade going right from `from` to `to` along the ground: the snow there is lifted and
 * thrown ahead of the blade, where it lands and is pushed on again, until it goes off the edge.
 */
export function plough(from: number, to: number) {
  const first = Math.max(0, Math.floor(from / COLUMN))
  const last = Math.min(ground.length - 1, Math.floor(to / COLUMN))
  for (let index = first; index <= last; index++) {
    const depth = ground[index]!
    if (depth <= 0) continue
    ground[index] = 0
    for (let lump = 0; lump < Math.ceil(depth / 2.5); lump++) {
      bits.push({
        x: to + 1 + Math.random() * 3,
        y: floor - Math.random() * depth,
        vx: 1.6 + Math.random() * 2.6,
        vy: -1.2 - Math.random() * 2.6,
        r: 0.8 + Math.random() * 1.2,
      })
    }
  }
}

function knockOff(element: Element) {
  const pile = piles.get(element)
  if (!pile) return
  const box = element.getBoundingClientRect()
  const middle = box.left + box.width / 2
  pile.forEach((depth, index) => {
    const x = box.left + index * COLUMN + COLUMN / 2
    for (let lump = 0; lump < Math.ceil(depth / 1.5); lump++) {
      bits.push({
        x,
        y: box.top - Math.random() * depth,
        vx: ((x - middle) / box.width) * 3 + (Math.random() - 0.5) * 1.2,
        vy: -1 - Math.random() * 2.2,
        r: 0.8 + Math.random() * 1.2,
      })
    }
  })
  pile.fill(0)
}

function tick(now: number) {
  if (!ctx || !canvas) return
  frame = requestAnimationFrame(tick)
  // A little early still counts, so a 60 Hz display draws every other frame rather than every third.
  if (last && now - last < FRAME_MS - 4) return
  // Paced by the clock, so it falls at the same speed on any display.
  const step = last ? Math.min(6, (now - last) / 16.7) : 1
  last = now
  const shown = visiblePerches(now)
  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = colors.snow

  for (const f of flakes) {
    const before = f.y
    f.y += f.fall * step
    f.sway += 0.02 * step
    f.x += (Math.sin(f.sway) * 0.45 + 0.08) * step
    // The pointer brushes flakes aside.
    const dx = f.x - pointer.x
    const dy = f.y - pointer.y
    const distance = Math.hypot(dx, dy)
    if (distance < 60) {
      const push = (1 - distance / 60) * 2.2 * step
      f.x += (dx / (distance + 1)) * push
      f.y += (dy / (distance + 1)) * push * 0.4
    }
    let landed = false
    for (const perch of shown) {
      if (f.x < perch.left || f.x > perch.right) continue
      const index = Math.min(perch.pile.length - 1, Math.floor((f.x - perch.left) / COLUMN))
      if (!perch.open[index]) continue
      const surface = perch.top + cornerDrop(perch, f.x) - perch.pile[index]!
      // Only a flake coming down from above lands, not one drifting in from the side.
      if (f.y >= surface && before <= perch.top + 3) {
        settle(perch.pile, index, f.r * 1.2)
        landed = true
        break
      }
    }
    const column = Math.floor(f.x / COLUMN)
    if (!landed && column >= 0 && column < ground.length && f.y >= floor - ground[column]!) {
      settleOnGround(f.x, f.r)
      landed = true
    }
    if (f.x > width + 5) f.x = -5
    if (landed || f.y > floor + 5) Object.assign(f, flake(true))
    ctx.globalAlpha = f.alpha
    ctx.beginPath()
    ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1

  // Each pile is drawn twice, a pixel higher in the shade colour first, so its top edge shows on a light page.
  // A blurred shadow looks much the same and costs far more to draw.
  for (const perch of shown) drawPile(perch)
  drawGround()

  for (let index = bits.length - 1; index >= 0; index--) {
    const bit = bits[index]!
    bit.vy += 0.22 * step
    bit.x += bit.vx * step
    bit.y += bit.vy * step
    const column = Math.floor(bit.x / COLUMN)
    if (column >= 0 && column < ground.length && bit.y >= floor - ground[column]!) {
      settleOnGround(bit.x, bit.r * 0.5)
      bits.splice(index, 1)
      continue
    }
    if (bit.y > floor + 10) {
      bits.splice(index, 1)
      continue
    }
    ctx.beginPath()
    ctx.arc(bit.x, bit.y, bit.r, 0, Math.PI * 2)
    ctx.fill()
  }
}

/** A pile drawn along the button's top edge, sitting on it and following its corners down. */
function drawPile(perch: Perch) {
  const { pile } = perch
  if (!pile.some((depth) => depth > 0.3)) return
  ctx!.fillStyle = colors.shade
  pileShape(perch, 1)
  ctx!.fillStyle = colors.snow
  pileShape(perch, 0)
}

function pileShape(perch: Perch, lift: number) {
  const { pile } = perch
  const at = (index: number) => Math.min(perch.right, perch.left + index * COLUMN + COLUMN / 2)
  // Drawn a pixel into the button, so no gap shows between the snow and the edge it sits on.
  const base = (x: number) => perch.top + cornerDrop(perch, x) + 1 - lift
  // Only where the button is in sight: snow on a covered part stays there, unseen, until it is uncovered.
  ctx!.save()
  ctx!.beginPath()
  for (let index = 0; index < pile.length; index++) {
    if (perch.open[index]) ctx!.rect(perch.left + index * COLUMN, perch.top - PILE_MOST - 6, COLUMN, PILE_MOST + perch.radius + 10)
  }
  ctx!.clip()
  ctx!.beginPath()
  ctx!.moveTo(perch.left, base(perch.left) + perch.radius * 0.3)
  for (let index = 0; index < pile.length; index++) {
    const x = at(index)
    ctx!.lineTo(x, base(x) - pile[index]!)
  }
  ctx!.lineTo(perch.right, base(perch.right) + perch.radius * 0.3)
  for (let index = pile.length - 1; index >= 0; index--) {
    const x = at(index)
    ctx!.lineTo(x, base(x))
  }
  ctx!.closePath()
  ctx!.fill()
  ctx!.restore()
}

function drawGround() {
  if (!ground.some((depth) => depth > 0.3)) return
  ctx!.fillStyle = colors.shade
  groundShape(1)
  ctx!.fillStyle = colors.snow
  groundShape(0)
}

function groundShape(lift: number) {
  ctx!.beginPath()
  ctx!.moveTo(0, floor)
  ground.forEach((depth, index) => {
    ctx!.lineTo(index * COLUMN + COLUMN / 2, floor - depth - lift)
  })
  ctx!.lineTo(width, floor)
  ctx!.closePath()
  ctx!.fill()
}
