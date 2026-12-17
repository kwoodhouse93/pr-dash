import { useState } from 'react'
import type { SyncStatus } from './api.ts'
import { InfoTip } from './info-tip.tsx'
import { RepoIcon } from './repo-mark.tsx'

/** A check whose name reads like a review, worth suggesting as an approval check. */
const LOOKS_LIKE_APPROVAL = /review|approv/i

/**
 * Picks, for each repository, the required checks that stand for an approval. Those show as review rather
 * than CI, and Merge without approval may merge past them.
 */
export function ApprovalChecksPanel({
  repos,
  rules,
  approvalChecks,
  onChange,
}: {
  repos: string[]
  rules: SyncStatus['rules']
  approvalChecks: Record<string, string[]>
  onChange: (repo: string, checks: string[]) => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const required = new Map(rules.map((rule) => [rule.repo, rule.checks ?? []]))

  const save = async (repo: string, checks: string[]) => {
    setBusy(repo)
    setError(null)
    try {
      await onChange(repo, checks)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the approval checks')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>
          Approval checks
          <InfoTip about="approval checks">
            Pick the required checks that stand for an approval. They show as review, not CI, and Merge without approval may merge past them. Every other
            required check still has to pass.
          </InfoTip>
        </h2>
      </header>
      {error ? <p className="panel-row repo-error">{error}</p> : null}
      <ul aria-label="Approval checks by repository">
        {[...repos]
          .sort((a, b) => a.localeCompare(b))
          .map((repo) => {
            const marked = approvalChecks[repo] ?? []
            const names = [...new Set([...(required.get(repo) ?? []), ...marked])].sort((a, b) => a.localeCompare(b))
            const suggested = marked.length === 0 ? names.find((name) => LOOKS_LIKE_APPROVAL.test(name)) : undefined
            return (
              <li key={repo} className="panel-row approval-repo">
                <div className="approval-repo-head">
                  <RepoIcon repo={repo} />
                  <span className="repo-name">{repo}</span>
                  <span className="repo-meta">
                    {required.has(repo)
                      ? `${required.get(repo)!.length} required ${required.get(repo)!.length === 1 ? 'check' : 'checks'}`
                      : 'rules not read yet'}
                  </span>
                </div>
                {names.length > 0 ? (
                  <div className="approval-checks" role="group" aria-label={`Approval checks for ${repo}`}>
                    {names.map((name) => {
                      const on = marked.includes(name)
                      return (
                        <button
                          key={name}
                          type="button"
                          className="chip"
                          aria-pressed={on}
                          disabled={busy === repo}
                          onClick={() => void save(repo, on ? marked.filter((item) => item !== name) : [...marked, name])}
                        >
                          {name}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="panel-note approval-note">No required checks.</p>
                )}
                {suggested ? (
                  <p className="panel-note approval-note">
                    “{suggested}” looks like an approval.{' '}
                    <button type="button" className="text-btn" disabled={busy === repo} onClick={() => void save(repo, [suggested])}>
                      Mark it
                    </button>
                  </p>
                ) : null}
              </li>
            )
          })}
      </ul>
    </section>
  )
}
