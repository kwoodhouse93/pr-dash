import { type ReactNode, useRef, useState } from 'react'
import { sourceLabel } from '../shared/agent-threads.ts'
import type { PlanLimits, PlanWindow } from '../shared/machines.ts'
import { apiValue } from '../shared/prices.ts'
import { formatTokens } from '../shared/tokens.ts'
import { type CloudUsage, payerName, toolName, USAGE_DAYS, type UsageDays, type UsageReport, type UsageTotal } from '../shared/usage.ts'
import { api } from './api.ts'
import { formatNumber, formatTime } from './format.ts'
import { useEachMinute } from './history.tsx'

const DAY_MS = 24 * 60 * 60_000

/** What each plan allows and has left, and where the tokens went. Limits, bills and API prices are never added together. */
export function UsagePage() {
  const [days, setDays] = useState<UsageDays>(7)
  const { value, error } = useEachMinute(() => api.usage(days), String(days))
  // The last one stands while another period is read, so the page does not blink.
  const last = useRef(value)
  if (value) last.current = value
  const report = value ?? (error ? null : last.current)
  return (
    <section className="act-page usage-page" aria-busy={!value && !error}>
      {report ? (
        <Report report={report} days={days} onDays={setDays} now={Date.now()} />
      ) : error ? (
        <div className="empty">
          <h2>No usage to show</h2>
          <p>{error}</p>
        </div>
      ) : null}
    </section>
  )
}

function Report({ report, days, onDays, now }: { report: UsageReport; days: UsageDays; onDays: (days: UsageDays) => void; now: number }) {
  const { rows, plans, cloud } = report
  if (rows.length + plans.length + cloud.length === 0) {
    return (
      <div className="empty">
        <h2>Nothing used yet</h2>
        <p>Claude Code and Codex sessions on your machines are counted here, along with Inspect and Grok Build.</p>
      </div>
    )
  }
  return (
    <>
      {plans.length > 0 ? (
        <div className="usage-accounts">
          {plans.map((plan) => (
            <Plan key={plan.payer} plan={plan} name={payerName(plan.payer, plans)} now={now} />
          ))}
        </div>
      ) : null}
      <div className="segmented usage-period" role="group" aria-label="Period">
        {USAGE_DAYS.map((count) => (
          <button key={count} type="button" aria-pressed={days === count} onClick={() => onDays(count)}>
            {count} days
          </button>
        ))}
      </div>
      {rows.length > 0 ? <Breakdown rows={rows} plans={plans} /> : null}
      {cloud.length > 0 ? (
        <div className="usage-accounts">
          {cloud.map((item) => (
            <Cloud key={item.source} item={item} />
          ))}
        </div>
      ) : null}
      {rows.length + cloud.length > 0 ? <Tools report={report} /> : null}
    </>
  )
}

const clock = (at: number) => formatTime(new Date(at).toISOString())
/** A time today, or the day it is on. */
const whenSaid = (at: number, now: number) =>
  new Date(at).toDateString() === new Date(now).toDateString()
    ? clock(at)
    : Math.abs(at - now) < 6 * DAY_MS && at > now
      ? `${new Date(at).toLocaleDateString('en-GB', { weekday: 'short' })} ${clock(at)}`
      : new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: amount >= 100 ? 0 : 2 }).format(
    amount,
  )
}

function Account({ name, when, children }: { name: string; when: string; children: ReactNode }) {
  return (
    <section className="panel act-panel usage-account" aria-label={name}>
      <div className="act-panel-head">
        <h2>{name}</h2>
        <span className="usage-when">{when}</span>
      </div>
      {children}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="usage-fact">
      <span>{label}</span>
      <b>{children}</b>
    </p>
  )
}

function Plan({ plan, name, now }: { plan: PlanLimits; name: string; now: number }) {
  const { extra, credits } = plan
  return (
    <Account name={name} when={`at ${whenSaid(plan.readAt, now)}`}>
      {plan.windows.map((window) => (
        <Window key={`${window.minutes} ${window.model}`} window={window} now={now} />
      ))}
      {extra ? (
        <Fact label="Extra usage, billed">
          {money(extra.used, extra.currency)}
          {extra.limit === null ? null : <small> of {money(extra.limit, extra.currency)}</small>}
        </Fact>
      ) : null}
      {credits === null ? null : <Fact label="Credits left">{formatNumber(Math.floor(credits))}</Fact>}
    </Account>
  )
}

/** `5 hours`, `Week`, or `Fable, week` for a model with an allowance of its own. */
export function windowName({ minutes, model }: PlanWindow): string {
  const days = minutes / (24 * 60)
  const length = days === 7 ? 'week' : days >= 1 ? `${Math.round(days)} days` : `${Math.round(minutes / 60)} hours`
  return model ? `${model}, ${length}` : length.replace(/^w/, 'W')
}

/** How far through its time a window is, which is how much would be used at an even pace. */
export const evenPace = ({ minutes, resetsAt }: PlanWindow, now: number) => Math.min(1, Math.max(0, 1 - (resetsAt - now) / (minutes * 60_000)))

function Window({ window, now }: { window: PlanWindow; now: number }) {
  const name = windowName(window)
  // It has started again since its program last heard, and how much of the new one is used is not known.
  const over = window.resetsAt <= now
  const pace = evenPace(window, now)
  const used = `${Math.round(window.used * 100)}%`
  const tone = window.used >= 0.95 ? 'out' : window.used >= 0.5 && window.used > pace + 0.1 ? 'low' : undefined
  return (
    <div className="usage-window" title={over ? `${used} was used before it reset` : `An even pace would be at ${Math.round(pace * 100)}%`}>
      <p>
        <span>{name}</span>
        <span>
          {over ? null : <b>{used}</b>} {over ? 'reset' : 'resets'} {whenSaid(window.resetsAt, now)}
        </span>
      </p>
      <div className="usage-pace">
        <div className="meter" data-tone={tone}>
          <i style={{ width: over ? 0 : used }} />
        </div>
        {over ? null : <i className="usage-even" style={{ left: `${pace * 100}%` }} />}
      </div>
    </div>
  )
}

function Cloud({ item }: { item: CloudUsage }) {
  return (
    <Account name={sourceLabel(item.source)} when="Cloud">
      <Fact label="Reported cost">{item.costUsd === null ? <small>Not reported</small> : money(item.costUsd, 'USD')}</Fact>
      {item.tokens === null ? null : <Fact label="Tokens">{formatTokens(item.tokens)}</Fact>}
      <Fact label="Sessions">{formatNumber(item.sessions)}</Fact>
    </Account>
  )
}

type Group = 'project' | 'model' | 'machine' | 'tool' | 'payer' | 'kind'
const GROUPS: { id: Group; label: string }[] = [
  { id: 'project', label: 'Repository' },
  { id: 'model', label: 'Model' },
  { id: 'machine', label: 'Machine' },
  { id: 'tool', label: 'Tool' },
  { id: 'payer', label: 'Account' },
  { id: 'kind', label: 'Tokens' },
]
const KINDS = { reread: 'Reading the cache', cached: 'Writing the cache', written: 'Output', read: 'New input' }
const SHOWN = 8

const tokensOf = (row: UsageTotal) => row.input + row.cacheRead + row.cacheWrite + row.output

export type Share = { name: string; value: number; unpriced: number }

/** What each repository, model and so on comes to at API prices, the most first, with the tail as one. Tokens with no price are counted apart. */
export function sharesBy(group: Group, rows: UsageTotal[], plans: PlanLimits[]): Share[] {
  const shares = new Map<string, Share>()
  const add = (name: string, value: number, unpriced = 0) => {
    const share = shares.get(name) ?? { name, value: 0, unpriced: 0 }
    shares.set(name, { name, value: share.value + value, unpriced: share.unpriced + unpriced })
  }
  for (const row of rows) {
    const parts = apiValue(row.model, row)
    if (group === 'kind') {
      if (parts) for (const [kind, label] of Object.entries(KINDS)) add(label, parts[kind as keyof typeof KINDS])
      else add('No known price', 0, tokensOf(row))
      continue
    }
    const name = {
      project: row.project ?? 'No repository',
      model: row.model,
      machine: row.machine,
      tool: toolName(row.tool),
      payer: payerName(row.payer, plans),
    }[group]
    add(name, parts ? parts.read + parts.reread + parts.cached + parts.written : 0, parts ? 0 : tokensOf(row))
  }
  const sorted = [...shares.values()].sort((left, right) => right.value - left.value || right.unpriced - left.unpriced)
  if (sorted.length <= SHOWN) return sorted
  const rest = sorted.slice(SHOWN - 1)
  const sum = (of: 'value' | 'unpriced') => rest.reduce((total, share) => total + share[of], 0)
  return [...sorted.slice(0, SHOWN - 1), { name: `${rest.length} more`, value: sum('value'), unpriced: sum('unpriced') }]
}

const percentSaid = (share: number) => (share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`)

function Breakdown({ rows, plans }: { rows: UsageTotal[]; plans: PlanLimits[] }) {
  const [group, setGroup] = useState<Group>('project')
  const shares = sharesBy(group, rows, plans)
  const total = shares.reduce((sum, share) => sum + share.value, 0)
  const most = Math.max(...shares.map((share) => share.value)) || 1
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>Where it went</h2>
        <span className="usage-when">
          <b>{money(total, 'USD')}</b> at API prices, not a bill
        </span>
      </div>
      <div className="segmented usage-groups" role="group" aria-label="Group by">
        {GROUPS.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={group === id} onClick={() => setGroup(id)}>
            {label}
          </button>
        ))}
      </div>
      <ul className="usage-shares">
        {shares.map((share) => (
          <li key={share.name}>
            <span className="act-repo-name" title={share.name}>
              {share.name}
            </span>
            <span className="act-repo-bar">
              <i style={{ width: `${(share.value / most) * 100}%` }} />
            </span>
            <span className="usage-value">
              {share.value > 0 || share.unpriced === 0 ? <b>{money(share.value, 'USD')}</b> : null}
              {share.unpriced > 0 ? <small>{formatTokens(share.unpriced)} tokens, no price</small> : null}
            </span>
            <span className="act-repo-count">{share.value > 0 ? percentSaid(share.value / total) : null}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Each tool on each machine with the accounts it used, since one tool can run on several. */
export function toolLines({ rows, plans }: Pick<UsageReport, 'rows' | 'plans'>): { tool: string; machine: string; payer: string; tokens: number }[] {
  const lines = new Map<string, { tool: string; machine: string; payer: string; tokens: number }>()
  for (const row of rows) {
    const about = { tool: toolName(row.tool), machine: row.machine, payer: payerName(row.payer, plans) }
    const key = JSON.stringify(about)
    lines.set(key, { ...about, tokens: (lines.get(key)?.tokens ?? 0) + tokensOf(row) })
  }
  return [...lines.values()].sort(
    (left, right) => left.tool.localeCompare(right.tool) || left.machine.localeCompare(right.machine) || right.tokens - left.tokens,
  )
}

function Tools({ report }: { report: UsageReport }) {
  const lines = [
    ...toolLines(report),
    ...report.cloud.map((item) => ({ tool: sourceLabel(item.source), machine: 'Cloud', payer: 'Not reported', tokens: item.tokens })),
  ]
  return (
    <div className="panel act-panel">
      <div className="act-panel-head">
        <h2>What each tool runs on</h2>
      </div>
      <table className="usage-tools">
        <thead>
          <tr>
            <th scope="col">Tool</th>
            <th scope="col">Machine</th>
            <th scope="col">Account</th>
            <th scope="col">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={`${line.tool} ${line.machine} ${line.payer}`}>
              <td>{line.tool}</td>
              <td>{line.machine}</td>
              <td data-unknown={/not re(corded|ported)$/i.test(line.payer) ? '' : undefined}>{line.payer}</td>
              <td>{line.tokens === null ? '–' : formatTokens(line.tokens)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
