/**
 * The Christmas scene at the foot of the desktop sidebar: a fireplace, a tree, or both, dressed as chosen in
 * Settings. It is drawn here as SVG markup so the desktop sidebar and the preview in Settings draw the same thing.
 *
 * The markup carries no inline styles, which the sidebar's content security policy refuses: what moves is named by
 * class, and src/web/scene.css moves it.
 */

export const SCENE_SHOWS = ['off', 'fireplace', 'tree', 'both'] as const
export type SceneShow = (typeof SCENE_SHOWS)[number]
export const SURROUNDS = ['brick', 'stone', 'victorian', 'delft', 'marble'] as const
export const MANTELS = ['oak', 'white', 'black'] as const
export const ABOVE = ['none', 'wreath', 'painting', 'clock'] as const
export const MANTELPIECE = ['candles', 'cards', 'nutcracker', 'globe', 'poinsettia', 'gingerbread', 'clock'] as const
export const GARLANDS = ['none', 'fir', 'lit'] as const
export const STOCKING_STYLES = ['classic', 'mixed', 'nordic'] as const
export const FIRES = ['roaring', 'cosy', 'embers'] as const
export const HEARTH = ['pie', 'cat', 'dog', 'guard'] as const
export const TREES = ['fir', 'snowy'] as const
export const TOPPERS = ['star', 'angel', 'bow', 'snowflake', 'none'] as const
export const BEADS = ['none', 'gold', 'silver', 'red', 'blue', 'pearl'] as const
export const STANDS = ['basket', 'tub', 'pot'] as const
export const SCENE_LIGHTS = ['off', 'steady', 'twinkle'] as const
export const LIGHT_COLOURS = ['warm', 'multi'] as const
export const BAUBLE_COLOURS = ['red', 'gold', 'silver', 'blue', 'green', 'purple', 'pink', 'white'] as const

export type BaubleColour = (typeof BAUBLE_COLOURS)[number]
export type Bauble = { x: number; y: number; c: BaubleColour }

/** The most things that stand on the mantel. */
export const MANTELPIECE_MOST = 4
/** The most baubles kept on the tree. */
export const BAUBLES_MOST = 60

export type Scene = {
  show: SceneShow
  surround: (typeof SURROUNDS)[number]
  mantel: (typeof MANTELS)[number]
  above: (typeof ABOVE)[number]
  mantelpiece: (typeof MANTELPIECE)[number][]
  garland: (typeof GARLANDS)[number]
  stockings: number
  stockingStyle: (typeof STOCKING_STYLES)[number]
  fire: (typeof FIRES)[number]
  hearth: (typeof HEARTH)[number][]
  tree: (typeof TREES)[number]
  topper: (typeof TOPPERS)[number]
  beads: (typeof BEADS)[number]
  stand: (typeof STANDS)[number]
  presents: boolean
  lights: (typeof SCENE_LIGHTS)[number]
  /** The colours of the lights on the tree and in the garland. */
  lightColours: (typeof LIGHT_COLOURS)[number]
  baubles: Bauble[]
}

// ---------------------------------------------------------------- The tree's shape, which baubles must sit inside.

const TIERS = [
  { t: 36, b: 76, w: 20 },
  { t: 56, b: 102, w: 29 },
  { t: 80, b: 130, w: 37 },
  { t: 104, b: 160, w: 44 },
]

/** Whether a point, in the tree's own drawing, is on its branches with room for a bauble. */
export function onTheTree(x: number, y: number): boolean {
  return TIERS.some(({ t, b, w }) => y >= t + 5 && y <= b + 1 && Math.abs(x - 45) <= (w * (y - t)) / (b - t) - 2.5)
}

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** A tree's worth of baubles spread over the branches, the same for the same seed. */
export function decorate(count: number, colours: readonly BaubleColour[], seed: number): Bauble[] {
  const random = rng(seed)
  const out: Bauble[] = []
  for (let tries = 0; out.length < count && tries < 4000; tries++) {
    const x = 45 + (random() * 2 - 1) * 44
    const y = 40 + random() * 120
    if (!onTheTree(x, y) || out.some((p) => Math.hypot(p.x - x, p.y - y) < 9)) continue
    out.push({ x: round(x), y: round(y), c: colours[out.length % colours.length] ?? 'red' })
  }
  return out
}

export const SCENE_DEFAULTS: Scene = {
  show: 'both',
  surround: 'brick',
  mantel: 'oak',
  above: 'wreath',
  mantelpiece: ['candles', 'cards', 'globe', 'poinsettia'],
  garland: 'lit',
  stockings: 3,
  stockingStyle: 'classic',
  fire: 'cosy',
  hearth: ['pie', 'cat'],
  tree: 'fir',
  topper: 'star',
  beads: 'gold',
  stand: 'basket',
  presents: true,
  lights: 'twinkle',
  lightColours: 'warm',
  baubles: decorate(16, ['red', 'gold', 'red', 'silver'], 7),
}

function pick<T extends string>(choices: readonly T[], value: unknown, fallback: T): T {
  return choices.includes(value as T) ? (value as T) : fallback
}

function picks<T extends string>(choices: readonly T[], value: unknown, fallback: T[], most: number): T[] {
  if (!Array.isArray(value)) return fallback
  return [...new Set(value.filter((item): item is T => choices.includes(item as T)))].slice(0, most)
}

/**
 * Saved choices read back. Anything missing or not understood takes its default. `fireplace` is the switch the
 * sidebar had before it could show a tree: off there keeps the scene off.
 */
export function sceneOf(raw: unknown, fireplace?: unknown): Scene {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Scene, unknown>>
  const d = SCENE_DEFAULTS
  const baubles = Array.isArray(value.baubles)
    ? value.baubles
        .filter(
          (b): b is Bauble =>
            Boolean(b) &&
            typeof b.x === 'number' &&
            typeof b.y === 'number' &&
            BAUBLE_COLOURS.includes(b.c) &&
            Number.isFinite(b.x) &&
            Number.isFinite(b.y) &&
            onTheTree(b.x, b.y),
        )
        .slice(0, BAUBLES_MOST)
        .map((b) => ({ x: round(b.x), y: round(b.y), c: b.c }))
    : d.baubles
  return {
    show: pick(SCENE_SHOWS, value.show, fireplace === false ? 'off' : d.show),
    surround: pick(SURROUNDS, value.surround, d.surround),
    mantel: pick(MANTELS, value.mantel, d.mantel),
    above: pick(ABOVE, value.above, d.above),
    mantelpiece: picks(MANTELPIECE, value.mantelpiece, d.mantelpiece, MANTELPIECE_MOST),
    garland: pick(GARLANDS, value.garland, d.garland),
    stockings: typeof value.stockings === 'number' && Number.isInteger(value.stockings) ? Math.min(5, Math.max(0, value.stockings)) : d.stockings,
    stockingStyle: pick(STOCKING_STYLES, value.stockingStyle, d.stockingStyle),
    fire: pick(FIRES, value.fire, d.fire),
    hearth: picks(HEARTH, value.hearth, d.hearth, HEARTH.length),
    tree: pick(TREES, value.tree, d.tree),
    topper: pick(TOPPERS, value.topper, d.topper),
    beads: pick(BEADS, value.beads, d.beads),
    stand: pick(STANDS, value.stand, d.stand),
    presents: typeof value.presents === 'boolean' ? value.presents : d.presents,
    lights: pick(SCENE_LIGHTS, value.lights, d.lights),
    lightColours: pick(LIGHT_COLOURS, value.lightColours, d.lightColours),
    baubles,
  }
}

/** Where the tree is drawn in the scene, so a click on the scene can be turned into a place on the tree. */
export function treePlacement(show: SceneShow): { x: number; y: number; scale: number } | null {
  if (show === 'tree') return { x: 69, y: round(186 - 178 * 1.14), scale: 1.14 }
  if (show === 'both') return { x: 146, y: round(186 - 178 * 1.02), scale: 1.02 }
  return null
}

/** The scene's drawing area: what a click on the drawn scene is measured against. */
export const SCENE_VIEW = { x: 0, y: -4, width: 240, height: 200 }

// ---------------------------------------------------------------- Drawing

const PALETTE: Record<BaubleColour, string> = {
  red: '#d8342c',
  gold: '#f2c14e',
  silver: '#cfd6df',
  blue: '#3f7fe0',
  green: '#3fae63',
  purple: '#a65fd0',
  pink: '#f07aa8',
  white: '#f4f1ea',
}
const MULTI = ['#ff5a4f', '#ffd34f', '#4fc3ff', '#6fe07a', '#d77dff']
const WARM = '#ffd98a'
const BEAD_COLOURS: Record<Exclude<Scene['beads'], 'none'>, string> = { gold: '#f2c14e', silver: '#dfe5ec', red: '#e0453b', blue: '#5b9bf0', pearl: '#f6efe0' }
const WOOD: Record<Scene['mantel'], string> = { oak: 'url(#hs-oak)', white: 'url(#hs-white)', black: 'url(#hs-black)' }
const WOOD_FLAT: Record<Scene['mantel'], string> = { oak: '#6b4a2b', white: '#e6e0d1', black: '#33363a' }
const OPENING = 'M46,178 V132 A34,34 0 0 1 114,132 V178 Z'

function round(n: number) {
  return Math.round(n * 10) / 10
}
const f = (n: number) => round(n).toString()

function shade(hex: string, by: number) {
  const n = Number.parseInt(hex.slice(1), 16)
  const parts = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(by < 0 ? v * (1 + by) : v + (255 - v) * by))
  return `rgb(${parts.join(',')})`
}

const DEFS = `<defs>
<pattern id="hs-brick" width="26" height="14" patternUnits="userSpaceOnUse"><rect width="26" height="14" fill="#6e3326"/><rect x="14" y="8" width="12" height="6" fill="#5c2a20"/><rect x="1" y="1" width="11" height="5" fill="#7a3a2b"/><rect width="26" height="1.6" fill="#2c1c16"/><rect y="7" width="26" height="1.6" fill="#2c1c16"/><rect width="1.6" height="7" fill="#2c1c16"/><rect x="13" y="7" width="1.6" height="7" fill="#2c1c16"/></pattern>
<pattern id="hs-stone" width="34" height="26" patternUnits="userSpaceOnUse"><rect width="34" height="26" fill="#2a2724"/><rect x="1" y="1" width="15" height="11" rx="4" fill="#6b655c"/><rect x="17" y="1" width="16" height="9" rx="4" fill="#5b564f"/><rect x="1" y="13" width="10" height="12" rx="4" fill="#57524b"/><rect x="12" y="13" width="21" height="12" rx="5" fill="#716a60"/></pattern>
<pattern id="hs-victorian" width="10" height="10" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="#14251d"/><rect x=".6" y=".6" width="8.8" height="8.8" fill="#2f6650"/><rect x="1.6" y="1.6" width="6.8" height="6.8" fill="#357a5e"/><path d="M5 2.4 7.6 5 5 7.6 2.4 5Z" fill="#e9dcb8"/><circle cx="5" cy="5" r=".9" fill="#a5342b"/></pattern>
<pattern id="hs-delft" width="12" height="12" patternUnits="userSpaceOnUse"><rect width="12" height="12" fill="#9aa6b8"/><rect x=".5" y=".5" width="11" height="11" fill="#eef1f6"/><path d="M.5 3A2.5 2.5 0 0 0 3 .5H.5ZM11.5 3A2.5 2.5 0 0 1 9 .5h2.5ZM.5 9A2.5 2.5 0 0 1 3 11.5H.5ZM11.5 9A2.5 2.5 0 0 0 9 11.5h2.5Z" fill="#2f5aa8"/><circle cx="6" cy="6" r="1.1" fill="#2f5aa8"/><circle cx="6" cy="3.6" r=".8" fill="#2f5aa8"/><circle cx="6" cy="8.4" r=".8" fill="#2f5aa8"/><circle cx="3.6" cy="6" r=".8" fill="#2f5aa8"/><circle cx="8.4" cy="6" r=".8" fill="#2f5aa8"/></pattern>
<linearGradient id="hs-marble" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ece7dc"/><stop offset="1" stop-color="#c9c1b1"/></linearGradient>
<pattern id="hs-nordic" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#a8261f"/><path d="M4 1.5v5M1.5 4h5" stroke="#f3ecdc" stroke-width="1"/><circle r=".8" fill="#f3ecdc"/><circle cx="8" cy="8" r=".8" fill="#f3ecdc"/><circle cx="8" r=".8" fill="#f3ecdc"/><circle cy="8" r=".8" fill="#f3ecdc"/></pattern>
<pattern id="hs-mesh" width="2.4" height="2.4" patternUnits="userSpaceOnUse"><path d="M0 0L2.4 2.4M2.4 0L0 2.4" stroke="#8a7a48" stroke-width=".35"/></pattern>
<pattern id="hs-weave" width="5" height="4" patternUnits="userSpaceOnUse"><rect width="5" height="4" fill="#8c6238"/><path d="M0 2h5M2.5 0v2M0 2v2M5 2v2" stroke="#5e3f22" stroke-width=".6"/></pattern>
<radialGradient id="hs-glow"><stop offset="0" stop-color="rgb(255,160,70)" stop-opacity=".3"/><stop offset="1" stop-color="rgb(255,160,70)" stop-opacity="0"/></radialGradient>
<radialGradient id="hs-shine"><stop offset="0" stop-color="#ffd98a" stop-opacity=".7"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient>
<radialGradient id="hs-firebox" cx=".5" cy="1" r="1"><stop offset="0" stop-color="#7a3d17"/><stop offset=".55" stop-color="#2a150c"/><stop offset="1" stop-color="#140b07"/></radialGradient>
<radialGradient id="hs-flame" cx=".5" cy=".85" r=".75"><stop offset="0" stop-color="#fff6dc"/><stop offset=".3" stop-color="#ffd76a"/><stop offset=".6" stop-color="#ff9a3c"/><stop offset=".85" stop-color="#e2552b" stop-opacity=".7"/><stop offset="1" stop-color="#e2552b" stop-opacity="0"/></radialGradient>
<radialGradient id="hs-ember" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="#ffb347"/><stop offset=".6" stop-color="#c2431d"/><stop offset="1" stop-color="#4a1b0c"/></radialGradient>
<linearGradient id="hs-card" x1="0" x2="1"><stop offset="0" stop-color="#6f695f"/><stop offset=".7" stop-color="#c9c2b3"/><stop offset="1" stop-color="#e4ddcf"/></linearGradient>
<linearGradient id="hs-oak" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8a5f3a"/><stop offset="1" stop-color="#4f3320"/></linearGradient>
<linearGradient id="hs-white" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f1ece0"/><stop offset="1" stop-color="#b9b19d"/></linearGradient>
<linearGradient id="hs-black" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a4d52"/><stop offset="1" stop-color="#1d1f22"/></linearGradient>
<linearGradient id="hs-pine" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3f8a55"/><stop offset="1" stop-color="#1f5232"/></linearGradient>
<linearGradient id="hs-snowy" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b8f78"/><stop offset="1" stop-color="#2f5e4a"/></linearGradient>
<linearGradient id="hs-brass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0d27a"/><stop offset="1" stop-color="#9c7a2e"/></linearGradient>
<radialGradient id="hs-globe" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".4" stop-color="#bcdcff" stop-opacity=".25"/><stop offset="1" stop-color="#6e9cd0" stop-opacity=".35"/></radialGradient>
<linearGradient id="hs-night" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16244a"/><stop offset="1" stop-color="#34508a"/></linearGradient>
<clipPath id="hs-box" clipPathUnits="userSpaceOnUse"><path d="${OPENING}"/></clipPath>
${BAUBLE_COLOURS.map((c) => `<radialGradient id="hs-b-${c}" cx=".35" cy=".3" r=".75"><stop offset="0" stop-color="${shade(PALETTE[c], 0.7)}"/><stop offset=".35" stop-color="${PALETTE[c]}"/><stop offset="1" stop-color="${shade(PALETTE[c], -0.5)}"/></radialGradient>`).join('')}
</defs>`

/** A class that sets a moving thing's start a little apart from its neighbours, so they do not move as one. */
const delay = (i: number) => `hs-d${i % 9}`

function bulbs(points: { x: number; y: number }[], lights: Scene['lights'], colours: Scene['lightColours'], size: number) {
  if (lights === 'off') return ''
  return points
    .map((p, i) => {
      const fill = ` fill="${colours === 'multi' ? MULTI[i % MULTI.length] : WARM}"`
      const group = lights === 'twinkle' ? `<g class="hs-twinkle ${delay(i * 4)}">` : '<g>'
      return `${group}<circle cx="${f(p.x)}" cy="${f(p.y)}" r="${f(size * 2.6)}"${fill} opacity=".28"/><circle cx="${f(p.x)}" cy="${f(p.y)}" r="${size}"${fill}/></g>`
    })
    .join('')
}

function present(x: number, y: number, w: number, h: number, body: string, ribbon: string) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx=".8" fill="${body}"/><rect x="${x + w / 2}" y="${y}" width="${w / 2}" height="${h}" fill="#000" opacity=".12"/><rect x="${x + w / 2 - 1}" y="${y}" width="2" height="${h}" fill="${ribbon}"/><rect x="${x}" y="${f(y + h * 0.4)}" width="${w}" height="1.8" fill="${ribbon}"/><path d="M${x + w / 2},${y} c-4,-4 -6,0 0,0 c4,-4 6,0 0,0" fill="none" stroke="${ribbon}" stroke-width="1.4"/>`
}

// ---------------------------------------------------------------- The tree

function tierPath({ t, b, w }: (typeof TIERS)[number]) {
  const n = w > 30 ? 5 : 4
  const s = (2 * w) / n
  let d = `M45,${t} L${45 + w},${b}`
  for (let i = 0; i < n; i++) {
    const x = 45 + w - i * s
    d += ` Q${f(x - s / 2)},${b + 5} ${f(x - s)},${b}`
  }
  return `${d} Z`
}

const TREE_LIGHTS = TIERS.flatMap(({ t, b, w }, ti) =>
  [0.55, 0.92].flatMap((share) => {
    const y0 = t + share * (b - t)
    const hw = w * share - 3
    const n = Math.max(2, Math.round(hw / 5.5))
    return Array.from({ length: n + 1 }, (_, i) => {
      const x = 45 - hw + (2 * hw * i) / n
      return { x, y: y0 + Math.sin(i * 1.3 + ti) * 1.6 + (x - 45) * 0.1 }
    })
  }),
)

function topper(kind: Scene['topper']) {
  const cx = 45
  const cy = 32
  if (kind === 'star') {
    const points = Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5
      const r = i % 2 ? 3.6 : 8.5
      return `${f(cx + r * Math.cos(a))},${f(cy + r * Math.sin(a))}`
    }).join(' ')
    return `<circle class="hs-glow" cx="${cx}" cy="${cy}" r="16" fill="url(#hs-shine)"/><polygon points="${points}" fill="url(#hs-brass)" stroke="#fff1b8" stroke-width=".5"/>`
  }
  if (kind === 'angel')
    return `<circle class="hs-glow" cx="${cx}" cy="${cy - 2}" r="13" fill="url(#hs-shine)" opacity=".6"/><ellipse cx="${cx - 6}" cy="${cy}" rx="6" ry="3.2" transform="rotate(-25 ${cx - 6} ${cy})" fill="#f6f1e4" opacity=".9"/><ellipse cx="${cx + 6}" cy="${cy}" rx="6" ry="3.2" transform="rotate(25 ${cx + 6} ${cy})" fill="#f6f1e4" opacity=".9"/><path d="M${cx},${cy - 3} L${cx + 6},${cy + 9} H${cx - 6}Z" fill="#fffaf0"/><path d="M${cx - 2},${cy + 1} L${cx + 2},${cy + 1} L${cx},${cy + 9}Z" fill="#e8d9b0" opacity=".6"/><circle cx="${cx}" cy="${cy - 5}" r="2.6" fill="#f2d2b0"/><ellipse cx="${cx}" cy="${cy - 8.6}" rx="3.4" ry="1" fill="none" stroke="#f2c14e" stroke-width=".9"/>`
  if (kind === 'bow') {
    const c = cx
    const y = cy + 2
    const half = `<path d="M${c - 1},${y + 1} C${c - 5},${y + 9} ${c - 10},${y + 16} ${c - 12},${y + 22} L${c - 8.5},${y + 20.5} L${c - 8},${y + 25} C${c - 5},${y + 16} ${c - 2},${y + 9} ${c + 1},${y + 2}Z" fill="#a8261f"/><path d="M${c},${y} C${c - 3},${y - 13} ${c - 12},${y - 16} ${c - 12},${y - 8} C${c - 12},${y - 4} ${c - 6},${y - 1} ${c},${y}Z" fill="#b5281f"/><path d="M${c},${y} C${c - 3},${y - 9} ${c - 8},${y - 11} ${c - 9},${y - 7} C${c - 8},${y - 4} ${c - 4},${y - 2} ${c},${y}Z" fill="#7a1813"/><path d="M${c},${y} C${c - 7},${y - 11} ${c - 19},${y - 10} ${c - 18},${y - 1} C${c - 17},${y + 5} ${c - 7},${y + 4} ${c},${y}Z" fill="#d8342c"/><path d="M${c},${y} C${c - 6},${y - 6} ${c - 13},${y - 6} ${c - 14},${y - 1} C${c - 11},${y + 1} ${c - 5},${y + 1} ${c},${y}Z" fill="#8f1f1a"/><path d="M${c - 3},${y - 5} C${c - 8},${y - 9} ${c - 15},${y - 8} ${c - 17},${y - 3}" fill="none" stroke="#f07066" stroke-width=".8" stroke-linecap="round"/>`
    return `<g transform="translate(${c} ${y}) scale(.74) translate(${-c} ${-y})"><circle class="hs-glow" cx="${c}" cy="${y}" r="16" fill="url(#hs-shine)" opacity=".35"/>${half}<g transform="translate(${2 * c},0) scale(-1,1)">${half}</g><ellipse cx="${c}" cy="${y}" rx="3.6" ry="4.2" fill="#c8312b"/><ellipse cx="${c - 0.8}" cy="${y - 1.2}" rx="1.3" ry="1.8" fill="#f07066" opacity=".7"/></g>`
  }
  if (kind === 'snowflake') {
    let d = ''
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3
      const mx = cx + 5 * Math.cos(a)
      const my = cy + 5 * Math.sin(a)
      d += `M${cx},${cy}L${f(cx + 8 * Math.cos(a))},${f(cy + 8 * Math.sin(a))}M${f(mx)},${f(my)}L${f(mx + 2.4 * Math.cos(a + 0.8))},${f(my + 2.4 * Math.sin(a + 0.8))}M${f(mx)},${f(my)}L${f(mx + 2.4 * Math.cos(a - 0.8))},${f(my + 2.4 * Math.sin(a - 0.8))}`
    }
    return `<circle class="hs-glow" cx="${cx}" cy="${cy}" r="14" fill="url(#hs-shine)" opacity=".5"/><path d="${d}" stroke="#eef6ff" stroke-width="1.3" stroke-linecap="round" fill="none"/>`
  }
  return ''
}

function drawTree(scene: Scene, fresh: number) {
  let g = '<rect x="41.5" y="156" width="7" height="10" fill="#5a3d24"/>'
  if (scene.stand === 'basket')
    g += '<path d="M31,164 H59 L56,178 H34Z" fill="url(#hs-weave)"/><rect x="30" y="163" width="30" height="2.6" rx="1.3" fill="#a77a48"/>'
  else if (scene.stand === 'tub')
    g +=
      '<path d="M32,164 H58 L56,178 H34Z" fill="#b5281f"/><rect x="31" y="163" width="28" height="2.6" rx="1" fill="#f2c14e"/><rect x="33" y="170" width="24" height="1.4" fill="#f2c14e" opacity=".8"/>'
  else g += '<path d="M33,165 H57 L55,178 H35Z" fill="#b5653c"/><rect x="31.5" y="163" width="27" height="4" rx="1" fill="#c87446"/>'
  const fill = scene.tree === 'snowy' ? 'url(#hs-snowy)' : 'url(#hs-pine)'
  for (const tier of [...TIERS].reverse()) {
    g += `<path d="${tierPath(tier)}" fill="${fill}"/><path d="M45,${tier.t} L${45 + tier.w},${tier.b} L${f(45 + tier.w * 0.15)},${tier.b + 2}Z" fill="#000" opacity=".18"/>`
    if (scene.tree === 'snowy') {
      const n = tier.w > 30 ? 5 : 4
      const s = (2 * tier.w) / n
      for (let i = 0; i < n; i++) g += `<ellipse cx="${f(45 + tier.w - i * s - s / 2)}" cy="${tier.b + 1.5}" rx="${f(s / 2.2)}" ry="2" fill="#f4f7fb"/>`
      g += `<path d="M45,${tier.t + 1} L${f(45 - tier.w * 0.5)},${f(tier.t + (tier.b - tier.t) * 0.5)}" stroke="#f4f7fb" stroke-width="1.6" stroke-linecap="round" opacity=".85"/>`
    }
  }
  if (scene.beads !== 'none') {
    // One swag across each layer, edge to edge and dipping between, kept clear of the layer's lower edge.
    const pearl = scene.beads === 'pearl'
    TIERS.forEach(({ t, b, w }, i) => {
      const h = b - t
      const edge = (y: number) => (w * (y - t)) / h - 1.5
      const y1 = t + h * 0.42
      const y2 = t + h * 0.7
      const [from, to] = i % 2 ? [45 + edge(y1), 45 - edge(y2)] : [45 - edge(y1), 45 + edge(y2)]
      const d = `M${f(from)},${f(y1)} Q45,${f(Math.min(b - 4, y2 + h * 0.14))} ${f(to)},${f(y2)}`
      g += `<path d="${d}" fill="none" stroke="${BEAD_COLOURS[scene.beads as Exclude<Scene['beads'], 'none'>]}" stroke-width="${pearl ? 1.9 : 1.5}" stroke-linecap="round" stroke-dasharray="${pearl ? '.1 2' : '.1 2.3'}"/>`
    })
  }
  g += bulbs(TREE_LIGHTS, scene.lights, scene.lightColours, 1.15)
  g += scene.baubles
    .map(
      (b, i) =>
        `<g class="hs-bauble${i === fresh ? ' hs-pop' : ''}" data-bauble="${i}"><rect x="${f(b.x - 1)}" y="${f(b.y - 4.6)}" width="2" height="1.6" rx=".4" fill="#c9a94f"/><circle cx="${b.x}" cy="${b.y}" r="3.3" fill="url(#hs-b-${b.c})"/><circle cx="${f(b.x - 1.1)}" cy="${f(b.y - 1.2)}" r=".8" fill="#fff" opacity=".75"/></g>`,
    )
    .join('')
  g += topper(scene.topper)
  if (scene.presents)
    g +=
      present(4, 166, 16, 12, '#c8312b', '#f2c14e') +
      present(18, 170, 12, 8, '#2f6fb0', '#f4f1ea') +
      present(62, 168, 13, 10, '#3fae63', '#c8312b') +
      present(73, 164, 14, 14, '#f2c14e', '#8f1f1a')
  return g
}

// ---------------------------------------------------------------- The fireplace

function surround(scene: Scene) {
  const box = 'x="8" y="86" width="144" height="92"'
  switch (scene.surround) {
    case 'brick':
      return `<rect ${box} fill="url(#hs-brick)"/>`
    case 'stone':
      return `<rect ${box} fill="url(#hs-stone)"/><rect ${box} fill="#000" opacity=".12"/>`
    case 'marble':
      return `<rect ${box} fill="url(#hs-marble)"/><path d="M14,96 C30,110 22,130 40,150 M120,92 C110,120 140,140 132,172 M60,88 C70,96 66,104 74,110" stroke="#a89f90" stroke-width=".6" fill="none" opacity=".8"/><rect x="12" y="90" width="26" height="88" fill="none" stroke="#b4ab9a" stroke-width=".8"/><rect x="122" y="90" width="26" height="88" fill="none" stroke="#b4ab9a" stroke-width=".8"/>`
    default:
      return `<rect ${box} fill="${WOOD_FLAT[scene.mantel]}"/><rect ${box} fill="#000" opacity=".1"/><rect x="12" y="90" width="18" height="88" fill="#000" opacity=".08"/><rect x="130" y="90" width="18" height="88" fill="#000" opacity=".08"/><rect x="32" y="94" width="96" height="84" fill="url(#hs-${scene.surround})"/>`
  }
}

const FLAMES: Record<Scene['fire'], [number, number, number][]> = {
  roaring: [
    [80, 46, 13],
    [67, 34, 10],
    [93, 37, 10],
    [74, 25, 8],
    [87, 27, 8],
  ],
  cosy: [
    [80, 30, 11],
    [70, 21, 8],
    [90, 23, 8],
  ],
  embers: [
    [80, 10, 6],
    [71, 7, 4],
    [89, 8, 4],
  ],
}

function fire(scene: Scene) {
  const embers = scene.fire === 'embers'
  let g = `<path d="${OPENING}" fill="url(#hs-firebox)"/>`
  if (scene.surround === 'victorian' || scene.surround === 'delft') g += `<path d="${OPENING}" fill="none" stroke="#151515" stroke-width="4"/>`
  g += '<g clip-path="url(#hs-box)">'
  g += `<ellipse class="hs-pulse" cx="80" cy="176" rx="${embers ? 22 : 30}" ry="9" fill="#ff8a3a" opacity="${embers ? 0.45 : 0.35}"/>`
  g +=
    '<rect x="58" y="173" width="44" height="2.4" fill="#1b1b1b"/><rect x="60" y="175" width="2" height="3" fill="#1b1b1b"/><rect x="98" y="175" width="2" height="3" fill="#1b1b1b"/>'
  const log = embers ? 'url(#hs-ember)' : '#6b4a2b'
  g += `<rect x="58" y="166" width="46" height="7" rx="3.5" fill="${log}" transform="rotate(7 80 170)"/><rect x="57" y="165" width="46" height="7" rx="3.5" fill="${log}" transform="rotate(-8 80 170)"/>`
  if (!embers)
    g +=
      '<ellipse cx="103" cy="164" rx="2.2" ry="3.2" fill="#c49a6c" transform="rotate(-8 80 170)"/><ellipse cx="57.5" cy="168" rx="2.2" ry="3.2" fill="#c49a6c" transform="rotate(7 80 170)"/>'
  FLAMES[scene.fire].forEach(([x, h, w], i) => {
    g += `<path class="hs-flame hs-u${i % 5} ${delay(i * 2)}" d="M${x},170 C${x - w},164 ${f(x - w * 0.6)},${f(170 - h * 0.55)} ${x},${170 - h} C${f(x + w * 0.6)},${f(170 - h * 0.55)} ${x + w},164 ${x},170Z" fill="url(#hs-flame)"/>`
  })
  const sparks = scene.fire === 'roaring' ? 4 : scene.fire === 'cosy' ? 2 : 1
  for (let i = 0; i < sparks; i++) g += `<circle class="hs-spark ${delay(i * 3)}" cx="${72 + i * 6}" cy="${embers ? 162 : 150}" r=".9" fill="#ffd76a"/>`
  return `${g}</g>`
}

function garland(scene: Scene) {
  if (scene.garland === 'none') return ''
  const d = 'M0,84 Q20,98 40,86 Q60,98 80,86 Q100,98 120,86 Q140,98 160,84'
  let g = `<path d="${d}" fill="none" stroke="#1d4a2c" stroke-width="7" stroke-linecap="round"/><path d="${d}" fill="none" stroke="#3f8a55" stroke-width="6" stroke-dasharray="1 1.4"/><path d="${d}" fill="none" stroke="#5aa86e" stroke-width="3" stroke-dasharray=".8 2.2" transform="translate(0,-1)"/>`
  for (const x of [20, 60, 100, 140])
    g += `<circle cx="${x - 3}" cy="93" r="1.4" fill="#d8342c"/><circle cx="${x - 1}" cy="94.5" r="1.4" fill="#d8342c"/><ellipse cx="${x + 2}" cy="93" rx="1.8" ry="2.6" fill="#7a4e2a"/>`
  if (scene.garland === 'lit') {
    const swags = [
      [0, 84, 20, 98, 40, 86],
      [40, 86, 60, 98, 80, 86],
      [80, 86, 100, 98, 120, 86],
      [120, 86, 140, 98, 160, 84],
    ] as const
    const points = swags.flatMap(([x0, y0, cx, cy, x1, y1]) =>
      [1, 2, 3, 4].map((k) => {
        const t = k / 5
        return { x: (1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * x1, y: (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * y1 }
      }),
    )
    // The garland's lights stay on when the tree's are off: they are what makes it a lit garland.
    g += bulbs(points, scene.lights === 'off' ? 'steady' : scene.lights, scene.lightColours, 1.2)
  }
  for (const x of [3, 157])
    g += `<path d="M${x},84 c-5,-5 -7,2 0,0 c5,-5 7,2 0,0" fill="#c8312b" stroke="#8f1f1a" stroke-width=".4"/><path d="M${x},84 l-2,8 M${x},84 l2,8" stroke="#c8312b" stroke-width="1.6"/>`
  return g
}

function stocking(x: number, i: number, scene: Scene) {
  const fills = { classic: ['#c8312b'], mixed: ['#c8312b', '#2f8a4e', '#2f5aa8', '#b8862b'], nordic: ['url(#hs-nordic)'] }[scene.stockingStyle]
  const fill = fills[i % fills.length]
  const cuff = scene.stockingStyle === 'nordic' ? '#f3ecdc' : '#f4f7fb'
  return `<g transform="translate(${f(x)},86)"><g class="hs-sway ${delay(i * 5)}"><path d="M0,-2 V2" stroke="#c9a94f" stroke-width="1.2"/><rect x="-2" y="-3" width="4" height="2" rx=".6" fill="#c9a94f"/><path d="M-6,4 H6 V18 Q6,21 10,21 H12 Q16,21 16,25 Q16,29 12,29 H0 Q-6,29 -6,23 Z" fill="${fill}"/><path d="M-6,4 H0 V29 Q-6,29 -6,23Z" fill="#000" opacity=".08"/><path d="M11,21 Q16,21 16,25 Q16,29 12,29 H9 Q11,25 11,21Z" fill="${cuff}" opacity=".9"/><rect x="-7.5" y="1" width="15" height="6" rx="2.4" fill="${cuff}"/></g></g>`
}

function above(kind: Scene['above']) {
  if (kind === 'wreath') {
    let g =
      '<circle cx="80" cy="46" r="14" fill="none" stroke="#1d4a2c" stroke-width="8"/><circle cx="80" cy="46" r="14" fill="none" stroke="#3f8a55" stroke-width="7" stroke-dasharray="1.2 1.3"/><circle cx="80" cy="46" r="15.5" fill="none" stroke="#5aa86e" stroke-width="2" stroke-dasharray=".8 2.4"/>'
    for (let i = 0; i < 9; i++) {
      const a = i * 0.7 + 0.3
      g += `<circle cx="${f(80 + 14 * Math.cos(a))}" cy="${f(46 + 14 * Math.sin(a))}" r="1.3" fill="#d8342c"/>`
    }
    return `${g}<path d="M80,60 c-6,-6 -9,2 0,0 c6,-6 9,2 0,0" fill="#c8312b"/><path d="M80,60 l-3,9 M80,60 l3,9" stroke="#c8312b" stroke-width="1.8"/><path d="M80,26 V32" stroke="#c8312b" stroke-width="1.4"/>`
  }
  if (kind === 'painting')
    return '<rect x="54" y="30" width="52" height="38" fill="url(#hs-oak)"/><rect x="57" y="33" width="46" height="32" fill="url(#hs-night)"/><path d="M57,58 Q70,50 82,56 T103,54 V65 H57Z" fill="#e8eef6"/><path d="M88,57 l4,-9 l4,9Z" fill="#2f6b40"/><rect x="91.3" y="57" width="1.4" height="2" fill="#5a3d24"/><rect x="66" y="52" width="9" height="6" fill="#6b3b2a"/><path d="M65,52 l5.5,-4 5.5,4Z" fill="#e8eef6"/><rect x="69" y="54" width="2.2" height="2.2" fill="#ffd98a"/><circle cx="62" cy="38" r=".5" fill="#fff"/><circle cx="78" cy="36" r=".5" fill="#fff"/><circle cx="96" cy="40" r=".6" fill="#fff"/><circle cx="88" cy="35" r=".4" fill="#fff"/><circle cx="98" cy="37" r="2.6" fill="#f4efd8"/>'
  if (kind === 'clock') {
    let g =
      '<circle cx="80" cy="47" r="17" fill="#000" opacity=".25"/><circle cx="80" cy="46" r="16.5" fill="url(#hs-oak)"/><circle cx="80" cy="46" r="14" fill="url(#hs-brass)"/><circle cx="80" cy="46" r="12.6" fill="#f6f1e2"/>'
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6
      const inner = i % 3 ? 10.8 : 9.6
      g += `<path d="M${f(80 + inner * Math.sin(a))},${f(46 - inner * Math.cos(a))} L${f(80 + 11.8 * Math.sin(a))},${f(46 - 11.8 * Math.cos(a))}" stroke="#2a2420" stroke-width="${i % 3 ? 0.6 : 1.1}"/>`
    }
    return `${g}${hands(80, 46, 6.5, 10, 1.4, 0.9)}<circle cx="80" cy="46" r="1" fill="#b5281f"/><path d="M80,30 c-3,-1 -7,-1 -10,-3 c1,2 -1,3 1,4 c-2,1 0,3 -1,4 c3,-2 7,-3 10,-5Z" fill="#2f6b40"/><path d="M80,30 c3,-1 7,-1 10,-3 c-1,2 1,3 -1,4 c2,1 0,3 1,4 c-3,-2 -7,-3 -10,-5Z" fill="#24543a"/><circle cx="78.6" cy="29.4" r="1.6" fill="#d8342c"/><circle cx="81.4" cy="29.4" r="1.6" fill="#d8342c"/><circle cx="80" cy="27.4" r="1.6" fill="#e0453b"/>`
  }
  return ''
}

/**
 * A clock's hands, pointing at twelve about (x, y). setClocks in clocks.ts turns them to the time where the scene is shown, so the
 * markup stays the same from minute to minute.
 */
function hands(x: number, y: number, hour: number, minute: number, hourWidth: number, minuteWidth: number) {
  const hand = (name: string, length: number, width: number) =>
    `<path data-hand="${name}" data-x="${f(x)}" data-y="${f(y)}" d="M${f(x)},${f(y)} V${f(y - length)}" stroke="#1b1a19" stroke-width="${width}" stroke-linecap="round"/>`
  return hand('hour', hour, hourWidth) + hand('minute', minute, minuteWidth)
}

/** A pointed leaf, from its stalk at (x, y), turned by `angle` degrees from pointing up. */
function leaf(x: number, y: number, length: number, width: number, angle: number, fill: string) {
  return `<path transform="translate(${f(x)} ${f(y)}) rotate(${angle})" d="M0,0 Q${f(width)},${f(-length * 0.45)} 0,${f(-length)} Q${f(-width)},${f(-length * 0.45)} 0,0Z" fill="${fill}"/>`
}

function ornament(kind: Scene['mantelpiece'][number], x: number) {
  const y = 78
  switch (kind) {
    case 'candles':
      return (
        [
          [-7, 12],
          [0, 19],
          [7, 9],
        ] as const
      )
        .map(([dx, h], i) => {
          const cx = x + dx
          const top = y - h
          return `<rect x="${cx - 2.5}" y="${top}" width="5" height="${h}" rx="1" fill="#f3e8cf"/><rect x="${cx + 0.5}" y="${top}" width="2" height="${h}" fill="#d6c6a2" opacity=".6"/><circle class="hs-pulse" cx="${cx}" cy="${top - 4}" r="7" fill="url(#hs-shine)" opacity=".6"/><path class="hs-candle ${delay(i * 3)}" d="M${cx},${top - 0.5} C${cx - 2},${top - 2} ${cx - 1},${top - 5} ${cx},${top - 7} C${cx + 1},${top - 5} ${cx + 2},${top - 2} ${cx},${top - 0.5}Z" fill="url(#hs-flame)"/>`
        })
        .join('')
    case 'nutcracker':
      return `<rect x="${x - 4}" y="${y - 3}" width="8" height="3" fill="#1b1b1b"/><rect x="${x - 3.5}" y="${y - 12}" width="3" height="9" fill="#1f3a7a"/><rect x="${x + 0.5}" y="${y - 12}" width="3" height="9" fill="#1f3a7a"/><rect x="${x - 5}" y="${y - 22}" width="10" height="10" rx="1.5" fill="#c8312b"/><rect x="${x - 5}" y="${y - 14}" width="10" height="1.6" fill="#f4f1ea"/><circle cx="${x}" cy="${y - 19}" r=".7" fill="#f2c14e"/><circle cx="${x}" cy="${y - 16.5}" r=".7" fill="#f2c14e"/><rect x="${x - 6.5}" y="${y - 22}" width="2" height="8" rx="1" fill="#c8312b"/><rect x="${x + 4.5}" y="${y - 22}" width="2" height="8" rx="1" fill="#c8312b"/><rect x="${x - 3.5}" y="${y - 28}" width="7" height="6" rx="1.5" fill="#f2d2b0"/><path d="M${x - 3.5},${y - 24} H${x + 3.5} L${x + 2},${y - 21} H${x - 2}Z" fill="#f4f1ea"/><circle cx="${x - 1.4}" cy="${y - 26}" r=".5" fill="#222"/><circle cx="${x + 1.4}" cy="${y - 26}" r=".5" fill="#222"/><rect x="${x - 4}" y="${y - 36}" width="8" height="8.5" rx="1" fill="#1b1b1b"/><rect x="${x - 4}" y="${y - 30}" width="8" height="1.2" fill="#f2c14e"/>`
    case 'cards': {
      // Cards stood just ajar: the front, its open edge swung a touch toward us, and a sliver of the inside of the back
      // leaf beyond it, darkest where it tucks behind the front.
      const card = (cx: number, w: number, h: number, face: string, art: string) => {
        const l = f(cx - w / 2)
        const r = f(cx + w / 2)
        return (
          `<ellipse cx="${f(cx + 0.6)}" cy="${f(y - 0.1)}" rx="${f(w / 2 + 1.2)}" ry=".55" fill="#000" opacity=".35"/>` +
          `<path d="M${r},${y} L${f(cx + w / 2 + 1.3)},${f(y - 0.2)} V${f(y - h + 0.6)} L${r},${f(y - h - 0.35)}Z" fill="url(#hs-card)"/>` +
          `<path d="M${l},${y} V${y - h} L${r},${f(y - h - 0.35)} V${y}Z" fill="${face}"/>${art}` +
          `<path d="M${r},${f(y - h - 0.35)} V${y}" stroke="#fff" stroke-opacity=".55" stroke-width=".3"/><path d="M${l},${y - h} V${y}" stroke="#000" stroke-opacity=".3" stroke-width=".35"/>`
        )
      }
      const a = x - 8
      const b = x + 8.5
      const c = x
      const star = `<path d="M${a},${y - 8.5} l.9,2.1 2.2,.2 -1.7,1.4 .5,2.2 -1.9,-1.2 -1.9,1.2 .5,-2.2 -1.7,-1.4 2.2,-.2Z" fill="#f2c14e"/><path d="M${a - 3},${y - 1.5} h6" stroke="#f2c14e" stroke-width=".5"/>`
      const holly = `<ellipse cx="${b - 1.4}" cy="${y - 6}" rx="2" ry="1" transform="rotate(-25 ${b - 1.4} ${y - 6})" fill="#3f8a55"/><ellipse cx="${b + 1.4}" cy="${y - 6}" rx="2" ry="1" transform="rotate(25 ${b + 1.4} ${y - 6})" fill="#3f8a55"/><circle cx="${b}" cy="${y - 7}" r=".9" fill="#d8342c"/><circle cx="${b + 0.9}" cy="${y - 6.2}" r=".9" fill="#d8342c"/>`
      const tree = `<path d="M${c},${y - 11.5} l3.4,7 h-6.8Z" fill="#2f8a4e"/><rect x="${c - 0.5}" y="${y - 4.5}" width="1" height="1.4" fill="#6b4a2b"/><circle cx="${c}" cy="${y - 11.8}" r=".7" fill="#f2c14e"/>`
      return card(a, 8, 11, '#c8312b', star) + card(b, 8.5, 12, '#2a3f6e', holly) + card(c, 9, 14, '#f6f1e4', tree)
    }
    case 'globe':
      return `<rect x="${x - 8}" y="${y - 5}" width="16" height="5" rx="1.2" fill="url(#hs-oak)"/><circle cx="${x}" cy="${y - 14}" r="10" fill="#1d2a40" opacity=".5"/><path d="M${x - 9.5},${y - 11} Q${x},${y - 8} ${x + 9.5},${y - 11} L${x + 8},${y - 6} H${x - 8}Z" fill="#f4f7fb"/><path d="M${x - 1},${y - 9} l3,-9 l3,9Z" fill="#2f6b40"/><g class="hs-flurry"><circle cx="${x - 5}" cy="${y - 16}" r=".6" fill="#fff"/><circle cx="${x + 4}" cy="${y - 19}" r=".6" fill="#fff"/></g><g class="hs-flurry hs-d6"><circle cx="${x - 2}" cy="${y - 20}" r=".6" fill="#fff"/><circle cx="${x + 6}" cy="${y - 14}" r=".6" fill="#fff"/></g><circle cx="${x}" cy="${y - 14}" r="10" fill="url(#hs-globe)"/>`
    case 'poinsettia': {
      // A leafy plant: a mound of green leaves with a few red heads sitting in it.
      let g = ''
      for (const [angle, length, fill] of [
        [-118, 9, '#24543a'],
        [-62, 9, '#24543a'],
        [-140, 7, '#2f6b40'],
        [-40, 7.5, '#2f6b40'],
        [-95, 10, '#2f6b40'],
        [-75, 9.5, '#3a7a4c'],
        [-108, 8, '#3a7a4c'],
        [-160, 6, '#24543a'],
        [-20, 6, '#24543a'],
      ] as const)
        g += leaf(x, y - 8, length, 2.4, angle + 90, fill)
      const head = (hx: number, hy: number, s: number) => {
        let h = ''
        for (let i = 0; i < 7; i++) h += leaf(hx, hy, (i % 2 ? 4.2 : 5.4) * s, 1.6 * s, i * 51 + 10, i % 2 ? '#b5281f' : '#d8342c')
        return `${h}<circle cx="${hx - 0.5}" cy="${hy}" r=".55" fill="#f2c14e"/><circle cx="${hx + 0.5}" cy="${hy + 0.3}" r=".55" fill="#9bc24a"/><circle cx="${hx}" cy="${hy - 0.5}" r=".5" fill="#f2c14e"/>`
      }
      g += head(x - 4.5, y - 15, 0.9) + head(x + 4, y - 17, 1) + leaf(x + 1, y - 10, 6, 2, 10, '#2f6b40') + head(x, y - 12, 0.75)
      g += `<path d="M${x - 5.5},${y - 8} H${x + 5.5} L${x + 4.2},${y} H${x - 4.2}Z" fill="#b8862b"/><rect x="${x - 6}" y="${y - 9}" width="12" height="2.2" rx=".6" fill="#d9a63a"/><path d="M${x - 5},${y - 4.5} H${x + 5}" stroke="#c8312b" stroke-width="1.1"/>`
      return `<g transform="translate(${x} ${y}) scale(1.3) translate(${-x} ${-y})">${g}</g>`
    }
    case 'gingerbread':
      return `<path d="M${x - 8},${y} V${y - 10} L${x},${y - 18} L${x + 8},${y - 10} V${y}Z" fill="#a86a35"/><path d="M${x - 10},${y - 9} L${x},${y - 19} L${x + 10},${y - 9}" fill="none" stroke="#f4f1ea" stroke-width="2" stroke-linejoin="round"/><path d="M${x - 8},${y - 9.5} L${x},${y - 17.5} L${x + 8},${y - 9.5}" fill="none" stroke="#f4f1ea" stroke-width=".7" stroke-dasharray="1 1.4"/><rect x="${x - 2}" y="${y - 6}" width="4" height="6" rx="2" fill="#5a3218"/><rect x="${x - 6.5}" y="${y - 8}" width="3" height="3" fill="#ffd98a"/><rect x="${x + 3.5}" y="${y - 8}" width="3" height="3" fill="#ffd98a"/><circle cx="${x - 5}" cy="${y - 1.5}" r="1.1" fill="#d8342c"/><circle cx="${x + 5}" cy="${y - 1.5}" r="1.1" fill="#3fae63"/><circle cx="${x}" cy="${y - 12}" r="1" fill="#f2c14e"/>`
    case 'clock':
      return `<path d="M${x - 4},${y - 21} a4,3 0 0 1 8,0" fill="none" stroke="url(#hs-brass)" stroke-width="1.2"/><rect x="${x - 7}" y="${y - 19}" width="14" height="17" rx="1.5" fill="url(#hs-brass)"/><rect x="${x - 8}" y="${y - 3}" width="16" height="3" rx="1" fill="#9c7a2e"/><circle cx="${x}" cy="${y - 11}" r="4.8" fill="#f6f1e2"/>${hands(x, y - 11, 2.4, 4, 0.8, 0.55)}`
  }
}

const CAT = `<g transform="translate(0,1)"><ellipse cx="23" cy="181" rx="18" ry="2" fill="#000" opacity=".35"/><g class="hs-breathe"><ellipse cx="24" cy="172" rx="16" ry="8" fill="#d58a45"/><path d="M17,165.5 q1.5,4 0,8 M23,164.2 q1.5,4 0,8.5 M29,164.6 q1.5,4 0,8 M34.5,166.5 q1,3 0,6" stroke="#a65d26" stroke-width="1.6" fill="none" stroke-linecap="round"/><ellipse cx="27" cy="176.5" rx="11" ry="3" fill="#f0c38e"/><path d="M39,174 Q42,181 30,181.5 Q16,182 9,178.5" fill="none" stroke="#d58a45" stroke-width="3.6" stroke-linecap="round"/><path d="M14,180 q-3,-.5 -5,-1.5" stroke="#a65d26" stroke-width="3.6" stroke-linecap="round"/></g><circle cx="10" cy="172" r="6.4" fill="#df9650"/><path d="M5,168.5 L5.5,162.5 L9.5,166.2Z M11.5,165.8 L15.6,162.6 L15.8,168.4Z" fill="#df9650"/><path d="M6,167.6 L6.3,164.4 L8.4,166.4Z M12.6,166 L14.8,164.3 L14.9,167.5Z" fill="#f3a7a0"/><path d="M6.2,172.6 q1.3,1 2.6,0 M10.8,172.6 q1.3,1 2.6,0" stroke="#4a2a12" stroke-width=".7" fill="none" stroke-linecap="round"/><path d="M9.2,174.6 l.8,.7 .8,-.7Z" fill="#e57d86"/><path d="M10,166 v2.4 M8.4,166.4 l.6,2 M11.6,166.4 l-.6,2" stroke="#a65d26" stroke-width=".7"/><path d="M37,167 Q40,170 39,175" stroke="#ffb05a" stroke-width="1" fill="none" opacity=".6"/></g>`

const DOG = `<g><ellipse cx="140" cy="181" rx="24" ry="2.2" fill="#000" opacity=".35"/><path d="M160,174 q6,1 5,6" stroke="#9a6430" stroke-width="2.6" fill="none" stroke-linecap="round"/><g class="hs-breathe"><ellipse cx="144" cy="172" rx="18" ry="8" fill="#b8793c"/><circle cx="156" cy="172.5" r="7" fill="#a86c34"/><ellipse cx="141" cy="177.5" rx="13" ry="2.6" fill="#d9a46a"/></g><ellipse cx="121" cy="178" rx="7" ry="2.2" fill="#c98a4b"/><ellipse cx="127" cy="178.6" rx="6" ry="2" fill="#d9a46a"/><ellipse cx="126" cy="171.5" rx="8" ry="6" fill="#c98a4b"/><ellipse cx="118.5" cy="174" rx="5" ry="3.4" fill="#e0b27c"/><ellipse cx="114.4" cy="172.8" rx="1.7" ry="1.3" fill="#1b1a19"/><path d="M128,166.5 q4,1 4.5,6 q.3,4 -2.5,5.5 q-2.5,-4.5 -2,-11.5Z" fill="#7a4a22"/><path d="M120.5,169.6 q1.6,1.2 3.2,0" stroke="#2a1a0c" stroke-width=".8" fill="none" stroke-linecap="round"/><path d="M131.5,166 Q134,172 131,178" stroke="#c8312b" stroke-width="1.8" fill="none"/><circle cx="132.4" cy="176.6" r="1.4" fill="url(#hs-brass)"/><path d="M124,166 Q128,164 133,166.5" stroke="#ffb05a" stroke-width=".8" fill="none" opacity=".5"/></g>`

const PIE = `<ellipse cx="142" cy="178" rx="13" ry="2.6" fill="#e9e5dc"/><ellipse cx="142" cy="177.4" rx="10" ry="1.6" fill="#d4cfc3"/><path d="M134,177 h9 l-1.5,-4.5 h-6Z" fill="#c98a44"/><path d="M134.6,172.8 h7.8" stroke="#e8b878" stroke-width="1.4" stroke-linecap="round"/><circle cx="138.5" cy="172" r=".8" fill="#f4f1ea"/><rect x="145" y="165" width="6" height="12" rx="1" fill="#f8f8f5" opacity=".95"/><rect x="145" y="165" width="6" height="2.6" fill="#fff" opacity=".5"/><path d="M128,178 l11,-3" stroke="#ef8a2a" stroke-width="2" stroke-linecap="round"/><path d="M128,178 l-2,-2 M128,178 l-2.5,0" stroke="#3fae63" stroke-width=".9"/>`

function hearth(scene: Scene) {
  const has = (thing: Scene['hearth'][number]) => scene.hearth.includes(thing)
  let g = ''
  if (has('guard'))
    g +=
      '<path d="M52,178 V150 Q52,140 62,140 H98 Q108,140 108,150 V178Z" fill="url(#hs-mesh)" stroke="url(#hs-brass)" stroke-width="1.6"/><path d="M80,140 V178" stroke="url(#hs-brass)" stroke-width="1"/><circle cx="80" cy="138" r="1.8" fill="url(#hs-brass)"/>'
  g += '<rect x="-4" y="177" width="168" height="9" rx="1" fill="#2a2420"/><rect x="-4" y="177" width="168" height="1.4" fill="#4a423a"/>'
  // The plate moves out of the dog's way, to the left, or in front of the fire when the cat has the left.
  if (has('pie')) g += `<g transform="translate(${(has('dog') ? (has('cat') ? 62 : 24) : 142) - 142},0)">${PIE}</g>`
  if (has('cat')) g += CAT
  if (has('dog')) g += DOG
  return g
}

function drawFireplace(scene: Scene) {
  let g = surround(scene) + fire(scene)
  g += `<rect x="0" y="78" width="160" height="8" rx="1.2" fill="${WOOD[scene.mantel]}"/><rect x="2" y="86" width="156" height="2" fill="#000" opacity=".25"/>`
  g += above(scene.above)
  const slots = [22, 138, 47, 113]
  scene.mantelpiece.slice(0, MANTELPIECE_MOST).forEach((thing, i) => {
    g += ornament(thing, slots[i] ?? 80)
  })
  g += garland(scene)
  for (let i = 0; i < scene.stockings; i++) g += stocking(scene.stockings === 1 ? 80 : 20 + (i * 120) / (scene.stockings - 1), i, scene)
  return g + hearth(scene)
}

/**
 * The scene as SVG markup, or an empty string when it is off. `fresh` is a bauble just hung, which pops on. The
 * drawing is 240 wide and 200 tall, sitting on the bottom edge.
 */
export function sceneSvg(scene: Scene, fresh = -1): string {
  if (scene.show === 'off') return ''
  let body = ''
  if (scene.show === 'tree') body += '<ellipse class="hs-pulse" cx="120" cy="120" rx="90" ry="90" fill="url(#hs-shine)" opacity=".12"/>'
  else body += `<ellipse class="hs-pulse" cx="${scene.show === 'both' ? 70 : 120}" cy="160" rx="130" ry="70" fill="url(#hs-glow)"/>`
  if (scene.show === 'fireplace') body += `<g transform="translate(40,0)">${drawFireplace(scene)}</g>`
  if (scene.show === 'both') body += `<g transform="translate(4,${f(186 * 0.15)}) scale(.85)">${drawFireplace(scene)}</g>`
  const tree = treePlacement(scene.show)
  if (tree) body += `<g class="hs-tree" transform="translate(${tree.x},${tree.y}) scale(${tree.scale})">${drawTree(scene, fresh)}</g>`
  const { x, y, width, height } = SCENE_VIEW
  return `<svg class="hs" viewBox="${x} ${y} ${width} ${height}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${DEFS}${body}</svg>`
}
