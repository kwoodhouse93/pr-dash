import { useState } from 'react'
import { BOT_READS, botKind, botOn, botOnByDefault, OTHER_BOTS, REVIEW_BOTS, type ReviewBot, type ReviewBotId } from '../shared/bots.ts'
import type { BotSettings, RepoBots } from '../shared/types.ts'
import { CloseButton } from './menus.tsx'
import { InfoTip } from './info-tip.tsx'
import { RepoIcon } from './repo-mark.tsx'

/** Where requests for a new bot, and reports that one is read wrong, are filed. It is public. */
export const SUPPORT_REPO = 'kwoodhouse93/pr-dash'

/** A prefilled new issue on GitHub. The person posting it sees and edits it first. */
export function supportIssueUrl(title: string, body: string): string {
  const params = new URLSearchParams({ title, body })
  return `https://github.com/${SUPPORT_REPO}/issues/new?${params.toString()}`
}

type Request =
  | { kind: 'support'; login: string; reviewer: boolean; seenOn: number; listed: number }
  | { kind: 'problem'; bot: ReviewBot; counts: { seen: number; limited: number; flagged: number; listed: number } }

const PROBLEMS = ['Flagged, but it ran', 'Not flagged, but it failed', 'Something else'] as const

/** What goes in the issue without the person typing it. Never a repository, a title or a link. */
function knownFacts(request: Request): string {
  if (request.kind === 'support') {
    return [`bot: ${request.login || '(not given)'}`, `posted on: ${request.seenOn} of ${request.listed} listed pull requests`].join('\n')
  }
  const { counts } = request
  return [
    `bot: ${request.bot.id} (${request.bot.logins.join(', ')})`,
    `read as: ${BOT_READS[request.bot.id]}`,
    `on ${counts.listed} listed pull requests: reported on ${counts.seen}, rate limited on ${counts.limited}, flagged on ${counts.flagged}`,
  ].join('\n')
}

function issueFor(request: Request, choice: string, login: string, text: string): { title: string; body: string } {
  const facts = knownFacts(request.kind === 'support' ? { ...request, login } : request)
  const note = 'Filed from the Bot reviewers settings. Repository names, titles and links are left out.'
  if (request.kind === 'support') {
    const reviewer = choice === 'A code reviewer'
    return {
      title: reviewer ? `Support the ${login || 'new'} review bot` : `${login} is not a reviewer`,
      body: `**What it is:** ${choice}\n\n**How it reports a review that ran, failed or was rate limited:**\n\n${text || '_Not given._'}\n\n\`\`\`\n${facts}\n\`\`\`\n\n${note}`,
    }
  }
  return {
    title: `${request.bot.name} is read wrong: ${choice.toLowerCase()}`,
    body: `**What went wrong:** ${choice}\n\n**What the pull request showed:**\n\n${text || '_Not given._'}\n\n\`\`\`\n${facts}\n\`\`\`\n\n${note}`,
  }
}

function SupportDialog({ request, onClose }: { request: Request; onClose: () => void }) {
  const choices = request.kind === 'support' ? (['A code reviewer', 'Not a reviewer'] as const) : PROBLEMS
  const [choice, setChoice] = useState<string>(request.kind === 'support' && !request.reviewer ? 'Not a reviewer' : choices[0])
  const [login, setLogin] = useState(request.kind === 'support' ? request.login : '')
  const [text, setText] = useState('')
  const issue = issueFor(request, choice, login.trim(), text.trim())
  const title =
    request.kind === 'support'
      ? request.login
        ? `Request support for ${request.login}`
        : 'Request support for a bot'
      : `Report a problem with ${request.bot.name}`
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal bot-support" role="dialog" aria-modal="true" aria-labelledby="bot-support-title" onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <h3 id="bot-support-title">{title}</h3>
          <CloseButton onClose={onClose} />
        </header>
        <p>
          {request.kind === 'support'
            ? `This opens a new issue on ${SUPPORT_REPO}, a public repository, for you to check and post.`
            : `For when the Review column is wrong about ${request.bot.name}. This opens a new issue on ${SUPPORT_REPO}, a public repository, for you to check and post.`}
        </p>
        {request.kind === 'support' && !request.login ? (
          <label className="bot-field">
            <span>The bot's GitHub account</span>
            <input value={login} onChange={(event) => setLogin(event.target.value)} placeholder="copilot-pull-request-reviewer" />
          </label>
        ) : null}
        <fieldset className="bot-field">
          <legend>{request.kind === 'support' ? 'What it is' : 'What went wrong'}</legend>
          <div className="segmented" role="group">
            {choices.map((item) => (
              <button key={item} type="button" aria-pressed={choice === item} onClick={() => setChoice(item)}>
                {item}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="bot-field">
          <span>
            {request.kind === 'support'
              ? 'How does it show that a review ran, failed, was skipped or ran out of credits?'
              : 'What did the pull request show? Leave out anything private.'}
          </span>
          <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} />
        </label>
        <div className="bot-field">
          <span>Added for you</span>
          <pre className="bot-facts">{knownFacts(request.kind === 'support' ? { ...request, login: login.trim() } : request)}</pre>
        </div>
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <a className="primary" href={supportIssueUrl(issue.title, issue.body)} target="_blank" rel="noreferrer" onClick={onClose}>
            Open on GitHub
          </a>
        </div>
      </div>
    </div>
  )
}

function seenLabel(seen: RepoBots['reviewers'][number] | undefined, total: number): string {
  if (!seen) return 'not seen here'
  return seen.limited > 0 ? `${seen.seen}/${total} · ${seen.limited} rate limited` : `${seen.seen}/${total}`
}

/** Counts across every repository, for a report about one bot. */
function totals(botsSeen: RepoBots[], bot: ReviewBotId) {
  const counts = { seen: 0, limited: 0, flagged: 0, listed: 0 }
  for (const repo of botsSeen) {
    const seen = repo.reviewers.find((item) => item.bot === bot)
    counts.listed += repo.total
    counts.seen += seen?.seen ?? 0
    counts.limited += seen?.limited ?? 0
    counts.flagged += seen?.flagged ?? 0
  }
  return counts
}

/**
 * Picks, for each repository, the review bots whose reviews matter. The Review column flags a pull request
 * when one of them was rate limited, failed, or has not run on the latest push.
 */
export function BotReviewersPanel({
  repos,
  botsSeen,
  botSettings,
  onChange,
}: {
  repos: string[]
  botsSeen: RepoBots[]
  botSettings: BotSettings
  onChange: (repo: string, bot: string, enabled: boolean | null) => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const [request, setRequest] = useState<Request | null>(null)
  const byRepo = new Map(botsSeen.map((item) => [item.repo, item]))
  const listed = botsSeen.reduce((sum, item) => sum + item.total, 0)
  const logins = new Map<string, number>()
  for (const repo of botsSeen) {
    for (const item of repo.logins) logins.set(item.login, (logins.get(item.login) ?? 0) + item.count)
  }
  const seenReviewers = REVIEW_BOTS.filter((bot) => botsSeen.some((repo) => repo.reviewers.some((item) => item.bot === bot.id)))
  const others = OTHER_BOTS.filter((bot) => bot.logins.some((login) => logins.has(login)))
  const unknown = [...logins].filter(([login]) => botKind(login).kind === 'unknown')

  const save = async (repo: string, bot: ReviewBot, on: boolean) => {
    const seen = byRepo.get(repo)?.reviewers.find((item) => item.bot === bot.id)
    const fallback = seen ? botOnByDefault(bot, { seen: seen.seen, total: byRepo.get(repo)?.total ?? 0 }) : false
    setBusy(repo)
    setError(null)
    try {
      await onChange(repo, bot.id, on === fallback ? null : on)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the bot reviewers')
    } finally {
      setBusy(null)
      setAdding(null)
    }
  }

  const support = (login: string, reviewer: boolean) => setRequest({ kind: 'support', login, reviewer, seenOn: logins.get(login) ?? 0, listed })

  return (
    <section className="panel">
      <header className="panel-head">
        <h2>
          Bot reviewers
          <InfoTip about="bot reviewers">
            Pick the review bots you rely on in each repository. The Review column flags a pull request when one of them was rate limited, failed, or has not
            run on the latest push. Counts are of the listed pull requests that are ready and were opened by a person.
          </InfoTip>
        </h2>
      </header>
      {error ? <p className="panel-row repo-error">{error}</p> : null}
      <ul aria-label="Bot reviewers by repository">
        {[...repos]
          .sort((a, b) => a.localeCompare(b))
          .map((repo) => {
            const seen = byRepo.get(repo)
            const shown = REVIEW_BOTS.filter((bot) => seen?.reviewers.some((item) => item.bot === bot.id) || botSettings[repo]?.[bot.id] !== undefined)
            const addable = REVIEW_BOTS.filter((bot) => !shown.includes(bot))
            const strangers = (seen?.logins ?? []).filter((item) => botKind(item.login).kind === 'unknown')
            return (
              <li key={repo} className="panel-row approval-repo">
                <div className="approval-repo-head">
                  <RepoIcon repo={repo} />
                  <span className="repo-name">{repo}</span>
                  <span className="repo-meta">
                    {seen?.logins.length ? `${seen.logins.length} ${seen.logins.length === 1 ? 'bot' : 'bots'} seen` : 'no bots seen'}
                  </span>
                </div>
                <div className="approval-checks" role="group" aria-label={`Bot reviewers for ${repo}`}>
                  {shown.map((bot) => {
                    const on = botOn(bot, seen, botSettings)
                    const count = seen?.reviewers.find((item) => item.bot === bot.id)
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        className={`chip bot-chip${count?.limited ? ' warn' : ''}`}
                        aria-pressed={on}
                        disabled={busy === repo}
                        onClick={() => void save(repo, bot, !on)}
                      >
                        {bot.name}
                        <span className="chip-count">{seenLabel(count, seen?.total ?? 0)}</span>
                      </button>
                    )
                  })}
                  {strangers.map((item) => (
                    <button
                      key={item.login}
                      type="button"
                      className="chip bot-chip unknown"
                      title="Not a bot the dashboard can read yet"
                      onClick={() => support(item.login, true)}
                    >
                      {item.login}
                      <span className="chip-count">unknown · request support</span>
                    </button>
                  ))}
                  <button type="button" className="chip bot-chip add" aria-expanded={adding === repo} onClick={() => setAdding(adding === repo ? null : repo)}>
                    + Add a reviewer
                  </button>
                </div>
                {adding === repo ? (
                  <div className="bot-add" role="menu" aria-label={`Add a reviewer to ${repo}`}>
                    {addable.map((bot) => (
                      <button key={bot.id} type="button" role="menuitem" disabled={busy === repo} onClick={() => void save(repo, bot, true)}>
                        {bot.name}
                        <span className="panel-note">not seen here</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAdding(null)
                        support('', true)
                      }}
                    >
                      Request support for another bot
                      <span className="panel-note">GitHub</span>
                    </button>
                  </div>
                ) : null}
              </li>
            )
          })}
      </ul>
      <details className="panel-row bot-catalog">
        <summary>Every bot seen</summary>
        <h3>Reviewers</h3>
        <ul>
          {(seenReviewers.length > 0 ? seenReviewers : REVIEW_BOTS).map((bot) => (
            <li key={bot.id}>
              <span>
                {bot.name} <code>{bot.logins.join(', ')}</code>
                <span className="panel-note">{BOT_READS[bot.id]}</span>
              </span>
              <button type="button" className="text-btn" onClick={() => setRequest({ kind: 'problem', bot, counts: totals(botsSeen, bot.id) })}>
                Report a problem
              </button>
            </li>
          ))}
        </ul>
        {others.length > 0 ? (
          <>
            <h3>Not reviewers</h3>
            <ul>
              {others.map((bot) => (
                <li key={bot.name}>
                  <span>
                    {bot.name} <code>{bot.logins.filter((login) => logins.has(login)).join(', ')}</code>
                    <span className="panel-note">{bot.does}. It can't be picked as a reviewer.</span>
                  </span>
                  <button type="button" className="text-btn" onClick={() => support(bot.logins.find((login) => logins.has(login)) ?? bot.logins[0]!, true)}>
                    Is this a reviewer?
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {unknown.length > 0 ? (
          <>
            <h3>Unknown</h3>
            <ul>
              {unknown.map(([login, count]) => (
                <li key={login}>
                  <span>
                    <code>{login}</code>
                    <span className="panel-note">
                      Posted on {count} listed {count === 1 ? 'pull request' : 'pull requests'}. The dashboard can't read it yet.
                    </span>
                  </span>
                  <button type="button" className="text-btn" onClick={() => support(login, true)}>
                    Request support
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </details>
      {request ? <SupportDialog request={request} onClose={() => setRequest(null)} /> : null}
    </section>
  )
}
