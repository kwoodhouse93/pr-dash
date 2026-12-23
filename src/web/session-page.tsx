import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { inTerminal, sourceLabel } from '../shared/agent-threads.ts'
import { isStartingSession } from '../shared/agents.ts'
import { formatTokens, tokenParts } from '../shared/tokens.ts'
import { stepsSaid, isTalkProvider, type SessionRef, type Transcript, type TranscriptPart, transcriptParts } from '../shared/transcript.ts'
import type { PullRequest } from '../shared/types.ts'
import { type AgentGroup, type AgentLine, going, statusLabel, timeOf, whenOf } from './agent-lines.ts'
import { dollars, hasStrip, PullChip, Strip, usedBy } from './agent-parts.tsx'
import { api } from './api.ts'
import { CopyReply, SessionLinks, SessionReport, TryAgain, withCode } from './agents.tsx'
import { formatExact } from './format.ts'
import { Icon } from './icons.tsx'
import { LocalImagesContext, Markdown } from './markdown.tsx'
import { useMovingRows } from './motion.tsx'
import { SessionTalk, StopSession } from './session-talk.tsx'
import { type Conversation, useTranscript } from './use-transcript.ts'

/** How near the end of a conversation counts as reading along with it. */
const NEAR_PX = 120

/** One session: what is known of it, its conversation where that can be read, and the other sessions beside it. */
export function SessionPage({
  line: seen,
  listed,
  groups,
  known,
  now,
  onOpen,
  onConnect,
}: {
  line: AgentLine
  /** False once it has left the list, as a T3 Code thread does when it ends. */
  listed: boolean
  groups: AgentGroup[]
  known: Map<string, PullRequest>
  now: number
  onOpen: (key: string | null) => void
  /** Goes to where PR Dash is connected to T3 Code. */
  onConnect: () => void
}) {
  const { item, thread } = seen
  const threadOf = (): SessionRef | null => {
    const { source: provider } = seen
    // Codex is spoken to through its server on the machine it runs on, and only this one's can be reached.
    if (!isTalkProvider(provider) || (provider === 'codex' && !thread?.here)) return null
    if (thread) return { provider, threadId: thread.threadId, environmentId: thread.environmentId }
    return item && !isStartingSession(item.session) ? { provider, threadId: item.session.agentId, environmentId: item.session.environmentId } : null
  }
  const reads = threadOf()
  const conversation = useTranscript(reads, listed && going(seen.status))
  const line = lineNow(seen, listed, conversation.transcript, now)
  // An open Codex session is never over, so it can be stopped only in a turn. Once its terminal has closed nobody would see
  // what it asks to be allowed, so it is sent nothing then.
  const terminal = reads?.provider === 'codex'
  const stops = conversation.transcript?.ended === null && (!terminal || line.status === 'running' || line.status === 'waiting')
  const heading = useRef<HTMLHeadingElement>(null)
  const side = useRef<HTMLElement>(null)
  useMovingRows(side)

  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // A popup or a drawer closes first, and a field is left before the page is.
      if (document.querySelector('.popover, .drawer-back, dialog[open]') || (event.target as HTMLElement).closest?.('input, textarea, select')) return
      onOpen(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="session-desk">
      <nav ref={side} className="session-side" aria-label="Sessions">
        {groups.flatMap((group) => [
          <h3 key={`group:${group.id}`} data-flip={`group:${group.id}`}>
            {group.title}
          </h3>,
          ...group.lines.map((other) => (
            <button
              key={other.id}
              type="button"
              data-flip={other.id}
              data-group={group.id}
              aria-current={other.key === seen.key || undefined}
              onClick={() => onOpen(other.key)}
            >
              <i className={`agent-dot ${other.status}`} aria-hidden="true" />
              <span>{other.title}</span>
              <em>{whenOf(other, now)}</em>
            </button>
          )),
        ])}
      </nav>
      <article className="session-main">
        <div className="session-top">
          <header className="session-head">
            <button type="button" className="session-back" aria-label="All sessions" title="All sessions (Esc)" onClick={() => onOpen(null)}>
              <Icon name="back" />
            </button>
            <i className={`agent-dot ${line.status}`} aria-hidden="true" />
            <h2 ref={heading} tabIndex={-1}>
              {line.title}
            </h2>
            {line.pulls.map((pull) => (
              <PullChip key={`${pull.repo}#${pull.number}`} pull={pull} known={known} />
            ))}
            <div className="agent-links">
              {reads && stops ? <StopSession thread={reads} onSent={conversation.refresh} /> : null}
              {item ? <TryAgain item={item} /> : null}
              {item ? <SessionLinks session={item.session} /> : null}
              {item ? <CopyReply session={item.session} /> : null}
              {!item && thread && !inTerminal(thread.provider) ? (
                <SessionLinks
                  session={{ provider: thread.provider, agentId: thread.threadId, environmentId: thread.environmentId, url: thread.url, status: 'running' }}
                />
              ) : null}
            </div>
          </header>
          <Facts line={line} now={now} />
        </div>
        <Body line={line} thread={reads} writes={!terminal || (listed && going(line.status))} conversation={conversation} onConnect={onConnect} />
      </article>
    </div>
  )
}

/**
 * The session as its conversation has it, which is read more often than the list. That is also what says how it ended.
 */
function lineNow(line: AgentLine, listed: boolean, transcript: Transcript | null, now: number): AgentLine {
  if (transcript?.asks) return { ...line, status: 'waiting' }
  // A message has started it again, and the list has yet to say so.
  if (transcript?.ended === null && !going(line.status)) {
    return { ...line, status: transcript.waiting ? 'paused' : 'running', says: transcript.waiting ? 'Between turns' : 'Working', endedAt: null }
  }
  if (transcript?.ended === null && !transcript.waiting && (!listed || line.status === 'waiting')) return { ...line, status: 'running', says: 'Working' }
  if (listed && !(transcript?.ended && going(line.status))) return line
  return { ...line, status: transcript?.ended ?? 'finished', endedAt: line.endedAt ?? line.spans.at(-1)?.to ?? now }
}

function Facts({ line, now }: { line: AgentLine; now: number }) {
  const { tokens, costUsd, item } = line
  const parts = tokens ? tokenParts(tokens) : null
  const time = timeOf(line, now)
  const branch = item?.session.branch ?? line.branch
  const facts: [string, ReactNode, string?][] = [
    ['State', statusLabel(line.status)],
    ['Time', time.sub ? `${time.main} ${time.sub}` : time.main, `Started ${formatExact(new Date(line.startedAt).toISOString())}`],
    ['Where', line.place ?? '–'],
    ['Runs in', sourceLabel(line.source)],
  ]
  if (parts) {
    facts.push([
      'Tokens',
      usedBy(line),
      `${formatTokens(parts.read)} read, ${formatTokens(parts.cached)} from the cache, ${formatTokens(parts.written)} written`,
    ])
    if (parts.models.length > 0) facts.push([parts.models.length > 1 ? 'Models' : 'Model', parts.models.join(', ')])
  }
  if (costUsd !== null) facts.push(['Cost', dollars(costUsd)])
  if (branch) facts.push(['Branch', <code key="branch">{branch}</code>])
  if (hasStrip(line.spans, now)) facts.push(['Last 2 hours', <Strip key="strip" spans={line.spans} now={now} />])
  return (
    <dl className="session-facts">
      {facts.map(([name, value, title]) => (
        <div key={name} title={title}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Body({
  line,
  thread: reads,
  writes,
  conversation,
  onConnect,
}: {
  line: AgentLine
  thread: SessionRef | null
  /** Whether it can be sent a message. */
  writes: boolean
  conversation: Conversation
  onConnect: () => void
}) {
  const { item, thread, source } = line
  const { transcript, error } = conversation
  if (transcript && reads) {
    return (
      <>
        {/* Another machine's files are not here to show. */}
        <LocalImagesContext.Provider value={reads.provider === 't3' && !reads.environmentId ? (src) => api.sessionImage(reads, src) : null}>
          <Log line={line} transcript={transcript} conversation={conversation} />
        </LocalImagesContext.Provider>
        {writes ? <SessionTalk thread={reads} asks={transcript.asks} onSent={conversation.refresh} onConnect={onConnect} /> : null}
      </>
    )
  }
  if (reads && !error) return <p className="session-note">Reading the conversation…</p>
  return (
    <div className="session-log">
      {error ? <p className="session-note session-error">{error}</p> : null}
      {item ? (
        <SessionReport item={item} waiting={line.status === 'waiting'} />
      ) : (
        <>
          {thread?.activity?.note ? <p>{thread.activity.note}</p> : null}
          {error ? null : (
            <p className="session-note">
              {inTerminal(source)
                ? `This conversation is in its terminal${line.place ? ` on ${line.place}` : ''}.`
                : `This conversation is in ${sourceLabel(source)}.`}
            </p>
          )}
        </>
      )}
    </div>
  )
}

/** The conversation, held at its end while the reader is there. */
function Log({ line, transcript, conversation: { error, readEarlier } }: { line: AgentLine; transcript: Transcript; conversation: Conversation }) {
  const log = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  /** The first entry and the height when last drawn, to hold the place when earlier ones are put above. */
  const drawn = useRef<{ first: string | undefined; height: number } | null>(null)
  const { items } = transcript

  useEffect(() => {
    const scroller = log.current?.closest('.scroll')
    if (!scroller) return
    const onScroll = () => {
      atEnd.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_PX
    }
    // An image takes up its room only once it has loaded.
    const onLoad = () => {
      if (atEnd.current) scroller.scrollTop = scroller.scrollHeight
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('load', onLoad, true)
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('load', onLoad, true)
    }
  }, [])

  useLayoutEffect(() => {
    const scroller = log.current?.closest('.scroll')
    if (!scroller) return
    const before = drawn.current
    const first = items[0]?.id
    if (before && before.first !== first && !atEnd.current) scroller.scrollTop += scroller.scrollHeight - before.height
    else if (!before || atEnd.current) scroller.scrollTop = scroller.scrollHeight
    drawn.current = { first, height: scroller.scrollHeight }
  }, [items, line.says, transcript.asks])

  const parts = transcriptParts(items)
  return (
    <div className="session-log" ref={log}>
      {transcript.earlier !== null ? (
        <button
          type="button"
          className="ghost session-earlier"
          disabled={!readEarlier}
          onClick={() => {
            // Reading back is not reading along, even where the whole conversation fits on the page.
            atEnd.current = false
            readEarlier?.()
          }}
        >
          {readEarlier ? 'Show earlier' : 'Reading…'}
        </button>
      ) : null}
      {parts.map((part) => (
        <Part key={part.id} part={part} />
      ))}
      {line.status === 'running' || line.status === 'creating' ? (
        <p className="agent-doing" aria-live="polite">
          <i aria-hidden="true" />
          <span>{withCode(line.says)}</span>
        </p>
      ) : null}
      {line.status === 'waiting' && !transcript.asks ? <p className="session-asks">{withCode(line.says)}</p> : null}
      {error ? <p className="session-note session-error">{error}</p> : null}
    </div>
  )
}

function Part({ part }: { part: TranscriptPart }) {
  if (part.type === 'steps') {
    if (part.steps.length === 1) return <p className="session-step">{withCode(part.steps[0]!.text)}</p>
    return (
      <details className="session-steps">
        <summary>{stepsSaid(part.steps)}</summary>
        {part.steps.map((step) => (
          <p key={step.id} className="session-step">
            {withCode(step.text)}
          </p>
        ))}
      </details>
    )
  }
  return (
    <div className={part.type === 'user' ? 'session-said' : 'session-reply'}>
      <Markdown text={part.text} />
      {part.cut ? <p className="session-note">The rest is too long to show here.</p> : null}
    </div>
  )
}
