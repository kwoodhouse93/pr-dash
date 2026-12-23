import { inSight } from './desktop-window.ts'
import { load, press, release, setPath } from 'button-sounds'

export type Sound = 'halo-space' | 'halo-shift' | 'halo-soft' | 'halo-hard' | 'tonal-on' | 'tonal-off'

/** The sounds in use. The build copies only these audio files, so a new one here is served without further setup. */
export const SOUNDS: Sound[] = ['halo-space', 'halo-shift', 'halo-soft', 'halo-hard', 'tonal-on', 'tonal-off']

/**
 * Which sound a control makes, first match first. A control can name its own with data-sound,
 * and data-sound="off" keeps it quiet. Anything matching no rule is silent.
 */
const RULES: [selector: string, sound: Sound][] = [
  // Actions that commit to something: merge, fix or resolve with an agent, send a reply, full sync, retry.
  ['.primary', 'halo-space'],
  // Moving between views: the pages on the rail, today's counts, and what a drawer shows.
  ['.refresh-tool', 'halo-hard'],
  [
    '.page-btn, .tally button, .tool-btn, .status-slot, .feedback-filters button, .feedback-hit, .agent-all, .pop-back, ' +
      '.settings-rail button, .settings-results button, ' +
      '.dv-tabs [role="tab"], .dv-panel-toggle, .dv-stack-pr',
    'halo-shift',
  ],
  // Switching something on or off, choosing from a list, and opening or closing a section.
  [
    '.chip, .chip-x, .sort, .segmented button, .switch, .mark-swatch, .mark-icon, .option, [role="menuitemradio"], ' +
      '[role="radio"], .theme-card, select.select, ' +
      '.thread-toggle, .queue-row-main, .queue-log-toggle, .agent-row, ' +
      '.dv-icon-btn, .dv-find-case, .dv-tree-file, .dv-tour-steps button, .dv-expand-button, .dv-plus',
    'halo-soft',
  ],
  // Everything else that does something: mark ready, resolve a thread, rebase, rerun checks, cancel, copy.
  ['.ghost, .danger, .menu-item, .queue-ic, .num-copy, .icon-btn, .dv-find-btn', 'halo-hard'],
  // Whatever else opens a popup or a panel. A section's or a diff file's own toggle is sounded by fold.
  ['[aria-expanded]:not(.section-toggle, .dv-caret)', 'halo-soft'],
]

const VOLUME = 0.35

let enabled = false

export function soundFor(target: EventTarget | null): Sound | null {
  if (!(target instanceof Element)) return null
  const control = target.closest('button, select, [data-sound]')
  if (!control || control.matches(':disabled, [aria-disabled="true"]')) return null
  const named = control.getAttribute('data-sound')
  if (named === 'off') return null
  if (named && (SOUNDS as string[]).includes(named)) return named as Sound
  return RULES.find(([selector]) => control.matches(selector))?.[1] ?? null
}

/** Turns the sounds on or off. The audio is fetched the first time they are turned on. */
export function setSoundsEnabled(on: boolean) {
  enabled = on
  if (on) for (const sound of SOUNDS) load(sound)
  if (on && sleighbellMerges) loadSleighbells()
}

/** Listens once for the whole page, so a button needs no wiring of its own. */
export function installSounds() {
  setPath('/assets/sounds')
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!enabled || event.button !== 0) return
      if (closes(event.target)) return dismiss()
      const sound = soundFor(event.target)
      if (!sound) return
      play(press, sound)
      // The key comes back up wherever the pointer is let go, and only after it went down on a button.
      window.addEventListener('pointerup', () => play(release, sound), { once: true })
    },
    true,
  )
  // A click with no pointer behind it came from the keyboard.
  document.addEventListener(
    'click',
    (event) => {
      if (!enabled || event.detail !== 0) return
      if (closes(event.target)) return dismiss()
      const sound = soundFor(event.target)
      if (sound) play(press, sound)
    },
    true,
  )
}

function play(trigger: typeof press, sound: Sound) {
  trigger(sound, { volume: VOLUME, playbackRate: 0.97 + Math.random() * 0.06 })
}

/**
 * A stack or a section opening or closing. A click anywhere on its row does it, and so does a shortcut,
 * so this is played by what handles the change. Opening is pitched up and closing down.
 */
export function fold(opening: boolean) {
  if (enabled) press('halo-soft', { volume: VOLUME, playbackRate: opening ? 1.12 : 0.9 })
}

/** Whether what was pressed is the cross that closes a popup, a drawer or a dialog. */
function closes(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('button:is(.popover-close, .dv-find-close):not(:disabled)'))
}

/**
 * A popup, a drawer or a dialog closed without anything being done in it: by its cross, by Escape or by a
 * click outside. It is the sound of one opening, pitched down. Closing because an action ran is silent.
 */
export function dismiss() {
  if (enabled) press('halo-soft', { volume: VOLUME, playbackRate: 0.9 })
}

export type Chime = 'landed' | 'success' | 'warning' | 'error'

/** What a notice plays as it appears: each note is a sound, how fast it is played, and when in milliseconds. */
const CHIMES: Record<Chime, [sound: Sound, rate: number, at: number][]> = {
  // A rising major chord, for a merge that landed.
  landed: [
    ['tonal-on', 1, 0],
    ['tonal-on', 1.26, 90],
    ['tonal-on', 1.5, 180],
    ['tonal-on', 2, 290],
  ],
  success: [['tonal-on', 1.26, 0]],
  warning: [['tonal-off', 1, 0]],
  // Two falling notes.
  error: [
    ['tonal-off', 1, 0],
    ['tonal-off', 0.75, 130],
  ],
}

/** Plays the sound for a notice. Nobody pressed anything, so this is the only sound that plays unprompted. Out of view, the desktop notification makes its own. */
export function chime(kind: Chime) {
  if (!enabled || !inSight()) return
  if (kind === 'landed' && sleighbellMerges) {
    void sleighbells()
    return
  }
  for (const [sound, playbackRate, at] of CHIMES[kind]) {
    // One recording throughout, so the notes differ only by the pitch asked for.
    window.setTimeout(() => press(sound, { volume: VOLUME, playbackRate, sampleIndex: 0 }), at)
  }
}

let audio: AudioContext | null = null

/** The page's audio, made the first time a sound is synthesised. Null where the page may not make sound. */
function context(): AudioContext | null {
  if (typeof window.AudioContext !== 'function') return null
  try {
    audio ??= new window.AudioContext()
    return audio
  } catch {
    return null
  }
}

let sleighbellMerges = false

/** Whether a merge landing jingles sleighbells instead of its usual chord. Christmas decorations choose. */
export function setSleighbellMerges(on: boolean) {
  sleighbellMerges = on
  // Fetched ahead, so the first merge jingles straight away.
  if (on && enabled) loadSleighbells()
}

/** One strike of something small and metal or glass: a few partials that ring and die away. */
function strike(at: number, partials: [hz: number, gain: number, seconds: number][]) {
  const ctx = context()
  if (!ctx) return
  const start = ctx.currentTime + at
  for (const [hz, level, seconds] of partials) {
    const tone = ctx.createOscillator()
    const gain = ctx.createGain()
    tone.frequency.value = hz
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.linearRampToValueAtTime(level * VOLUME, start + 0.003)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + seconds)
    tone.connect(gain).connect(ctx.destination)
    tone.start(start)
    tone.stop(start + seconds + 0.05)
  }
}

/** A short hiss of noise above `hz`, for the rattle in a bell or the snap of a plug. */
function hiss(at: number, hz: number, level: number, seconds: number) {
  const ctx = context()
  if (!ctx) return
  const start = ctx.currentTime + at
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate)
  const noise = buffer.getChannelData(0)
  for (let index = 0; index < noise.length; index++) noise[index] = (Math.random() * 2 - 1) * (1 - index / noise.length) ** 3
  const source = ctx.createBufferSource()
  source.buffer = buffer
  const filter = ctx.createBiquadFilter()
  filter.type = 'highpass'
  filter.frequency.value = hz
  const gain = ctx.createGain()
  gain.gain.value = level * VOLUME
  source.connect(filter).connect(gain).connect(ctx.destination)
  source.start(start)
}

/**
 * A strap of sleighbells shaken four times: "Single jingle bells shaking 045" by Wastefield, CC0,
 * https://freesound.org/people/Wastefield/sounds/691327/, trimmed of its tail and layered in src/web/public/assets/sounds.
 */
const SLEIGHBELLS = '/assets/sounds/sleighbells.mp3'
let bells: Promise<AudioBuffer | null> | null = null

function loadSleighbells() {
  const ctx = context()
  if (!ctx) return null
  bells ??= fetch(SLEIGHBELLS)
    .then((response) => response.arrayBuffer())
    .then((data) => ctx.decodeAudioData(data))
    .catch(() => {
      bells = null
      return null
    })
  return bells
}

export async function sleighbells() {
  if (!enabled) return
  const ctx = context()
  const buffer = await loadSleighbells()
  if (!ctx || !buffer) return
  const source = ctx.createBufferSource()
  source.buffer = buffer
  const gain = ctx.createGain()
  gain.gain.value = VOLUME
  source.connect(gain).connect(ctx.destination)
  source.start()
}

/** A glass bauble knocked with a finger. */
export function tink() {
  if (!enabled) return
  const hz = 1900 + Math.random() * 700
  strike(0, [
    [hz, 0.16, 0.7],
    [hz * 2.73, 0.06, 0.35],
    [hz * 5.1, 0.025, 0.15],
  ])
}

/** A plug pushed into its socket. */
export function plugIn() {
  if (enabled) hiss(0, 1200, 0.9, 0.03)
}

/** Lights coming on: four rising bell notes. */
export function lightsOn() {
  if (!enabled) return
  const notes = [1047, 1319, 1568, 2093]
  notes.forEach((hz, index) => {
    strike(index * 0.11, [
      [hz, 0.2, 1.1],
      [hz * 2.76, 0.07, 0.5],
      [hz * 5.4, 0.03, 0.25],
    ])
  })
}

/**
 * The rush of a task flying to the agents, for as long as the flight takes. There is no recording of one,
 * so it is made here: noise through a filter that sweeps up and back, swelling and dying away.
 */
export function whoosh(ms: number) {
  if (!enabled || typeof window.AudioContext !== 'function') return
  try {
    audio ??= new window.AudioContext()
    const length = ms / 1000
    const start = audio.currentTime
    const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate)
    const noise = buffer.getChannelData(0)
    for (let index = 0; index < noise.length; index++) noise[index] = Math.random() * 2 - 1
    const source = audio.createBufferSource()
    source.buffer = buffer
    const filter = audio.createBiquadFilter()
    filter.type = 'bandpass'
    filter.Q.value = 1.1
    filter.frequency.setValueAtTime(350, start)
    filter.frequency.exponentialRampToValueAtTime(2400, start + length * 0.55)
    filter.frequency.exponentialRampToValueAtTime(900, start + length)
    const gain = audio.createGain()
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(VOLUME * 0.5, start + length * 0.5)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length)
    source.connect(filter).connect(gain).connect(audio.destination)
    source.start(start)
    source.stop(start + length)
  } catch {
    // A page that may not make sound stays quiet.
  }
}

/** The note of a task landing where its agent is listed. */
export function landed() {
  if (enabled) press('tonal-on', { volume: VOLUME, playbackRate: 1.26, sampleIndex: 0 })
}
