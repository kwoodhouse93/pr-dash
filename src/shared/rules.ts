import type { TeamReview } from './types.ts'

export type Ruleset = {
  id?: number
  name?: string
  enforcement?: string
  /** Whether the person the token belongs to may merge past this ruleset. */
  current_user_can_bypass?: string
  rules?: {
    type?: string
    parameters?: {
      required_status_checks?: { context?: string }[]
      required_approving_review_count?: number
      dismiss_stale_reviews_on_push?: boolean
      require_last_push_approval?: boolean
      require_code_owner_review?: boolean
      required_reviewers?: { file_patterns?: string[]; minimum_approvals?: number; reviewer?: { id?: number; type?: string } }[]
    }
  }[]
}

export type ReviewPolicy = {
  requiredApprovals: number
  dismissStale: boolean
}

export const RULES_MAX_AGE_MS = 24 * 60 * 60 * 1000

export function rulesFresh(fetchedAt: string | null | undefined, now: number, maxAge = RULES_MAX_AGE_MS): boolean {
  if (!fetchedAt) return false
  const at = Date.parse(fetchedAt)
  return !Number.isNaN(at) && now < at + maxAge
}

export function requiredCheckNames(rulesets: Ruleset[]): string[] {
  const names = new Set<string>()
  for (const ruleset of rulesets) {
    if (ruleset.enforcement !== 'active') continue
    for (const rule of ruleset.rules ?? []) {
      if (rule.type !== 'required_status_checks') continue
      for (const check of rule.parameters?.required_status_checks ?? []) {
        if (check.context) names.add(check.context)
      }
    }
  }
  return [...names].sort()
}

/** Review rules that apply when a pull request targets the default branch. */
export function reviewPolicy(rulesets: Ruleset[]): ReviewPolicy {
  let requiredApprovals = 0
  let dismissStale = false
  for (const ruleset of rulesets) {
    if (ruleset.enforcement !== 'active') continue
    for (const rule of ruleset.rules ?? []) {
      if (rule.type !== 'pull_request') continue
      const count = rule.parameters?.required_approving_review_count
      if (typeof count === 'number' && count > requiredApprovals) requiredApprovals = count
      if (rule.parameters?.dismiss_stale_reviews_on_push || rule.parameters?.require_last_push_approval) {
        dismissStale = true
      }
    }
  }
  return { requiredApprovals, dismissStale }
}

/** A team whose approval a ruleset requires on pull requests that change matching paths. */
export type PathReview = TeamReview & { patterns: string[] }

export function pathReviews(rulesets: Ruleset[]): PathReview[] {
  const found: PathReview[] = []
  for (const ruleset of rulesets) {
    if (ruleset.enforcement !== 'active') continue
    for (const rule of ruleset.rules ?? []) {
      if (rule.type !== 'pull_request') continue
      for (const required of rule.parameters?.required_reviewers ?? []) {
        const teamId = required.reviewer?.id
        const approvals = required.minimum_approvals ?? 0
        const patterns = required.file_patterns ?? []
        if (required.reviewer?.type !== 'Team' || typeof teamId !== 'number' || approvals < 1 || patterns.length === 0) continue
        found.push({ teamId, approvals, patterns })
      }
    }
  }
  return found
}

/** GitHub's path patterns: `*` stays inside a folder, `**` crosses them, and a leading `!` takes paths back out. */
function pathPattern(pattern: string): RegExp {
  let source = ''
  for (let index = 0; index < pattern.length; ) {
    if (pattern.startsWith('**/', index)) {
      source += '(?:.*/)?'
      index += 3
    } else if (pattern.startsWith('**', index)) {
      source += '.*'
      index += 2
    } else if (pattern[index] === '*') {
      source += '[^/]*'
      index += 1
    } else if (pattern[index] === '?') {
      source += '[^/]'
      index += 1
    } else {
      source += pattern[index]!.replace(/[.+^${}()|[\]\\]/g, '\\$&')
      index += 1
    }
  }
  return new RegExp(`^${source}$`)
}

function touches(patterns: string[], paths: string[]): boolean {
  const include = patterns.filter((pattern) => !pattern.startsWith('!')).map(pathPattern)
  const exclude = patterns.filter((pattern) => pattern.startsWith('!')).map((pattern) => pathPattern(pattern.slice(1)))
  return paths.some((path) => include.some((pattern) => pattern.test(path)) && !exclude.some((pattern) => pattern.test(path)))
}

/** The team reviews a pull request needs for the paths it changes, one for each team at its highest count. */
export function teamReviewsFor(rules: PathReview[], paths: string[]): TeamReview[] {
  const needed = new Map<number, number>()
  for (const rule of rules) {
    if (!touches(rule.patterns, paths)) continue
    needed.set(rule.teamId, Math.max(needed.get(rule.teamId) ?? 0, rule.approvals))
  }
  return [...needed].map(([teamId, approvals]) => ({ teamId, approvals })).sort((a, b) => a.teamId - b.teamId)
}

/** Rules the merge queue checks itself, or that a squash merge of a pull request cannot break. */
const CHECKED_RULES: ReadonlySet<string> = new Set([
  'pull_request',
  'required_status_checks',
  'deletion',
  'non_fast_forward',
  'creation',
  'required_linear_history',
  'copilot_code_review',
])

const CAN_BYPASS: ReadonlySet<string> = new Set(['always', 'pull_requests_only', 'exempt'])

/**
 * Why the viewer cannot merge a pull request that lacks its required review, or null when they can.
 * `waitingApprovals` are the approval checks that have not passed. A ruleset that requires one of them
 * counts as a review rule; one whose approval checks all passed needs no bypass.
 * GitHub skips every rule in a ruleset the viewer bypasses, so a ruleset holding a rule the queue
 * does not check itself refuses the merge.
 */
export function reviewBypassBlock(rulesets: Ruleset[], waitingApprovals: readonly string[] = []): string | null {
  const approvals = new Set(waitingApprovals)
  let reviewRules = 0
  for (const ruleset of rulesets) {
    if (ruleset.enforcement !== 'active') continue
    const label = ruleset.name ? `the ruleset "${ruleset.name}"` : 'a ruleset'
    const allowed = CAN_BYPASS.has(ruleset.current_user_can_bypass ?? '')
    for (const rule of ruleset.rules ?? []) {
      if (allowed && !CHECKED_RULES.has(rule.type ?? '')) {
        return `Merging without approval would also skip a rule this app does not check (${rule.type ?? 'unknown'}, in ${label}).`
      }
      if (rule.type === 'required_status_checks') {
        const approval = (rule.parameters?.required_status_checks ?? []).some((check) => check.context != null && approvals.has(check.context))
        if (!approval) continue
        reviewRules += 1
        if (!allowed) return `You are not allowed to bypass ${label}.`
        continue
      }
      if (rule.type !== 'pull_request') continue
      const needs = rule.parameters
      const review =
        (needs?.required_approving_review_count ?? 0) > 0 || (needs?.required_reviewers?.length ?? 0) > 0 || needs?.require_code_owner_review === true
      if (!review) continue
      reviewRules += 1
      if (!allowed) return `You are not allowed to bypass ${label}.`
    }
  }
  return reviewRules > 0 ? null : 'No ruleset requires a review or an approval check here, so there is nothing to bypass.'
}
