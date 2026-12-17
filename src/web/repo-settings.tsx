import { providerLabel } from '../shared/agents.ts'
import { useState } from 'react'
import type { RepoChoice } from '../shared/repos.ts'
import type { BotSettings, RepoBots, RepoMark } from '../shared/types.ts'
import { type AgentSetup, RepoAgentSetting, repoAgentOff, repoAgentSummary } from './agent-settings.tsx'
import type { SyncStatus } from './api.ts'
import { APPROVAL_CHECKS_ABOUT, RepoApprovalChecks } from './approval-settings.tsx'
import { BOT_REVIEWERS_ABOUT, BotCatalog, type BotRequest, RepoBotReviewers, repoBotCounts, SupportDialog, supportRequest } from './bot-settings.tsx'
import { formatAgo, formatExact } from './format.ts'
import { Icon } from './icons.tsx'
import { InfoTip } from './info-tip.tsx'
import { Fold } from './motion.tsx'
import { RepoIcon, RepoMarkPicker } from './repo-mark.tsx'

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * The repositories being synced, a line each. A line says in a few words what is set for that repository, and
 * opens to all of it: the checks that count as approval, the review bots relied on, and where its agents run.
 * A part whose way of saving is left out is not shown.
 */
export function RepoSettingsList({
  repos,
  rules,
  approvalChecks,
  onApprovalChecks,
  botsSeen,
  botSettings,
  onBotReviewer,
  agents,
  onRepoMark,
  busy,
  onRemove,
}: {
  repos: RepoChoice[]
  rules: SyncStatus['rules']
  approvalChecks: Record<string, string[]>
  onApprovalChecks?: (repo: string, checks: string[]) => Promise<void>
  botsSeen: RepoBots[]
  botSettings: BotSettings
  onBotReviewer?: (repo: string, bot: string, enabled: boolean | null) => Promise<void>
  /** The agent choices and how to save them, or null when agents are not set up here. */
  agents: AgentSetup | null
  onRepoMark?: (repo: string, mark: RepoMark) => Promise<void>
  /** A repository being added or removed, whose Remove waits. */
  busy: (repo: string) => boolean
  onRemove: (repo: RepoChoice) => void
}) {
  // One repository has nothing to compare with, so it starts open.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(repos.length === 1 ? [repos[0]!.name] : []))
  const [request, setRequest] = useState<BotRequest | null>(null)
  const ruleOf = new Map(rules.map((rule) => [rule.repo, rule]))
  const seenOf = new Map(botsSeen.map((item) => [item.repo, item]))
  const toggle = (repo: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(repo)) next.add(repo)
      return next
    })

  return (
    <>
      <ul className="repo-list" aria-label="Repositories syncing">
        {repos.map((row) => {
          const repo = row.name
          const rule = ruleOf.get(repo)
          const marked = approvalChecks[repo] ?? []
          const bots = repoBotCounts(repo, seenOf.get(repo), botSettings)
          const agent = agents ? repoAgentSummary(agents.routing, repo) : null
          const agentOff = agents ? repoAgentOff(agents.routing, repo) : null
          const shown = open.has(repo)
          return (
            <li key={repo} className="repo-item" data-open={shown ? '' : undefined}>
              <div className="panel-row repo-line">
                {onRepoMark ? <RepoMarkPicker repo={repo} onPick={onRepoMark} /> : <RepoIcon repo={repo} />}
                <button type="button" className="repo-toggle" aria-expanded={shown} onClick={() => toggle(repo)}>
                  <span className="repo-name">{repo}</span>
                  <span className="repo-summary">
                    {onApprovalChecks ? (
                      <span>{marked.length > 0 ? count(marked.length, 'approval check', 'approval checks') : 'No approval check'}</span>
                    ) : null}
                    {onBotReviewer ? <span>{count(bots.on, 'bot', 'bots')}</span> : null}
                    {agents ? <span data-own={agent ? '' : undefined}>{agent ?? 'Default agent'}</span> : null}
                  </span>
                  {onBotReviewer && bots.unknown > 0 ? <span className="repo-flag">{count(bots.unknown, 'unknown bot', 'unknown bots')}</span> : null}
                  {agentOff ? <span className="repo-flag">{providerLabel(agentOff)} switched off</span> : null}
                  <Icon name="caret" className="repo-caret" />
                </button>
              </div>
              <Fold open={shown}>
                <dl className="repo-detail">
                  {onApprovalChecks ? (
                    <>
                      <dt>
                        Counts as approval
                        <InfoTip about="approval checks">{APPROVAL_CHECKS_ABOUT}</InfoTip>
                      </dt>
                      <dd>
                        <RepoApprovalChecks repo={repo} required={rule ? (rule.checks ?? []) : null} marked={marked} onChange={onApprovalChecks} />
                      </dd>
                    </>
                  ) : null}
                  {onBotReviewer ? (
                    <>
                      <dt>
                        Bot reviewers
                        <InfoTip about="bot reviewers">{BOT_REVIEWERS_ABOUT}</InfoTip>
                      </dt>
                      <dd>
                        <RepoBotReviewers
                          repo={repo}
                          seen={seenOf.get(repo)}
                          botSettings={botSettings}
                          onChange={onBotReviewer}
                          onRequest={(login) => setRequest(supportRequest(botsSeen, login))}
                        />
                      </dd>
                    </>
                  ) : null}
                  {agents ? (
                    <>
                      <dt>Agent</dt>
                      <dd>
                        <RepoAgentSetting setup={agents} repo={repo} />
                      </dd>
                    </>
                  ) : null}
                  <dt>Rules</dt>
                  <dd className="repo-rules">
                    <span className="panel-note" title={rule?.fetchedAt ? formatExact(rule.fetchedAt) : undefined}>
                      {rule?.fetchedAt ? `Read ${formatAgo(rule.fetchedAt)}` : 'Not read yet'}
                    </span>
                    <button type="button" className="text-btn delete" disabled={busy(repo)} onClick={() => onRemove(row)}>
                      Remove {repo}
                    </button>
                  </dd>
                </dl>
              </Fold>
            </li>
          )
        })}
      </ul>
      {agents?.error ? <p className="panel-row repo-error">{agents.error}</p> : null}
      {onBotReviewer && botsSeen.length > 0 ? <BotCatalog botsSeen={botsSeen} onRequest={setRequest} /> : null}
      {request ? <SupportDialog request={request} onClose={() => setRequest(null)} /> : null}
    </>
  )
}
