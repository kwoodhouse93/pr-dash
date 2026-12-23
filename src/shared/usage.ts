import { type ThreadSource, sourceLabel } from './agent-threads.ts'
import type { PlanLimits, UsageRow } from './machines.ts'

export const USAGE_DAYS = [7, 30] as const
export type UsageDays = (typeof USAGE_DAYS)[number]

/** What was used over the days asked for, without its hours and sessions. `machine` is its name. */
export type UsageTotal = Omit<UsageRow, 'hour' | 'session'> & { machine: string }

/** What a cloud agent's provider says of the sessions started in those days. A figure it does not give is null. */
export type CloudUsage = { source: ThreadSource; sessions: number; costUsd: number | null; tokens: number | null }

export type UsageReport = {
  /** The midnight it counts from. */
  from: number
  rows: UsageTotal[]
  /** The last each plan's program heard of it. */
  plans: PlanLimits[]
  cloud: CloudUsage[]
}

const PROGRAMS: Record<string, string> = { claude: 'Claude', codex: 'Codex' }
const TOOLS: Record<string, string> = {
  'claude:cli': 'Claude Code',
  'claude:sdk-cli': 'Claude Code, headless',
  'claude:claude-desktop': 'Claude app',
  'claude:agent-orchestrator': 'Orchestrator',
  'codex:codex-tui': 'Codex',
}

/** A tool by the name people know it by, or by what its program calls it. */
export function toolName(tool: string): string {
  const [program = '', runner = ''] = tool.split(':')
  if (/^t3/.test(runner)) return sourceLabel('t3')
  return TOOLS[tool] ?? (runner || `${PROGRAMS[program] ?? program}, tool not recorded`)
}

/** Who paid: the plan, or how it was signed in where no plan is known. What was not recorded is said to be so. */
export function payerName(payer: string, plans: PlanLimits[]): string {
  const [program = '', credential = '', account = ''] = payer.split('/')
  const plan = plans.find((item) => item.payer === payer)?.plan
  if (plan) return plans.some((item) => item.plan === plan && item.payer !== payer) ? `${plan} ${account.slice(0, 4)}` : plan
  const maker = PROGRAMS[program] ?? program
  if (!credential) return `${maker}, not recorded`
  return credential === 'login' ? `${maker} account ${account.slice(0, 4)}`.trim() : `${maker}, ${credential}`
}
