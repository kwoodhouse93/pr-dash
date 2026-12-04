/**
 * The Christmas decorations: fairy lights along the header, snow, gift-wrapped merge buttons, baubles on project
 * headings, trees and candles in the day's tally, a countdown, and a sleigh when a merge lands. Everything here
 * draws on top of the page or swaps a sound. None of it changes what a control does.
 */

import { createContext, type CSSProperties, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  agentCandles,
  type Christmas,
  type Extra,
  LIGHT_PATTERNS,
  type LightColours,
  type LightPattern,
  mergeTrees,
  SNOW_AMOUNTS,
  sleepsToChristmas,
  TREE_SIZE,
} from '../shared/christmas.ts'
import { reducedMotion } from './animations.ts'
import { setSnowflakeConfetti } from './confetti.ts'
import { flySleigh, setMergeSleigh } from './sleigh.ts'
import { startSnow, stopSnow } from './snow.ts'
import { lightsOn, plugIn, setSleighbellMerges, tink } from './sounds.ts'

export { flySleigh }

const ChristmasContext = createContext<Christmas | null>(null)
export const ChristmasProvider = ChristmasContext.Provider
/** The decorations that are up, or null. */
export function useChristmas(): Christmas | null {
  return useContext(ChristmasContext)
}

/** How long a merge button stays unwrapped after it is pressed, if it is still there. */
const UNWRAPPED_MS = 6000

/** Puts up what is not drawn by a component: snow, the wrapping on merge buttons, and the merge's sound and send-off. */
export function useChristmasEffects(christmas: Christmas | null) {
  const snow = christmas?.snow ?? 'off'
  const lit = Boolean(christmas) && christmas?.lights !== 'off'
  useEffect(() => {
    if (snow === 'off') return stopSnow()
    // Snow waits for lights being plugged in, and starts once they are on.
    if (lit && plugging) {
      const start = () => startSnow(snow)
      whenLit.add(start)
      return () => {
        whenLit.delete(start)
      }
    }
    startSnow(snow)
  }, [snow, lit])
  useEffect(() => stopSnow, [])

  useEffect(() => {
    setSleighbellMerges(Boolean(christmas?.sleighbells))
    setSnowflakeConfetti(Boolean(christmas))
    setMergeSleigh(Boolean(christmas?.sleigh))
  }, [christmas])

  const gifts = Boolean(christmas?.gifts)
  useEffect(() => {
    if (!gifts) return
    const root = document.documentElement
    root.dataset.xmasGifts = ''
    // Pressing a wrapped button pulls its bow off. It is wrapped again a while later if it is still there.
    const unwrap = (event: PointerEvent) => {
      const button = event.target instanceof Element ? event.target.closest('.primary.merge') : null
      if (!button || button.classList.contains('unwrapped')) return
      button.classList.add('unwrapped')
      window.setTimeout(() => button.classList.remove('unwrapped'), UNWRAPPED_MS)
    }
    window.addEventListener('pointerdown', unwrap, true)
    return () => {
      delete root.dataset.xmasGifts
      window.removeEventListener('pointerdown', unwrap, true)
    }
  }, [gifts])
}

let introAsked = false
/** Whether lights are being plugged in, and what waits for them to come on. */
let plugging = false
const whenLit = new Set<() => void>()

function lightsAreOn() {
  plugging = false
  for (const run of whenLit) run()
  whenLit.clear()
}

/** Asks the lights to play their switching on the next time they are put up, rather than simply being lit. */
export function askLightsIntro() {
  introAsked = true
  plugging = true
}

const COLOURS: Record<LightColours, string[]> = {
  multi: ['var(--xmas-red)', 'var(--xmas-gold)', 'var(--xmas-green)', 'var(--xmas-blue)', 'var(--xmas-purple)'],
  warm: ['var(--xmas-warm)'],
  accent: ['var(--accent)', 'color-mix(in oklab, var(--accent) 55%, var(--xmas-warm))'],
}
/** How far the wire sags between hooks, and how far apart the hooks are. */
const SAG = 13
const SWAG = 170
const BULB_STEP_MS = 40

type Bulb = { x: number; y: number; angle: number }
type Phase = 'dark' | 'plug' | 'lighting' | 'burst' | 'on'

/** A number from 0 to 1 that is the same for the same index every time, so bulbs keep their own timing. */
function steady(index: number): number {
  const x = Math.sin(index * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

/** Where the wire runs and where each bulb hangs from it, for a header this wide. */
function stringLights(width: number): { wire: string; bulbs: Bulb[] } {
  const swags = Math.max(3, Math.round(width / SWAG))
  const span = width / swags
  let wire = ''
  const bulbs: Bulb[] = []
  for (let swag = 0; swag < swags; swag++) {
    const x0 = swag * span + (swag === 0 ? 14 : 0)
    const x1 = (swag + 1) * span
    const cx = (x0 + x1) / 2
    const cy = 2 + 2 * SAG
    wire += `M${x0} 2Q${cx} ${cy} ${x1} 2`
    for (const t of [0.14, 0.38, 0.62, 0.86]) {
      const x = (1 - t) ** 2 * x0 + 2 * t * (1 - t) * cx + t * t * x1
      const y = (1 - t) ** 2 * 2 + 2 * t * (1 - t) * cy + t * t * 2
      const dx = 2 * (1 - t) * (cx - x0) + 2 * t * (x1 - cx)
      const dy = 2 * (1 - t) * (cy - 2) + 2 * t * (2 - cy)
      bulbs.push({ x, y, angle: ((Math.atan2(dy, dx) * 180) / Math.PI) * 0.6 })
    }
  }
  return { wire, bulbs }
}

/**
 * A string of lights hanging from the bottom of the header. Put up by the festive button or from Settings, it is
 * plugged in first: the page dims, a spark runs along the wire lighting each bulb, and they all flash.
 */
export function FairyLights({ pattern, colours }: { pattern: LightPattern; colours: LightColours }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  // Read once, as the lights go up. React may run the effect below twice, so it is kept here rather than cleared.
  const asked = useRef(introAsked)
  const [phase, setPhase] = useState<Phase>(() => (introAsked && !reducedMotion() ? 'dark' : 'on'))
  const [lit, setLit] = useState(0)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    setWidth(element.clientWidth)
    return () => observer.disconnect()
  }, [])

  const { wire, bulbs } = stringLights(width)

  useEffect(() => {
    introAsked = false
    mounted.current = true
    if (!asked.current) return
    if (reducedMotion()) {
      lightsAreOn()
      return lightsOn()
    }
    const timers: number[] = []
    const at = (ms: number, run: () => void) => timers.push(window.setTimeout(run, ms))
    const count = Math.max(1, Math.round((ref.current?.clientWidth ?? 1200) / SWAG)) * 4
    at(450, () => {
      setPhase('plug')
      plugIn()
    })
    at(850, () => setPhase('lighting'))
    for (let index = 1; index <= count; index++) at(850 + index * BULB_STEP_MS, () => setLit(index))
    const lightingEnds = 850 + count * BULB_STEP_MS + 250
    at(lightingEnds, () => {
      setPhase('burst')
      lightsOn()
    })
    at(lightingEnds + 800, () => {
      setPhase('on')
      lightsAreOn()
    })
    return () => {
      timers.forEach(window.clearTimeout)
      // Taken down part way through, nothing is left waiting for it. React in development runs the effect again
      // straight away, which is not being taken down, so this waits a moment to see.
      mounted.current = false
      window.setTimeout(() => {
        if (!mounted.current) lightsAreOn()
      })
    }
  }, [])

  const palette = COLOURS[colours]
  const spark = phase === 'lighting' && lit > 0 ? bulbs[Math.min(lit, bulbs.length) - 1] : null
  return (
    <div ref={ref} className="xmas-lights" data-pattern={phase === 'on' ? pattern : 'steady'} data-phase={phase} aria-hidden="true">
      {phase === 'on' ? null : <div className="xmas-dim" data-shown={phase !== 'burst'} />}
      <span className="xmas-socket" />
      <span className="xmas-plug" data-in={phase !== 'dark'} />
      <svg className="xmas-wire" width={width} height={SAG * 2 + 4} aria-hidden="true">
        <path d={wire} />
      </svg>
      {bulbs.map((bulb, index) => (
        <i
          key={index}
          className="xmas-bulb"
          data-lit={phase === 'on' || phase === 'burst' || index < lit}
          data-flick={phase === 'lighting' && index < lit}
          style={
            {
              left: bulb.x,
              top: bulb.y + 2,
              transform: `rotate(${bulb.angle}deg)`,
              '--c': palette[index % palette.length],
              '--i': index,
              '--k': index % 24,
              '--odd': index % 2,
              '--d': `${(1.4 + steady(index) * 2).toFixed(2)}s`,
              '--r': `${(-steady(index + 99) * 3).toFixed(2)}s`,
            } as CSSProperties
          }
        />
      ))}
      {spark ? <span className="xmas-spark" style={{ left: spark.x, top: spark.y }} /> : null}
    </div>
  )
}

/** The button that puts the decorations up, offered through December until they are. */
export function FestiveButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="tool-btn xmas-gift-tool" title="Something festive" aria-label="Something festive" onClick={onClick}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect className="box" x="3.5" y="9" width="13" height="8.5" rx="1.2" />
        <rect className="lid" x="2.5" y="6.5" width="15" height="3.2" rx="1" />
        <path className="ribbon" d="M10 6.5v11" />
        <path className="bow" d="M10 6.4C8.6 3.6 5.6 3 5.6 4.9c0 1.4 2.2 1.6 4.4 1.5Zm0 0c1.4-2.8 4.4-3.4 4.4-1.5 0 1.4-2.2 1.6-4.4 1.5Z" />
      </svg>
      <i className="xmas-glint" />
    </button>
  )
}

/** Sleeps to Christmas, by the page tabs. Gone once the day has passed. */
export function Countdown({ now }: { now: Date }) {
  const sleeps = sleepsToChristmas(now)
  if (sleeps === null) return null
  return (
    <span className="xmas-countdown">
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path d="m6 .8 1.3 3.4 3.6.2-2.8 2.3.9 3.5L6 8.2 3 10.2l.9-3.5L1.1 4.4l3.6-.2Z" />
      </svg>
      {sleeps === 0 ? 'Merry Christmas' : sleeps === 1 ? '1 sleep to go' : `${sleeps} sleeps to go`}
    </span>
  )
}

/** Where a tree's baubles hang, in the order they go on. */
const TREE_BAUBLES: [x: number, y: number, colour: string][] = [
  [11, 21, 'var(--xmas-red)'],
  [7, 17.5, 'var(--xmas-gold)'],
  [15, 17, 'var(--xmas-blue)'],
  [9.5, 12.5, 'var(--xmas-purple)'],
  [13, 10.5, 'var(--xmas-red)'],
]

/** The day's merges as trees in place of ticks: a bauble for each, a star when a tree is full, then the next. */
export function MergeTrees({ count }: { count: number }) {
  return (
    <span className="xmas-trees" aria-hidden="true">
      {mergeTrees(count).map((baubles, index) => (
        <svg
          key={index}
          viewBox="0 0 22 26"
          className="xmas-tree"
          aria-hidden="true"
          style={{ '--grow': 0.72 + (0.28 * baubles) / TREE_SIZE } as CSSProperties}
        >
          <path className="pine" d="M11 3 3 14h4l-5 9h18l-5-9h4z" />
          <rect className="trunk" x="9.5" y="23" width="3" height="3" />
          {TREE_BAUBLES.slice(0, baubles).map(([x, y, colour], bauble) => (
            <circle key={bauble} className="bauble" cx={x} cy={y} r="1.6" style={{ fill: colour }} />
          ))}
          <path className="star" data-lit={baubles === TREE_SIZE} d="m11 0 .9 1.9 2 .2-1.5 1.3.5 2L11 4.3l-1.9 1.1.5-2-1.5-1.3 2-.2Z" />
        </svg>
      ))}
    </span>
  )
}

/** Candle heights, in pixels, so a row of them is uneven but stays the same from one look to the next. */
const CANDLE_HEIGHTS = [12, 16, 10, 14, 17, 11, 15, 13]

/** The day's agents as candles in place of ticks: a candle for every two, lit by the second. */
export function AgentCandles({ count }: { count: number }) {
  const candles = agentCandles(count)
  return (
    <span className="xmas-candles" data-glow={candles.some(Boolean)} aria-hidden="true">
      {candles.map((lit, index) => (
        <span key={index} className="xmas-candle" style={{ height: CANDLE_HEIGHTS[index % CANDLE_HEIGHTS.length] }}>
          {lit ? <span className="xmas-flame" style={{ animationDelay: `${-steady(index) * 2}s` }} /> : null}
        </span>
      ))}
    </span>
  )
}

const BAUBLE_COLOURS = ['var(--xmas-red)', 'var(--xmas-gold)', 'var(--xmas-green)', 'var(--xmas-blue)', 'var(--xmas-purple)']

/** A number for a name, so a heading always gets the same baubles. */
function hash(text: string): number {
  let value = 0
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) | 0
  return Math.abs(value)
}

/** Three baubles hanging from a project's heading. Knocking one sets it swinging towards you and back. */
export function Baubles({ seed }: { seed: string }) {
  const christmas = useChristmas()
  if (!christmas?.baubles) return null
  const start = hash(seed)
  return (
    <span className="xmas-hook" aria-hidden="true">
      {[16, 30, 21].map((length, index) => (
        <span
          key={index}
          className="xmas-bauble"
          style={
            {
              '--len': `${length}px`,
              '--c': BAUBLE_COLOURS[(start + index * 2) % BAUBLE_COLOURS.length],
              '--swing': `${2.2 + steady(start + index) * 1.2}s`,
              left: index * 24,
            } as CSSProperties
          }
          onClick={(event) => {
            event.stopPropagation()
            knock(event.currentTarget.querySelector('b'))
          }}
        >
          <b />
        </span>
      ))}
    </span>
  )
}

/** A bauble knocked: it swings towards you and away, growing and darkening a little, and settles. */
function knock(bauble: Element | null) {
  tink()
  if (!bauble || reducedMotion()) return
  bauble.animate(
    [
      { transform: 'scale(1)', filter: 'brightness(1)' },
      { transform: 'scale(0.93)', filter: 'brightness(0.8)' },
      { transform: 'scale(1.05)', filter: 'brightness(1.1)' },
      { transform: 'scale(0.96)', filter: 'brightness(0.9)' },
      { transform: 'scale(1.02)', filter: 'brightness(1.04)' },
      { transform: 'scale(1)', filter: 'brightness(1)' },
    ],
    { duration: 1400, easing: 'ease-out' },
  )
}

const PATTERN_LABELS: Record<LightPattern, string> = {
  steady: 'Steady',
  twinkle: 'Twinkle',
  chase: 'Chase',
  alternate: 'Alternate',
  wave: 'Wave',
  glow: 'Glow',
}
const COLOUR_LABELS: Record<LightColours, string> = { multi: 'Multicolour', warm: 'Warm white', accent: 'Theme' }
const EXTRA_LABELS: Record<Extra, string> = {
  gifts: 'Gift-wrapped Merge',
  sleighbells: 'Sleighbells',
  baubles: 'Baubles',
  trees: 'Merge trees',
  candles: 'Agent candles',
  sleigh: 'Merge sleigh',
  countdown: 'Countdown',
  fireplace: 'Fireplace',
}

/** Christmas in Settings, once the decorations have been put up this year. */
export function ChristmasSettings({ christmas, onChange, desktop }: { christmas: Christmas; onChange: (next: Christmas) => void; desktop: boolean }) {
  const set = (patch: Partial<Christmas>) => onChange({ ...christmas, ...patch })
  return (
    <>
      <div className="panel-row setting">
        <h3>Christmas</h3>
        <div className="segmented" role="group" aria-label="Christmas">
          <button type="button" aria-pressed={christmas.on} onClick={() => set({ on: true })}>
            On
          </button>
          <button type="button" aria-pressed={!christmas.on} onClick={() => set({ on: false })}>
            Off
          </button>
        </div>
      </div>
      {christmas.on ? (
        <>
          <div className="panel-row setting xmas-setting">
            <h3>Fairy lights</h3>
            <div className="segmented" role="group" aria-label="Fairy lights">
              {(['off', ...LIGHT_PATTERNS] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={christmas.lights === choice}
                  onClick={() => {
                    if (christmas.lights === 'off') askLightsIntro()
                    set({ lights: choice })
                  }}
                >
                  {choice === 'off' ? 'Off' : PATTERN_LABELS[choice]}
                </button>
              ))}
            </div>
          </div>
          {christmas.lights === 'off' ? null : (
            <div className="panel-row setting xmas-setting">
              <h3>Light colours</h3>
              <div className="segmented" role="group" aria-label="Light colours">
                {(Object.keys(COLOUR_LABELS) as LightColours[]).map((choice) => (
                  <button key={choice} type="button" aria-pressed={christmas.colours === choice} onClick={() => set({ colours: choice })}>
                    {COLOUR_LABELS[choice]}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="panel-row setting xmas-setting">
            <h3>Snow</h3>
            <div className="segmented" role="group" aria-label="Snow">
              {(['off', ...SNOW_AMOUNTS] as const).map((choice) => (
                <button key={choice} type="button" aria-pressed={christmas.snow === choice} onClick={() => set({ snow: choice })}>
                  {choice === 'off' ? 'Off' : choice[0]!.toUpperCase() + choice.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="panel-row setting xmas-setting">
            <h3>Trimmings</h3>
            <div className="xmas-extras" role="group" aria-label="Trimmings">
              {(Object.keys(EXTRA_LABELS) as Extra[])
                .filter((extra) => extra !== 'fireplace' || desktop)
                .map((extra) => (
                  <button key={extra} type="button" className="chip" aria-pressed={christmas[extra]} onClick={() => set({ [extra]: !christmas[extra] })}>
                    {EXTRA_LABELS[extra]}
                  </button>
                ))}
            </div>
          </div>
        </>
      ) : null}
    </>
  )
}
