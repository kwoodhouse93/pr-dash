import { type FormEvent, useRef, useState } from 'react'
import { type Asked, answersOf, type Pick, type Question, T3_ACCESS } from '../shared/transcript.ts'
import { api } from './api.ts'
import { ReplyForm } from './feedback.tsx'
import { Markdown } from './markdown.tsx'
import { toastError } from './toasts.tsx'

/** How long a stop is given before it can be asked for again. */
const STOPPING_MS = 15_000

export type TalkThread = { threadId: string; environmentId: string | null }

type Problem = { message: string /** PR Dash's sign-in allows too little, which connecting again can change. */; access: boolean }

const problemOf = (caught: unknown): Problem => ({
  message: caught instanceof Error ? caught.message : 'Could not send it',
  access: (caught as { body?: { code?: unknown } } | null)?.body?.code === T3_ACCESS,
})

/** What a session asks, or a box to write to it. What was being written stays while a question is up. */
export function SessionTalk({ thread, asks, onSent, onConnect }: { thread: TalkThread; asks: Asked | null; onSent: () => void; onConnect: () => void }) {
  return (
    <div className="session-talk">
      {asks ? <Questions key={asks.requestId} thread={thread} asks={asks} onSent={onSent} onConnect={onConnect} /> : null}
      <div hidden={asks !== null}>
        <Message thread={thread} onSent={onSent} onConnect={onConnect} />
      </div>
    </div>
  )
}

/** Stops the session. It stays pressed until the conversation says the session has stopped, which takes the button away. */
export function StopSession({ thread, onSent }: { thread: TalkThread; onSent: () => void }) {
  const [stopping, setStopping] = useState(false)
  async function stop() {
    setStopping(true)
    try {
      await api.stopSession(thread.threadId, thread.environmentId)
      onSent()
      // An agent can take a moment to stop. One that has not by then can be told again.
      window.setTimeout(() => setStopping(false), STOPPING_MS)
    } catch (caught) {
      setStopping(false)
      toastError(problemOf(caught).message, { heading: 'Could not stop the session' })
    }
  }
  return (
    <button type="button" disabled={stopping} onClick={() => void stop()}>
      {stopping ? 'Stopping…' : 'Stop'}
    </button>
  )
}

function Message({ thread, onSent, onConnect }: { thread: TalkThread; onSent: () => void; onConnect: () => void }) {
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  // Trying the same words again after a failure must not send them twice, as the first try may have arrived.
  const tried = useRef<{ text: string; id: string } | null>(null)
  async function send(text: string): Promise<false | undefined> {
    if (tried.current?.text !== text) tried.current = { text, id: crypto.randomUUID() }
    setPending(true)
    setProblem(null)
    try {
      await api.messageSession(thread.threadId, thread.environmentId, text, tried.current.id)
      tried.current = null
      onSent()
      return undefined
    } catch (caught) {
      setProblem(problemOf(caught))
      return false
    } finally {
      setPending(false)
    }
  }
  return (
    <ReplyForm
      shut
      words={{ label: 'Message', shut: 'Message this session…', open: 'Write a message. Markdown is supported.', send: 'Send', sending: 'Sending' }}
      pending={pending}
      disabled={pending}
      error={problem?.message ?? null}
      onSubmit={send}
      extra={problem?.access ? <ConnectAgain onConnect={onConnect} /> : null}
    />
  )
}

function ConnectAgain({ onConnect }: { onConnect: () => void }) {
  return (
    <button type="button" className="ghost" onClick={onConnect}>
      Open Settings
    </button>
  )
}

const NONE: Pick = { values: [], text: '' }

function Questions({ thread, asks, onSent, onConnect }: { thread: TalkThread; asks: Asked; onSent: () => void; onConnect: () => void }) {
  const [picks, setPicks] = useState<Record<string, Pick>>({})
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const answers = answersOf(asks.questions, picks)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!answers || sending) return
    setSending(true)
    setProblem(null)
    try {
      await api.answerSession(thread.threadId, thread.environmentId, asks.requestId, answers)
      // It stays shut until the next read takes the question away, so it cannot be answered twice.
      onSent()
    } catch (caught) {
      setProblem(problemOf(caught))
      setSending(false)
    }
  }
  return (
    <form className="session-asks" onSubmit={(event) => void submit(event)}>
      {asks.questions.map((question) => (
        <Choice
          key={question.id}
          question={question}
          pick={picks[question.id] ?? NONE}
          disabled={sending}
          onPick={(pick) => setPicks((current) => ({ ...current, [question.id]: pick }))}
        />
      ))}
      {problem ? <p className="launch-error">{problem.message}</p> : null}
      <div className="thread-actions">
        <button type="submit" className="primary" disabled={!answers || sending}>
          {sending ? 'Answering' : 'Answer'}
        </button>
        {problem?.access ? <ConnectAgain onConnect={onConnect} /> : null}
      </div>
    </form>
  )
}

function Choice({ question, pick, disabled, onPick }: { question: Question; pick: Pick; disabled: boolean; onPick: (pick: Pick) => void }) {
  const { id, options, multiSelect = false } = question
  const toggle = (value: string) => {
    if (!multiSelect) return onPick({ values: [value], text: '' })
    onPick({ values: pick.values.includes(value) ? pick.values.filter((other) => other !== value) : [...pick.values, value], text: '' })
  }
  return (
    <fieldset disabled={disabled}>
      <legend>
        <Markdown text={question.question} />
      </legend>
      {options.map(({ label, description, value = label }) => (
        <label key={value} className="session-option">
          <input type={multiSelect ? 'checkbox' : 'radio'} name={id} checked={pick.values.includes(value)} onChange={() => toggle(value)} />
          <span>
            {label}
            {description && description !== label ? <small>{description}</small> : null}
          </span>
        </label>
      ))}
      {question.allowCustomAnswer !== false ? (
        <input
          type="text"
          className="session-own"
          aria-label={`Your own answer to: ${question.question}`}
          placeholder={options.length > 0 ? 'Or write your own answer' : 'Write an answer'}
          value={pick.text}
          onChange={(event) => onPick({ values: [], text: event.target.value })}
        />
      ) : null}
    </fieldset>
  )
}
