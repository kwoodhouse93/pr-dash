// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanLimits } from '../src/shared/machines.ts'
import { apiValue } from '../src/shared/prices.ts'
import { payerName, toolName, type UsageReport, type UsageTotal } from '../src/shared/usage.ts'
import { api } from '../src/web/api.ts'
import { evenPace, sharesBy, toolLines, UsagePage, windowName } from '../src/web/usage.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const HOUR = 60 * 60_000
const plan = (over: Partial<PlanLimits> = {}): PlanLimits => ({
  payer: 'claude/login/1a2b3c4d',
  plan: 'Claude Team',
  readAt: Date.now(),
  windows: [],
  extra: null,
  credits: null,
  ...over,
})
const total = (over: Partial<UsageTotal> = {}): UsageTotal => ({
  machine: 'This Mac',
  payer: 'claude/login/1a2b3c4d',
  tool: 'claude:t3-code',
  project: 'ledger',
  model: 'claude-opus-5-6',
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWriteLong: 0,
  output: 1e6,
  ...over,
})

describe('names', () => {
  it('names an account by its plan, and never guesses what was not recorded', () => {
    const plans = [plan()]
    expect(payerName('claude/login/1a2b3c4d', plans)).toBe('Claude Team')
    expect(payerName('claude//1a2b3c4d', plans)).toBe('Claude, not recorded')
    expect(payerName('claude/login/99998888', plans)).toBe('Claude account 9999')
    expect(payerName('claude/bedrock/', plans)).toBe('Claude, bedrock')
    // Two accounts on plans of one name.
    expect(payerName('claude/login/1a2b3c4d', [...plans, plan({ payer: 'claude/login/5555eeee' })])).toBe('Claude Team 1a2b')
  })

  it('names a tool whichever model it runs', () => {
    expect(['claude:t3-code', 'codex:t3code', 'claude:cli', 'codex:codex-tui', 'codex:other', 'claude:'].map(toolName)).toEqual([
      'T3 Code',
      'T3 Code',
      'Claude Code',
      'Codex',
      'other',
      'Claude, tool not recorded',
    ])
  })

  it('names the windows of a plan', () => {
    const window = { minutes: 300, model: null, used: 0, resetsAt: 5 * HOUR }
    expect(windowName(window)).toBe('5 hours')
    expect(windowName({ ...window, minutes: 10080 })).toBe('Week')
    expect(windowName({ ...window, minutes: 10080, model: 'Fable' })).toBe('Fable, week')
    expect(evenPace(window, HOUR)).toBeCloseTo(0.2)
    expect(evenPace(window, 9 * HOUR)).toBe(1)
  })
})

describe('where it went', () => {
  it('prices each kind of token, and a cache kept for an hour at its own rate', () => {
    const value = apiValue('claude-opus-5-6-20261101', { input: 1e6, cacheRead: 1e6, cacheWrite: 2e6, cacheWriteLong: 1e6, output: 1e6 })
    expect(value).toEqual({ read: 4, reread: 0.2, cached: 13, written: 20 })
    expect(apiValue('new-model', total())).toBeNull()
  })

  it('adds up by what is asked for, with tokens of no known price apart and the tail as one', () => {
    const rows = [total(), total({ project: 'api', output: 2e6 }), total({ model: 'new-model' }), total({ project: null })]
    expect(sharesBy('project', rows, [])).toEqual([
      { name: 'api', value: 40, unpriced: 0 },
      { name: 'ledger', value: 20, unpriced: 1e6 },
      { name: 'No repository', value: 20, unpriced: 0 },
    ])
    const many = sharesBy(
      'project',
      Array.from({ length: 11 }, (_, index) => total({ project: `p${index}` })),
      [],
    )
    expect(many).toHaveLength(8)
    expect(many.at(-1)).toEqual({ name: '4 more', value: 80, unpriced: 0 })
  })

  it('lists a tool once for each account it used on a machine', () => {
    const codex = plan({ payer: 'codex/login/x', plan: 'ChatGPT Team' })
    const rows = [total(), total({ project: 'api' }), total({ tool: 'codex:t3code', payer: 'codex/login/x', output: 5 })]
    expect(toolLines({ rows, plans: [plan(), codex] })).toEqual([
      { tool: 'T3 Code', machine: 'This Mac', payer: 'Claude Team', tokens: 2e6 },
      { tool: 'T3 Code', machine: 'This Mac', payer: 'ChatGPT Team', tokens: 5 },
    ])
  })
})

describe('the page', () => {
  let root: Root | null = null
  afterEach(() => {
    act(() => root?.unmount())
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })
  async function show(report: UsageReport) {
    const usage = vi.spyOn(api, 'usage').mockResolvedValue(report)
    const box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
    await act(async () => root!.render(<UsagePage />))
    return { box, usage }
  }

  it('shows a limit that has reset as not known, and money billed apart from API prices', async () => {
    const windows = [
      { minutes: 300, model: null, used: 0.9, resetsAt: Date.now() - HOUR },
      { minutes: 10080, model: null, used: 0.4, resetsAt: Date.now() + HOUR },
    ]
    const { box, usage } = await show({ from: 0, rows: [total()], plans: [plan({ windows, extra: { used: 1.17, limit: 150, currency: 'GBP' } })], cloud: [] })
    const [five, week] = [...box.querySelectorAll('.usage-window')].map((item) => item.textContent)
    expect(five).not.toContain('90%')
    expect(week).toContain('40%')
    expect(box.textContent).toContain('£1.17 of £150')
    expect(box.textContent).toContain('$20.00 at API prices, not a bill')
    await act(async () => [...box.querySelectorAll('button')].find((button) => button.textContent === '30 days')!.click())
    expect(usage).toHaveBeenLastCalledWith(30)
  })

  it('says so when nothing was used', async () => {
    expect((await show({ from: 0, rows: [], plans: [], cloud: [] })).box.textContent).toContain('Nothing used yet')
  })
})
