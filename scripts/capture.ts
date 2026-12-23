// Takes a screenshot or a short recording of the dashboard on the demo's invented data, for the release notes.
//
//   npm run capture -- docs/releases/media/agents.png --page agents
//   npm run capture -- docs/releases/media/theme.png --page settings --tab appearance --theme paper
//   npm run capture -- docs/releases/media/agent-activity.png --page activity --tab agents
//   npm run capture -- docs/releases/media/history.png --page agents --tab history
//   npm run capture -- docs/releases/media/menu.png --click '.row-menu-button >> nth=0' --only '.menu'
//   npm run capture -- docs/releases/media/send-off.gif --record --click 'text=Merge' --hold 2500
//   npm run capture -- docs/releases/media/reply.png --click 'text=Reply' --type '**Done**, thanks'
//
// A .png is a screenshot. A .gif or .mp4 is a recording of the steps and of `--hold` milliseconds after them.
// --click, --hover, --press, --type and --wait run in the order given. --type writes into whatever has focus. --click, --hover and --only take a Playwright
// selector: CSS, or `text=Merge`, or `role=button[name="Settings"]`.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { chromium, type Page } from 'playwright-core'

const { values, positionals, tokens } = parseArgs({
  allowPositionals: true,
  tokens: true,
  options: {
    page: { type: 'string', default: 'mine' },
    tab: { type: 'string' },
    theme: { type: 'string', default: 'ember' },
    size: { type: 'string' },
    only: { type: 'string' },
    record: { type: 'boolean', default: false },
    hold: { type: 'string', default: '1500' },
    click: { type: 'string', multiple: true },
    hover: { type: 'string', multiple: true },
    press: { type: 'string', multiple: true },
    type: { type: 'string', multiple: true },
    wait: { type: 'string', multiple: true },
  },
})

const out = positionals[0]
if (!out || !/\.(png|gif|mp4)$/.test(out)) {
  console.error('Give the file to write, ending in .png, .gif or .mp4. The top of scripts/capture.ts has examples.')
  process.exit(1)
}
const recording = values.record || !out.endsWith('.png')
if (recording && out.endsWith('.png')) {
  console.error('A recording is written as .gif or .mp4.')
  process.exit(1)
}

const [width, height] = (values.size ?? (recording ? '1100x700' : '1440x900')).split('x').map(Number) as [number, number]
const steps = tokens.flatMap((token) =>
  token.kind === 'option' && ['click', 'hover', 'press', 'type', 'wait'].includes(token.name) && token.value ? [{ act: token.name, value: token.value }] : [],
)

/** Starts the demo on a port of its own and answers once it is serving. */
async function startDemo(): Promise<{ origin: string; server: ChildProcess }> {
  const port = 4400 + Math.floor(Math.random() * 500)
  const origin = `http://127.0.0.1:${port}`
  const server = spawn('npx', ['tsx', 'src/demo/server.ts'], { env: { ...process.env, DEMO_PORT: String(port) }, stdio: ['ignore', 'ignore', 'inherit'] })
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) throw new Error('The demo stopped before it was serving.')
    const up = await fetch(`${origin}/api/snapshot`).then(
      (response) => response.ok,
      () => false,
    )
    if (up) return { origin, server }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  server.kill()
  throw new Error('The demo did not start serving.')
}

async function run(page: Page, step: { act: string; value: string }) {
  if (step.act === 'click') await page.locator(step.value).first().click()
  else if (step.act === 'hover') await page.locator(step.value).first().hover()
  else if (step.act === 'press') await page.keyboard.press(step.value)
  else if (step.act === 'type') await page.keyboard.type(step.value, { delay: recording ? 40 : 0 })
  else await page.waitForTimeout(Number(step.value))
}

const { origin, server } = await startDemo()
const scratch = mkdtempSync(path.join(tmpdir(), 'pr-dash-capture-'))
const browser = await chromium.launch().catch((error: unknown) => {
  server.kill()
  console.error(`${error instanceof Error ? error.message.split('\n')[0] : error}\nInstall the browser once with: npx playwright-core install chromium`)
  process.exit(1)
})
try {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: recording ? 1 : 2,
    colorScheme: 'dark',
    recordVideo: recording ? { dir: scratch, size: { width, height } } : undefined,
  })
  // A headless browser refuses notifications whatever it is granted, and Settings would say so.
  await context.addInitScript(() => Object.defineProperty(Notification, 'permission', { value: 'granted' }))
  // The page keeps where it was and how it looks in the browser, so the choices are put there before it loads.
  await context.addInitScript(
    ([page, tab, theme]) => {
      localStorage.setItem(
        'pr-dash.preferences.v1',
        JSON.stringify({
          page,
          settingsTab: tab,
          activityView: tab,
          agentsView: tab,
          machinesView: tab,
          theme,
          sounds: false,
          animations: 'on',
          t3PairPrompt: false,
          mergeUnapproved: true,
        }),
      )
    },
    [values.page, values.tab, values.theme],
  )
  const page = await context.newPage()
  const opened = Date.now()
  await page.goto(origin, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(400)
  const settled = Date.now()
  for (const step of steps) await run(page, step)

  mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
  if (!recording) {
    await page.waitForTimeout(300)
    if (values.only) await page.locator(values.only).first().screenshot({ path: out })
    else await page.screenshot({ path: out })
  } else {
    await page.waitForTimeout(Number(values.hold))
    await context.close()
    const video = await page.video()!.path()
    // The recording starts with the page loading, which is left out.
    const skip = ((settled - opened) / 1000).toFixed(2)
    const filter = out.endsWith('.gif')
      ? 'fps=20,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4'
      : 'fps=30,format=yuv420p'
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', skip, '-i', video, '-vf', filter, out])
  }
  console.log(`Wrote ${out}`)
} finally {
  await browser.close()
  server.kill()
  rmSync(scratch, { recursive: true, force: true })
}
