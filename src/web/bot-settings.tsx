import { useState } from 'react'
import { BOT_READS, botKind, botOn, botOnByDefault, OTHER_BOTS, REVIEW_BOTS, type ReviewBot, type ReviewBotId } from '../shared/bots.ts'
import type { BotSettings, RepoBots } from '../shared/types.ts'
import { Icon } from './icons.tsx'
import { InfoTip } from './info-tip.tsx'
import { CloseButton } from './menus.tsx'
import { Fold } from './motion.tsx'

/** Where requests for a new bot, and reports that one is read wrong, are filed. It is public. */
export const SUPPORT_REPO = 'kwoodhouse93/pr-dash'

/** A prefilled new issue on GitHub. The person posting it sees and edits it first. */
export function supportIssueUrl(title: string, body: string): string {
  const params = new URLSearchParams({ title, body })
  return `https://github.com/${SUPPORT_REPO}/issues/new?${params.toString()}`
}

export type BotRequest =
  | { kind: 'support'; login: string; reviewer: boolean; seenOn: number; listed: number }
  | { kind: 'problem'; bot: ReviewBot; counts: { seen: number; limited: number; flagged: number; listed: number } }

const PROBLEMS = ['Flagged, but it ran', 'Not flagged, but it failed', 'Something else'] as const

/** What goes in the issue without the person typing it. Never a repository, a title or a link. */
function knownFacts(request: BotRequest): string {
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

function issueFor(request: BotRequest, choice: string, login: string, text: string): { title: string; body: string } {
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

export function SupportDialog({ request, onClose }: { request: BotRequest; onClose: () => void }) {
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

/** What a bot reviewer is, for the (i) beside its name. */
export const BOT_REVIEWERS_ABOUT =
  'Pick the review bots you rely on in this repository. The Review column flags a pull request when one of them was rate limited, failed, or has not run on the latest push. Counts are of the listed pull requests that are ready and were opened by a person.'

/** A request to support a bot the dashboard cannot read, with how often it posted across every repository. */
export function supportRequest(botsSeen: RepoBots[], login: string): BotRequest {
  const seenOn = botsSeen.reduce((sum, repo) => sum + (repo.logins.find((item) => item.login === login)?.count ?? 0), 0)
  return { kind: 'support', login, reviewer: true, seenOn, listed: botsSeen.reduce((sum, repo) => sum + repo.total, 0) }
}

/** How many review bots are on in a repository, and how many bots seen there the dashboard cannot read. */
export function repoBotCounts(repo: string, seen: RepoBots | undefined, botSettings: BotSettings): { on: number; unknown: number } {
  return {
    on: REVIEW_BOTS.filter((bot) => botSettings[repo]?.[bot.id] ?? botOn(bot, seen, botSettings)).length,
    unknown: (seen?.logins ?? []).filter((item) => botKind(item.login).kind === 'unknown').length,
  }
}

/**
 * Picks the review bots whose reviews matter in one repository. The Review column flags a pull request
 * when one of them was rate limited, failed, or has not run on the latest push.
 */
export function RepoBotReviewers({
  repo,
  seen,
  botSettings,
  onChange,
  onRequest,
}: {
  repo: string
  /** The bots that posted in this repository, or undefined when none has. */
  seen: RepoBots | undefined
  botSettings: BotSettings
  onChange: (repo: string, bot: string, enabled: boolean | null) => Promise<void>
  /** Opens the form that asks for a bot to be supported. An empty login is a bot not seen here. */
  onRequest: (login: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const shown = REVIEW_BOTS.filter((bot) => seen?.reviewers.some((item) => item.bot === bot.id) || botSettings[repo]?.[bot.id] !== undefined)
  const addable = REVIEW_BOTS.filter((bot) => !shown.includes(bot))
  const strangers = (seen?.logins ?? []).filter((item) => botKind(item.login).kind === 'unknown')

  const save = async (bot: ReviewBot, on: boolean) => {
    const count = seen?.reviewers.find((item) => item.bot === bot.id)
    const fallback = count ? botOnByDefault(bot, { seen: count.seen, total: seen?.total ?? 0 }) : false
    setBusy(true)
    setError(null)
    try {
      await onChange(repo, bot.id, on === fallback ? null : on)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the bot reviewers')
    } finally {
      setBusy(false)
      setAdding(false)
    }
  }

  return (
    <>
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
              disabled={busy}
              onClick={() => void save(bot, !on)}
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
            onClick={() => onRequest(item.login)}
          >
            {item.login}
            <span className="chip-count">unknown · request support</span>
          </button>
        ))}
        <button type="button" className="chip bot-chip add" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          + Add a reviewer
        </button>
      </div>
      {adding ? (
        <div className="bot-add" role="menu" aria-label={`Add a reviewer to ${repo}`}>
          {addable.map((bot) => (
            <button key={bot.id} type="button" role="menuitem" disabled={busy} onClick={() => void save(bot, true)}>
              {bot.name}
              <span className="panel-note">not seen here</span>
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setAdding(false)
              onRequest('')
            }}
          >
            Request support for another bot
            <span className="panel-note">GitHub</span>
          </button>
        </div>
      ) : null}
      {error ? <p className="repo-error">{error}</p> : null}
    </>
  )
}

/** Every bot seen across the repositories: the reviewers, the ones that are not, and the ones the dashboard cannot read. */
/** Every bot seen on the listed pull requests, in a card of its own: which are reviewers, which are not, and which are not known. */
export function BotCatalog({ botsSeen }: { botsSeen: RepoBots[] }) {
  const [request, setRequest] = useState<BotRequest | null>(null)
  const onRequest = setRequest
  const logins = new Map<string, number>()
  for (const repo of botsSeen) {
    for (const item of repo.logins) logins.set(item.login, (logins.get(item.login) ?? 0) + item.count)
  }
  const seenReviewers = REVIEW_BOTS.filter((bot) => botsSeen.some((repo) => repo.reviewers.some((item) => item.bot === bot.id)))
  const others = OTHER_BOTS.filter((bot) => bot.logins.some((login) => logins.has(login)))
  const unknown = [...logins].filter(([login]) => botKind(login).kind === 'unknown')
  const support = (login: string) => onRequest(supportRequest(botsSeen, login))
  const reviewers = seenReviewers.length > 0 ? seenReviewers : REVIEW_BOTS
  const [open, setOpen] = useState(false)
  const row = (key: string, name: string, login: string | null, about: string, action: string, onAction: () => void) => (
    <li key={key}>
      <span className="bot-name">{name}</span>
      {login ? <span className="bot-login">{login}</span> : null}
      <InfoTip about={name}>{about}</InfoTip>
      <button type="button" className="text-btn" onClick={onAction}>
        {action}
      </button>
    </li>
  )
  return (
    <section className="panel bot-catalog" data-open={open ? '' : undefined}>
      <h2 className="bot-catalog-heading">
        <button type="button" className="panel-head bot-catalog-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="bot-catalog-title">Every bot seen</span>
          <span className="panel-note">
            {[
              `${reviewers.length} ${reviewers.length === 1 ? 'reviewer' : 'reviewers'}`,
              others.length > 0 ? `${others.length} not ${others.length === 1 ? 'a reviewer' : 'reviewers'}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {unknown.length > 0 ? <span className="repo-flag">{unknown.length} unknown</span> : null}
          <Icon name="caret" className="repo-caret" />
        </button>
      </h2>
      <Fold open={open}>
        <h3 className="bot-group">Reviewers</h3>
        <ul>
          {reviewers.map((bot) =>
            row(bot.id, bot.name, bot.logins.join(', '), BOT_READS[bot.id], 'Report a problem', () =>
              onRequest({ kind: 'problem', bot, counts: totals(botsSeen, bot.id) }),
            ),
          )}
        </ul>
        {others.length > 0 ? (
          <>
            <h3 className="bot-group">Not reviewers</h3>
            <ul>
              {others.map((bot) => {
                const seen = bot.logins.filter((login) => logins.has(login))
                return row(bot.name, bot.name, seen.join(', '), `${bot.does}. It can't be picked as a reviewer.`, 'Is this a reviewer?', () =>
                  support(seen[0] ?? bot.logins[0]!),
                )
              })}
            </ul>
          </>
        ) : null}
        {unknown.length > 0 ? (
          <>
            <h3 className="bot-group">Unknown</h3>
            <ul>
              {unknown.map(([login, count]) =>
                row(
                  login,
                  login,
                  null,
                  `Posted on ${count} listed ${count === 1 ? 'pull request' : 'pull requests'}. The dashboard can't read it yet.`,
                  'Request support',
                  () => support(login),
                ),
              )}
            </ul>
          </>
        ) : null}
      </Fold>
      {request ? <SupportDialog request={request} onClose={() => setRequest(null)} /> : null}
    </section>
  )
}
