import { failingChecks } from '../../shared/agents.ts'
import { ciLabel } from '../../shared/ci.ts'
import type { PullRequest } from '../../shared/types.ts'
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
      <div className="dv-about-text">
        {description === null ? (
          <p className="faint">Loading the description…</p>
        ) : description.trim() ? (
          <Markdown className="md" text={description} />
        ) : (
          <p className="faint">No description.</p>
        )}
      </div>
    </div>
  )
}
