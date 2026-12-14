import { failingChecks } from '../../shared/agents.ts'
import { botStateLabel } from '../../shared/bots.ts'
import { checkPhase, ciLabel, compareChecks, selectChecks } from '../../shared/ci.ts'
import { approvalPassed } from '../../shared/approval.ts'
import type { Check, PullRequest } from '../../shared/types.ts'
import { formatAgo, formatExact } from '../format.ts'
import { Icon } from '../icons.tsx'
import { Markdown } from '../markdown.tsx'
import { CI_ICON, reviewState } from './stack-strip.tsx'

/** What the pull request is for: who opened it, where it stands, the issues it closes, and the author's description. */
export function About({ pr, description }: { pr: PullRequest; description: string | null }) {
  const failing = failingChecks(pr)
  const review = reviewState(pr)
  const ciIcon = CI_ICON[pr.ci]
  return (
    <div className="dv-about">
      <header className="dv-about-who">
        {pr.authorAvatarUrl ? (
          <img className="avatar" src={pr.authorAvatarUrl} alt="" />
        ) : (
          <span className="avatar fallback">{pr.author.slice(0, 1).toUpperCase()}</span>
        )}
        <p>
          <strong>{pr.author}</strong>{' '}
          <span className="faint" title={formatExact(pr.createdAt)}>
            opened {formatAgo(pr.createdAt)}
          </span>
        </p>
      </header>
      <ul className="dv-about-facts">
        <li className={`dv-fact ci-${pr.ci}`} title={failing.length > 0 ? failing.map((check) => check.name).join(', ') : undefined}>
          {ciIcon ? <Icon name={ciIcon} /> : <span className="dv-fact-dot" />}
          {pr.ci === 'none' ? 'No CI' : `CI ${ciLabel(pr.ci).toLowerCase()}`}
        </li>
        <li className={`dv-fact review-${review.kind}`}>{review.text}</li>
        {(pr.approvalChecks ?? []).map((check) => {
          const phase = checkPhase(check)
          const needed = !pr.isDraft && (phase === 'fail' || phase === 'missing')
          return (
            <li key={check.name} className={`dv-fact approval-${needed ? 'needed' : phase}`}>
              <Icon name={approvalPassed(check) ? 'tick' : 'person'} />
              {needed ? `Needs ${check.name}` : `${check.name} ${PHASE_TEXT[phase].toLowerCase()}`}
            </li>
          )
        })}
        {pr.conflict ? <li className="dv-fact conflict">Conflicts with {pr.baseRef}</li> : null}
        {pr.unresolvedCount > 0 ? (
          <li className="dv-fact threads">
            <Icon name="unresolved" />
            {pr.unresolvedCount} unresolved
          </li>
        ) : null}
      </ul>
      {pr.linearIssues.length > 0 ? (
        <ul className="dv-about-issues">
          {pr.linearIssues.map((issue) => (
            <li key={issue.identifier}>
              {issue.url ? (
                <a className="external" href={issue.url} target="_blank" rel="noreferrer">
                  {issue.identifier}
                </a>
              ) : (
                <span>{issue.identifier}</span>
              )}
              {issue.title ? <span className="faint"> {issue.title}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <Reviewers pr={pr} />
      <Checks checks={pr.checks} />
      <div className="dv-about-text">
        {description === null ? (
          <p className="faint">Loading the description…</p>
        ) : description.trim() ? (
          <Markdown text={description} />
        ) : (
          <p className="faint">No description.</p>
        )}
      </div>
    </div>
  )
}

function Avatar({ name, url }: { name: string; url?: string | null }) {
  return url ? <img className="avatar" src={url} alt="" /> : <span className="avatar fallback">{name.slice(0, 1).toUpperCase()}</span>
}

/** Who approved or asked for changes, who is still asked to review, and the approval checks and AI reviewers, as GitHub's sidebar lists them. */
function Reviewers({ pr }: { pr: PullRequest }) {
  const requested = pr.requestedReviewers ?? []
  const approvals = pr.approvalChecks ?? []
  const bots = pr.botReviews ?? []
  const approved = pr.reviewers.filter((reviewer) => reviewer.state === 'APPROVED').length
  const needed = pr.requiredApprovals > 0 ? `${approved} of ${pr.requiredApprovals} required approval${pr.requiredApprovals === 1 ? '' : 's'}` : null
  const empty = pr.reviewers.length === 0 && requested.length === 0
  return (
    <section className="dv-about-section" aria-label="Reviewers">
      <h3>Reviewers {needed ? <span className="faint">{needed}</span> : null}</h3>
      <ul className="dv-about-rows">
        {pr.reviewers.map((reviewer) => {
          const ok = reviewer.state === 'APPROVED'
          return (
            <li key={reviewer.login}>
              <Avatar name={reviewer.login} url={reviewer.avatarUrl} />
              <span className="dv-about-name">
                {reviewer.login}
                {reviewer.human ? null : <span className="faint"> (bot)</span>}
              </span>
              <span className={ok ? 'ok' : 'bad'}>{ok ? 'Approved' : 'Changes requested'}</span>
              {reviewer.submittedAt ? (
                <span className="faint" title={formatExact(reviewer.submittedAt)}>
                  {formatAgo(reviewer.submittedAt)}
                </span>
              ) : null}
            </li>
          )
        })}
        {requested.map((reviewer) => (
          <li key={reviewer.name}>
            <Avatar name={reviewer.team ? reviewer.name.split('/').pop() || reviewer.name : reviewer.name} url={reviewer.avatarUrl} />
            <span className="dv-about-name">
              {reviewer.name}
              {reviewer.team ? <span className="faint"> (team)</span> : null}
            </span>
            <span className="wait">Awaiting review</span>
          </li>
        ))}
        {empty ? <li className="faint">No reviews yet, and nobody asked.</li> : null}
        {approvals.map((check) => (
          <CheckRow key={check.name} check={check} />
        ))}
        {bots.map((review) => (
          <li key={review.bot}>
            <span className="dv-about-mark">
              <Icon name="botReview" />
            </span>
            <span className="dv-about-name">{review.name}</span>
            <span className={review.flagged ? 'warn' : review.state === 'ran' ? 'ok' : 'wait'}>{botStateLabel(review)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

const PHASE_TEXT = { success: 'Passed', fail: 'Failed', pending: 'Running', missing: 'Not reported', skip: 'Skipped' } as const
const PHASE_TONE = { success: 'ok', fail: 'bad', pending: 'wait', missing: 'bad', skip: 'faint' } as const

function CheckRow({ check }: { check: Check }) {
  const phase = checkPhase(check)
  return (
    <li>
      <span className={`dv-about-mark ${PHASE_TONE[phase]}`}>
        {phase === 'success' ? <Icon name="tick" /> : phase === 'fail' || phase === 'missing' ? <Icon name="cross" /> : <span className="dv-fact-dot" />}
      </span>
      <span className="dv-about-name">
        {check.url ? (
          <a className="external" href={check.url} target="_blank" rel="noreferrer">
            {check.name}
          </a>
        ) : (
          check.name
        )}
        {check.workflowName && check.workflowName !== check.name ? <span className="faint"> {check.workflowName}</span> : null}
      </span>
      <span className={PHASE_TONE[phase]}>
        {PHASE_TEXT[phase]}
        {check.required ? '' : <span className="faint"> · optional</span>}
      </span>
    </li>
  )
}

/** Failing and running checks in full; passed ones folded under a count, as GitHub shows them below a pull request. */
function Checks({ checks }: { checks: Check[] }) {
  const all = selectChecks(checks).sort(compareChecks)
  const passed = all.filter((check) => checkPhase(check) === 'success')
  const open = all.filter((check) => checkPhase(check) !== 'success')
  const failed = all.filter((check) => ['fail', 'missing'].includes(checkPhase(check))).length
  const running = open.length - failed
  const tally = [failed ? `${failed} failed` : '', running ? `${running} running` : '', passed.length ? `${passed.length} passed` : '']
    .filter(Boolean)
    .join(' · ')
  return (
    <section className="dv-about-section" aria-label="Checks">
      <h3>Checks {tally ? <span className="faint">{tally}</span> : null}</h3>
      {all.length === 0 ? <p className="faint">No checks on the latest commit.</p> : null}
      {open.length > 0 ? (
        <ul className="dv-about-rows">
          {open.map((check) => (
            <CheckRow key={check.name} check={check} />
          ))}
        </ul>
      ) : null}
      {passed.length > 0 ? (
        <details className="dv-about-passed">
          <summary>{passed.length === all.length ? `All ${passed.length} passed` : `${passed.length} passed`}</summary>
          <ul className="dv-about-rows">
            {passed.map((check) => (
              <CheckRow key={check.name} check={check} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}
