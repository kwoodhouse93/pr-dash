import { useState } from 'react'

/** A check whose name reads like a review, worth suggesting as an approval check. */
const LOOKS_LIKE_APPROVAL = /review|approv/i

/** What an approval check is, for the (i) beside its name. */
export const APPROVAL_CHECKS_ABOUT =
  'Pick the required checks that stand for an approval. They show as review, not CI, and Merge without approval may merge past them. Every other required check still has to pass.'

/**
 * Picks the required checks that stand for an approval in one repository. Those show as review rather than CI,
 * and Merge without approval may merge past them. `required` is null until the repository's rules have been read.
 */
export function RepoApprovalChecks({
  repo,
  required,
  marked,
  onChange,
}: {
  repo: string
  required: string[] | null
  marked: string[]
  onChange: (repo: string, checks: string[]) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const names = [...new Set([...(required ?? []), ...marked])].sort((a, b) => a.localeCompare(b))
  const suggested = marked.length === 0 ? names.find((name) => LOOKS_LIKE_APPROVAL.test(name)) : undefined

  const save = async (checks: string[]) => {
    setBusy(true)
    setError(null)
    try {
      await onChange(repo, checks)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the approval checks')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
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
                disabled={busy}
                onClick={() => void save(on ? marked.filter((item) => item !== name) : [...marked, name])}
              >
                {name}
              </button>
            )
          })}
        </div>
      ) : (
        <p className="panel-note">{required ? 'No required checks.' : 'Rules not read yet.'}</p>
      )}
      {suggested ? (
        <p className="panel-note">
          “{suggested}” looks like an approval.{' '}
          <button type="button" className="text-btn" disabled={busy} onClick={() => void save([suggested])}>
            Mark it
          </button>
        </p>
      ) : null}
      {error ? <p className="repo-error">{error}</p> : null}
    </>
  )
}
