import type { PlanLimits } from '../shared/machines.ts'
import type { UsageReport, UsageTotal } from '../shared/usage.ts'

// Invented usage for the demo: one Claude plan and one ChatGPT plan, with T3 Code running on both.

const HOUR = 60 * 60_000
const CLAUDE = 'claude/login/5ad0c1e2'
const CHATGPT = 'codex/login/90b7f3a4'

/** Millions of tokens in a week: read again from the cache, written to it, new input and output. */
const row = (
  machine: string,
  tool: string,
  payer: string,
  project: string | null,
  model: string,
  [cacheRead, cacheWrite, input, output]: [number, number, number, number],
  scale: number,
): UsageTotal => ({
  machine,
  tool,
  payer,
  project,
  model,
  input: Math.round(input * scale * 1e6),
  cacheRead: Math.round(cacheRead * scale * 1e6),
  cacheWrite: Math.round(cacheWrite * scale * 1e6),
  cacheWriteLong: payer === CHATGPT ? 0 : Math.round(cacheWrite * scale * 1e6),
  output: Math.round(output * scale * 1e6),
})

export function demoUsage(days: number, now: number): UsageReport {
  const scale = days === 30 ? 3.6 : 1
  const date = new Date(now)
  const plans: PlanLimits[] = [
    {
      payer: CLAUDE,
      plan: 'Claude Team',
      readAt: now - 4 * 60_000,
      windows: [
        { minutes: 300, model: null, used: 0.34, resetsAt: now + 2.4 * HOUR },
        { minutes: 7 * 24 * 60, model: null, used: 0.72, resetsAt: now + 76 * HOUR },
        { minutes: 7 * 24 * 60, model: 'Fable', used: 0.18, resetsAt: now + 76 * HOUR },
      ],
      extra: { used: 6.4, limit: 100, currency: 'GBP' },
      credits: null,
    },
    {
      payer: CHATGPT,
      plan: 'ChatGPT Team',
      readAt: now - 11 * 60_000,
      windows: [
        { minutes: 300, model: null, used: 0.12, resetsAt: now + 3.1 * HOUR },
        { minutes: 7 * 24 * 60, model: null, used: 0.26, resetsAt: now + 98 * HOUR },
      ],
      extra: null,
      credits: 1240,
    },
  ]
  return {
    from: new Date(date.getFullYear(), date.getMonth(), date.getDate() - (days - 1)).getTime(),
    plans,
    rows: [
      row('devbox-ada', 'claude:t3-code', CLAUDE, 'api', 'claude-opus-5-6', [412, 13.4, 0.4, 2.9], scale),
      row('devbox-ada', 'claude:t3-code', CLAUDE, 'web', 'claude-opus-5-6', [188, 6.1, 0.2, 1.3], scale),
      row('devbox-ada', 'claude:t3-code', CLAUDE, 'api', 'claude-fable-5-2', [96, 2.6, 0.1, 0.5], scale),
      row('devbox-ada', 'codex:t3code', CHATGPT, 'ledger', 'gpt-6.1-sol', [74, 0, 5.2, 0.9], scale),
      row('devbox-milton', 'claude:t3-code', CLAUDE, 'ledger', 'claude-opus-5-6', [143, 4.8, 0.2, 1.1], scale),
      row('This Mac', 'claude:cli', CLAUDE, 'web', 'claude-sonnet-5-6', [61, 2.2, 0.1, 0.4], scale),
      row('This Mac', 'codex:codex-tui', CHATGPT, 'web', 'gpt-6.1-sol', [38, 0, 2.7, 0.4], scale),
      row('This Mac', 'claude:cli', CLAUDE, null, 'claude-haiku-5-5', [9, 0.8, 0.3, 0.1], scale),
      ...(days === 30 ? [row('This Mac', 'claude:cli', 'claude//5ad0c1e2', 'infra', 'claude-opus-5-5', [52, 1.9, 0.1, 0.4], 1)] : []),
    ],
    cloud: [
      { source: 'cursor', sessions: Math.round(4 * scale), costUsd: null, tokens: Math.round(25e6 * scale) },
      { source: 'inspect', sessions: Math.round(6 * scale), costUsd: 8.72 * scale, tokens: Math.round(31e6 * scale) },
    ],
  }
}
