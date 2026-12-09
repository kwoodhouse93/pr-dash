import { approvalNeedLabel, approvalsNeeded } from '../shared/approval.ts'
import type { PullRequest } from '../shared/types.ts'
import { Icon } from './icons.tsx'

/** Says when a repository's approval check failed, so a person still has to review. On a stack, counts the pull requests that need it. */
export function ApprovalNeeded({ prs, className = 'pill approval-needed' }: { prs: PullRequest[]; className?: string }) {
  const needing = prs.filter((pr) => approvalsNeeded(pr).length > 0)
  if (needing.length === 0) return null
  const checks = needing.flatMap(approvalsNeeded)
  const label = approvalNeedLabel(checks)
  const stack = prs.length > 1
  const title = stack
    ? `${label}: ${needing.map((pr) => `#${pr.number}`).join(', ')}`
    : `${checks.map((check) => check.name).join(', ')} failed, so a person still has to review`
  return (
    <span className={className} title={title}>
      <Icon name="person" />
      {label}
      {stack ? ` (${needing.length})` : ''}
    </span>
  )
}
