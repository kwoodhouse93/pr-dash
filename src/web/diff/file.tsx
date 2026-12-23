import { createContext, Fragment, memo, type ReactNode, type RefObject, useContext, useMemo, useRef, useState } from 'react'
import {
  anchorLabel,
  changedSpan,
  type DiffAnchor,
  type DiffFile,
  type DiffLine,
  type DiffSide,
  type DraftComment,
  type Gap,
  hunkGaps,
  ignoreWhitespace,
  linePartners,
  onlyWhitespace,
  parsePatch,
  sideLine,
  type SplitRow,
  splitRows,
} from '../../shared/diff.ts'
import type { FeedbackThread } from '../../shared/feedback.ts'
import { ThreadCard } from '../feedback.tsx'
import { formatCount } from '../format.ts'
import { Icon } from '../icons.tsx'
import { Markdown } from '../markdown.tsx'
import { prHref, usePrLinkHost } from '../pr-links.tsx'
import { highlightLine, languageOf, openingState, stateAfter, type ScanState, type Token } from './highlight.ts'
import type { DiffLayout } from './store.ts'
import type { PlacedStep } from '../../shared/tour.ts'
import { StepCard } from './tour.tsx'
import { MarkdownEditor } from '../editor/markdown-editor.tsx'

/**
 * A comment being written: where it goes, the first line clicked for it and the lines picked, by their place in
 * the parsed patch, and the pending comment it changes, if any.
 */
export type Composer = {
  path: string
  side: DiffSide
  origin: number
  from: number
  to: number
  anchor: DiffAnchor
  draftId: string | null
  initial: string
  /** The lines are still being picked by dragging, so the comment box waits for the button to be let go. */
  dragging: boolean
}

/** What the parts of a file call back to. Held in a ref so a file redraws only when what it shows changes. */
export type DiffActions = {
  prKey: string
  prUrl: string
  onLine: (path: string, lines: DiffLine[], index: number, side: DiffSide, extend: boolean, drag: boolean) => void
  onDragOver: (path: string, lines: DiffLine[], index: number, side: DiffSide) => void
  onEdit: (path: string, lines: DiffLine[], draft: DraftComment) => void
  onDelete: (id: string) => void
  onCancel: () => void
  /** What has been typed so far in the comment box. */
  onTyped: (text: string) => void
  onSave: (text: string) => void
  onCommentNow: (text: string) => Promise<void>
  onReply: (threadId: string, body: string) => Promise<void>
  onResolve: (threadId: string, resolved: boolean) => Promise<void>
  onToggle: (path: string) => void
  onViewed: (file: DiffFile, viewed: boolean) => void
  /** How many steps the tour has. */
  tourLength: number
  /** Goes to the tour step `by` steps from this one: 0 for this one. */
  onStep: (id: string, by: -1 | 0 | 1) => void
  /** Starts a comment on a step's lines. */
  onStepComment: (path: string, lines: DiffLine[], step: PlacedStep) => void
  /** The file's lines at the head commit, for the unchanged lines the diff leaves out. */
  fileText: (path: string) => Promise<string[]>
}

export const DiffActionsContext = createContext<RefObject<DiffActions> | null>(null)

function useActions(): DiffActions {
  const ref = useContext(DiffActionsContext)
  if (!ref) throw new Error('A file was drawn outside the review page.')
  return ref.current
}

/** Past this many lines a file waits to be opened, so a pull request with a huge generated file still draws quickly. */
export const LARGE_FILE_LINES = 600

const STATUS_LABEL: Partial<Record<DiffFile['status'], string>> = { added: 'Created', removed: 'Deleted', renamed: 'Renamed', copied: 'Copied' }

type Model = { lines: DiffLine[]; rows: SplitRow[]; tokens: Token[][]; spans: Map<number, [number, number]> }

/** Colours each line. An unchanged line is read on both sides so a comment opened on one side closes on it too. */
function tokenize(lines: DiffLine[], path: string): Token[][] {
  const language = languageOf(path)
  let left: ScanState = null
  let right: ScanState = null
  return lines.map((line, index) => {
    if (line.kind === 'hunk') {
      const end = lines.findIndex((next, at) => at > index && next.kind === 'hunk')
      const hunk = lines.slice(index + 1, end < 0 ? undefined : end)
      const side = (skip: DiffLine['kind']) => hunk.filter((next) => next.kind !== skip).map((next) => next.text)
      left = openingState(side('add'), language)
      right = openingState(side('del'), language)
      return []
    }
    if (line.kind === 'del') {
      const read = highlightLine(line.text, language, left)
      left = read.state
      return read.tokens
    }
    const read = highlightLine(line.text, language, right)
    right = read.state
    if (line.kind === 'ctx') left = highlightLine(line.text, language, left).state
    return read.tokens
  })
}

function buildModel(file: DiffFile, whitespace: boolean): Model | null {
  if (!file.patch) return null
  const parsed = parsePatch(file.patch)
  const lines = whitespace ? parsed : ignoreWhitespace(parsed)
  const rows = splitRows(lines)
  const spans = new Map<number, [number, number]>()
  for (const [from, to] of linePartners(rows)) {
    const before = lines[from]
    const after = lines[to]
    if (before?.kind !== 'del' || after?.kind !== 'add') continue
    const span = changedSpan(before.text, after.text)
    if (!span) continue
    spans.set(from, span.before)
    spans.set(to, span.after)
  }
  return { lines, rows, tokens: tokenize(lines, file.path), spans }
}

export function patchLines(file: DiffFile): number {
  return file.patch ? file.patch.split('\n').length : 0
}

type FileDiffProps = {
  file: DiffFile
  layout: DiffLayout
  /** Show changes that only touch whitespace; off folds them into unchanged lines. */
  whitespace: boolean
  open: boolean
  viewed: boolean
  threads: FeedbackThread[]
  drafts: DraftComment[]
  composer: Composer | null
  /** What the tour says this file is for. */
  what: string | null
  /** The tour's steps in this file. */
  steps: PlacedStep[]
  /** The tour step being read, when it is in this file. */
  step: string | null
  sectionRef: (node: HTMLElement | null) => void
}

export const FileDiff = memo(function FileDiff({
  file,
  layout,
  whitespace,
  open,
  viewed,
  threads,
  drafts,
  composer,
  what,
  steps,
  step,
  sectionRef,
}: FileDiffProps) {
  const actions = useActions()
  const host = usePrLinkHost()
  const model = useMemo(() => (open ? buildModel(file, whitespace) : null), [open, file, whitespace])
  const slash = file.path.lastIndexOf('/')
  const label = STATUS_LABEL[file.status]
  const language = languageOf(file.path)
  const talk = threads.length + drafts.length
  return (
    <section ref={sectionRef} className={`dv-file${viewed ? ' viewed' : ''}`} aria-label={file.path} data-path={file.path}>
      <header className="dv-file-head" onClick={() => actions.onToggle(file.path)}>
        <button type="button" className="dv-caret" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${file.path}`}>
          <Icon name="caret" />
        </button>
        <span className="dv-path" title={file.path}>
          {slash > 0 ? <span className="dv-dir">{file.path.slice(0, slash + 1)}</span> : null}
          <span className="dv-name">{file.path.slice(slash + 1)}</span>
        </span>
        <span className="dv-stat">
          {file.additions > 0 ? <span className="add">+{formatCount(file.additions)}</span> : null}
          {file.deletions > 0 ? <span className="del">−{formatCount(file.deletions)}</span> : null}
        </span>
        {language ? <span className="dv-lang">{language.name}</span> : null}
        {label ? <span className={`dv-badge ${file.status}`}>{label}</span> : null}
        {file.previousPath && file.previousPath !== file.path ? <span className="dv-from">from {file.previousPath}</span> : null}
        <span className="dv-head-end">
          {talk > 0 ? (
            <span className="dv-talk" title={`${talk} comment${talk === 1 ? '' : 's'} on this file`}>
              <Icon name="chat" />
              {talk}
            </span>
          ) : null}
          <label className="dv-viewed" onClick={(event) => event.stopPropagation()}>
            <input type="checkbox" checked={viewed} onChange={(event) => actions.onViewed(file, event.target.checked)} />
            Viewed
          </label>
        </span>
      </header>
      {what ? <p className="dv-file-what">{what}</p> : null}
      {!open ? null : !model ? (
        <p className="dv-none">
          {file.status === 'renamed' && file.additions + file.deletions === 0
            ? 'Renamed without changes.'
            : 'GitHub does not show this diff here: the file is binary or the diff is too large.'}{' '}
          <a className="external" href={`${prHref(actions.prUrl, host)}/files`} target="_blank" rel="noreferrer">
            Open the files
          </a>
        </p>
      ) : (
        <>
          {!whitespace && onlyWhitespace(model.lines) ? <p className="dv-none">Only whitespace changed in this file.</p> : null}
          <DiffTable file={file} model={model} layout={layout} threads={threads} drafts={drafts} composer={composer} steps={steps} step={step} />
        </>
      )}
      {!open && !viewed && file.patch && patchLines(file) > LARGE_FILE_LINES ? (
        <button type="button" className="dv-load" onClick={() => actions.onToggle(file.path)}>
          Show this diff · {formatCount(patchLines(file))} lines
        </button>
      ) : null}
    </section>
  )
})

function threadSide(thread: FeedbackThread): DiffSide {
  return thread.diffSide ?? 'RIGHT'
}

type Notes = { steps: PlacedStep[]; threads: FeedbackThread[]; drafts: DraftComment[]; composing: boolean }

const NO_NOTES: Notes = { steps: [], threads: [], drafts: [], composing: false }

function DiffTable({
  file,
  model,
  layout,
  threads,
  drafts,
  composer,
  steps,
  step,
}: {
  file: DiffFile
  model: Model
  layout: DiffLayout
  threads: FeedbackThread[]
  drafts: DraftComment[]
  composer: Composer | null
  steps: PlacedStep[]
  step: string | null
}) {
  const { lines, rows, tokens, spans } = model
  const hidden = useHiddenLines(file, lines)
  const reading = steps.find((item) => item.id === step) ?? null
  const notesAt = (index: number, side: DiffSide): Notes => {
    const line = lines[index]
    const number = line ? sideLine(line, side) : null
    if (number === null) return NO_NOTES
    return {
      steps: steps.length ? steps.filter((item) => item.side === side && item.line === number) : steps,
      threads: threads.filter((thread) => threadSide(thread) === side && thread.line === number),
      drafts: drafts.filter((draft) => draft.side === side && draft.line === number && draft.id !== composer?.draftId),
      composing: composer !== null && !composer.dragging && composer.side === side && composer.to === index,
    }
  }
  const picked = (index: number, side: DiffSide) => composer !== null && composer.side === side && index >= composer.from && index <= composer.to
  const toured = (index: number, side: DiffSide) => {
    const number = reading?.side === side && lines[index] ? sideLine(lines[index], side) : null
    return number !== null && reading !== null && number >= (reading.startLine ?? reading.line) && number <= reading.line
  }
  const stack = (notes: Notes) => <NoteStack file={file} lines={lines} notes={notes} composer={composer} step={step} />
  const cell = (index: number, side: DiffSide) => (
    <CodeCells
      key={side}
      file={file}
      lines={lines}
      index={index}
      side={side}
      tokens={tokens[index] ?? []}
      span={spans.get(index) ?? null}
      picked={picked(index, side)}
      toured={toured(index, side)}
    />
  )

  if (layout === 'split') {
    return (
      <table className="dv-table split">
        <colgroup>
          <col className="dv-col-num" />
          <col />
          <col className="dv-col-num" />
          <col />
        </colgroup>
        <tbody>
          {rows.map((row) => {
            if (row.kind === 'hunk') return <GapRows key={`h${row.index}`} hidden={hidden} above={row.index} text={row.text} layout={layout} />
            const left = row.left ? notesAt(row.left.index, 'LEFT') : null
            const right = row.right ? notesAt(row.right.index, 'RIGHT') : null
            const key = `${row.left?.index ?? '-'}:${row.right?.index ?? '-'}`
            return (
              <Fragment key={key}>
                <tr className="dv-row">
                  {row.left ? cell(row.left.index, 'LEFT') : <EmptyCells />}
                  {row.right ? cell(row.right.index, 'RIGHT') : <EmptyCells />}
                </tr>
                {hasNotes(left) || hasNotes(right) ? (
                  <tr className="dv-notes">
                    <td colSpan={2}>{left && hasNotes(left) ? stack(left) : null}</td>
                    <td colSpan={2}>{right && hasNotes(right) ? stack(right) : null}</td>
                  </tr>
                ) : null}
              </Fragment>
            )
          })}
          <GapRows hidden={hidden} above={lines.length} text={null} layout={layout} />
        </tbody>
      </table>
    )
  }

  return (
    <table className="dv-table unified">
      <colgroup>
        <col className="dv-col-num" />
        <col className="dv-col-num" />
        <col />
      </colgroup>
      <tbody>
        {lines.map((line, index) => {
          if (line.kind === 'hunk') return <GapRows key={`h${index}`} hidden={hidden} above={index} text={line.text} layout={layout} />
          const side: DiffSide = line.kind === 'del' ? 'LEFT' : 'RIGHT'
          const here = notesAt(index, side)
          const across = line.kind === 'ctx' ? notesAt(index, 'LEFT') : null
          const notes: Notes = across
            ? {
                steps: [...across.steps, ...here.steps],
                threads: [...across.threads, ...here.threads],
                drafts: [...across.drafts, ...here.drafts],
                composing: here.composing || across.composing,
              }
            : here
          return (
            <Fragment key={index}>
              <tr className="dv-row">
                <td className={`dv-gut dv-${line.kind}`}>
                  <span className="dv-n">{line.oldLine ?? ''}</span>
                </td>
                <CodeCells
                  file={file}
                  lines={lines}
                  index={index}
                  side={side}
                  tokens={tokens[index] ?? []}
                  span={spans.get(index) ?? null}
                  picked={picked(index, side)}
                  toured={toured(index, side)}
                  unified
                />
              </tr>
              {hasNotes(notes) ? (
                <tr className="dv-notes">
                  <td colSpan={3}>{stack(notes)}</td>
                </tr>
              ) : null}
            </Fragment>
          )
        })}
        <GapRows hidden={hidden} above={lines.length} text={null} layout={layout} />
      </tbody>
    </table>
  )
}

function hasNotes(notes: Notes | null): boolean {
  return notes !== null && (notes.steps.length > 0 || notes.threads.length > 0 || notes.drafts.length > 0 || notes.composing)
}

/** Lines shown at a time when unchanged lines are opened up. */
const REVEAL_STEP = 20

type Reveal = { top: number; bottom: number }
type RevealWay = 'down' | 'up' | 'all'

type HiddenLines = {
  gaps: Map<number, Gap>
  reveal: Map<number, Reveal>
  text: string[] | null
  language: ReturnType<typeof languageOf>
  loading: boolean
  error: string | null
  show: (gap: Gap, way: RevealWay) => void
}

/**
 * The unchanged lines between and after hunks, and how many of each run are open. The file is read from the head
 * commit the first time a run is opened. A new or deleted file has none: its diff is the whole file.
 */
function useHiddenLines(file: DiffFile, lines: DiffLine[]): HiddenLines {
  const actions = useActions()
  const [text, setText] = useState<string[] | null>(null)
  const [reveal, setReveal] = useState<Map<number, Reveal>>(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const expandable = file.status !== 'added' && file.status !== 'removed'
  const gaps = useMemo(() => new Map(expandable ? hunkGaps(lines, text?.length ?? null).map((gap) => [gap.above, gap]) : []), [expandable, lines, text])
  const show = (gap: Gap, way: RevealWay) => {
    setLoading(true)
    setError(null)
    actions
      .fileText(file.path)
      .then((read) => {
        setText(read)
        const size = Math.max(0, (gap.end ?? read.length) - gap.start + 1)
        setReveal((current) => {
          const was = current.get(gap.above) ?? { top: 0, bottom: 0 }
          const left = size - was.top - was.bottom
          const next =
            way === 'down'
              ? { ...was, top: was.top + Math.min(REVEAL_STEP, left) }
              : way === 'up'
                ? { ...was, bottom: was.bottom + Math.min(REVEAL_STEP, left) }
                : { ...was, bottom: size - was.top }
          return new Map(current).set(gap.above, next)
        })
      })
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not read the file'))
      .finally(() => setLoading(false))
  }
  return { gaps, reveal, text, language: languageOf(file.path), loading, error, show }
}

/** A hunk's heading, with the unchanged lines above it that have been opened and the buttons that open more. */
function GapRows({ hidden, above, text, layout }: { hidden: HiddenLines; above: number; text: string | null; layout: DiffLayout }) {
  const gap = hidden.gaps.get(above)
  const span = layout === 'split' ? 4 : 3
  if (!gap) return text === null ? null : <HunkRow text={text} span={span} />
  const { top, bottom } = hidden.reveal.get(above) ?? { top: 0, bottom: 0 }
  const end = gap.end ?? hidden.text?.length ?? null
  const remaining = end === null ? null : Math.max(0, end - gap.start + 1 - top - bottom)
  const trailing = text === null
  const shown = (from: number, count: number) =>
    hidden.text ? <ShownLines lines={hidden.text} from={from} count={count} shift={gap.shift} language={hidden.language} layout={layout} /> : null
  const controls =
    remaining === 0 ? null : <Expander remaining={remaining} up={!trailing} down={!gap.first} busy={hidden.loading} onShow={(way) => hidden.show(gap, way)} />
  return (
    <>
      {top > 0 ? shown(gap.start, top) : null}
      {trailing ? (
        controls ? (
          <tr className="dv-hunk dv-hunk-end">
            <td className="dv-expand">{controls}</td>
            <td colSpan={span - 1}>{hidden.error ? <span className="dv-hunk-error">{hidden.error}</span> : null}</td>
          </tr>
        ) : null
      ) : (
        <HunkRow text={text} span={span} controls={controls} error={hidden.error} />
      )}
      {bottom > 0 && end !== null ? shown(end - bottom + 1, bottom) : null}
    </>
  )
}

function Expander({
  remaining,
  up,
  down,
  busy,
  onShow,
}: {
  remaining: number | null
  up: boolean
  down: boolean
  busy: boolean
  onShow: (way: RevealWay) => void
}) {
  if (remaining !== null && remaining <= REVEAL_STEP) {
    return (
      <button
        type="button"
        className="dv-expand-button"
        disabled={busy}
        aria-label={`Show ${remaining} hidden line${remaining === 1 ? '' : 's'}`}
        title="Show all"
        onClick={() => onShow('all')}
      >
        <ExpandArrow way="all" />
      </button>
    )
  }
  return (
    <>
      {down ? (
        <button
          type="button"
          className="dv-expand-button"
          disabled={busy}
          aria-label="Show more lines below the change above"
          title="Expand down"
          onClick={() => onShow('down')}
        >
          <ExpandArrow way="down" />
        </button>
      ) : null}
      {up ? (
        <button
          type="button"
          className="dv-expand-button"
          disabled={busy}
          aria-label="Show more lines above this change"
          title="Expand up"
          onClick={() => onShow('up')}
        >
          <ExpandArrow way="up" />
        </button>
      ) : null}
    </>
  )
}

function ExpandArrow({ way }: { way: RevealWay }) {
  const path = way === 'up' ? 'M4 10l4-4 4 4' : way === 'down' ? 'M4 6l4 4 4-4' : 'M4 6l4-3 4 3M4 10l4 3 4-3'
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Unchanged lines opened from the file. They take no comments: GitHub accepts comments only on lines in the diff. */
function ShownLines({
  lines,
  from,
  count,
  shift,
  language,
  layout,
}: {
  lines: string[]
  from: number
  count: number
  shift: number
  language: ReturnType<typeof languageOf>
  layout: DiffLayout
}) {
  // The whole file is here, so read it from the top to know whether these lines start inside a string or comment.
  let state = useMemo(() => stateAfter(lines.slice(0, from - 1), language), [lines, from, language])
  const rows: ReactNode[] = []
  for (let number = from; number < from + count; number += 1) {
    const text = lines[number - 1] ?? ''
    const read = highlightLine(text, language, state)
    state = read.state
    const old = number - shift
    const code = <CodeCell kind="ctx" text={text} tokens={read.tokens} span={null} picked={false} />
    rows.push(
      layout === 'split' ? (
        <tr key={number} className="dv-row dv-shown">
          <NumberCell number={old} />
          {code}
          <NumberCell number={number} />
          <CodeCell kind="ctx" text={text} tokens={read.tokens} span={null} picked={false} />
        </tr>
      ) : (
        <tr key={number} className="dv-row dv-shown">
          <NumberCell number={old} />
          <NumberCell number={number} />
          {code}
        </tr>
      ),
    )
  }
  return <>{rows}</>
}

function NumberCell({ number }: { number: number }) {
  return (
    <td className="dv-gut dv-ctx">
      <span className="dv-n">{number}</span>
    </td>
  )
}

function HunkRow({ text, span, controls = null, error = null }: { text: string; span: number; controls?: ReactNode; error?: string | null }) {
  const close = text.indexOf('@@', 2)
  const range = close > 0 ? text.slice(0, close + 2) : text
  const context = close > 0 ? text.slice(close + 2).trim() : ''
  return (
    <tr className="dv-hunk">
      {controls ? <td className="dv-expand">{controls}</td> : null}
      <td colSpan={controls ? span - 1 : span}>
        <span className="dv-hunk-range">{range}</span>
        {context ? <span className="dv-hunk-context">{context}</span> : null}
        {error ? <span className="dv-hunk-error">{error}</span> : null}
      </td>
    </tr>
  )
}

function EmptyCells() {
  return (
    <>
      <td className="dv-gut dv-none" />
      <td className="dv-code dv-none" />
    </>
  )
}

/** The columns a line's leading tabs and spaces take, tabs counting to the next stop of four. */
function indentOf(text: string): number {
  let columns = 0
  for (const char of text) {
    if (char === '\t') columns += 4 - (columns % 4)
    else if (char === ' ') columns += 1
    else break
  }
  return columns
}

const SIGN: Record<'add' | 'del' | 'ctx', string> = { add: '+', del: '−', ctx: '' }

/** A line's number, with the button that comments on it, and its code. */
function CodeCells({
  file,
  lines,
  index,
  side,
  tokens,
  span,
  picked,
  toured,
  unified = false,
}: {
  file: DiffFile
  lines: DiffLine[]
  index: number
  side: DiffSide
  tokens: Token[]
  span: [number, number] | null
  picked: boolean
  /** On the lines of the tour step being read. */
  toured: boolean
  /** One column of code, whose old numbers have a column of their own before this one. */
  unified?: boolean
}) {
  const actions = useActions()
  // A press starts the comment and a drag widens it; the click that follows the press has nothing left to do.
  const pressed = useRef(false)
  const line = lines[index]
  if (!line || line.kind === 'hunk') return null
  const over = () => actions.onDragOver(file.path, lines, index, side)
  const number = sideLine(line, side) ?? (line.kind === 'add' ? line.newLine : line.oldLine)
  const where = anchorLabel({ path: file.path, side, line: number ?? 0, startLine: null })
  return (
    <>
      <td className={`dv-gut dv-${line.kind}${picked ? ' picked' : ''}${toured ? ' toured' : ''}`} onPointerEnter={over}>
        <button
          type="button"
          className="dv-plus"
          aria-label={`Comment on ${file.path} ${where}`}
          title="Comment on this line. Drag, or shift-click another line in the same hunk, to comment on several."
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.preventDefault()
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
            pressed.current = true
            actions.onLine(file.path, lines, index, side, event.shiftKey, true)
          }}
          onClick={(event) => {
            const handled = pressed.current && event.detail > 0
            pressed.current = false
            if (handled) return
            actions.onLine(file.path, lines, index, side, event.shiftKey, false)
          }}
        >
          +
        </button>
        <span className="dv-n">{(unified ? line.newLine : number) ?? ''}</span>
        <span className="dv-sign" aria-hidden="true">
          {SIGN[line.kind]}
        </span>
      </td>
      <CodeCell kind={line.kind} text={line.text} tokens={tokens} span={span} picked={picked} line={index} onPointerEnter={over} />
    </>
  )
}

/** A line of code, wrapped lines hanging under the text rather than its indent. */
function CodeCell({
  kind,
  text,
  tokens,
  span,
  picked,
  line,
  onPointerEnter,
}: {
  kind: 'add' | 'del' | 'ctx'
  text: string
  tokens: Token[]
  span: [number, number] | null
  picked: boolean
  /** The line's place in the diff, which find looks it up by. Unchanged lines opened from the file have none. */
  line?: number
  onPointerEnter?: () => void
}) {
  const indent = indentOf(text)
  return (
    <td
      data-line={line}
      onPointerEnter={onPointerEnter}
      className={`dv-code dv-${kind}${picked ? ' picked' : ''}`}
      style={indent ? { paddingLeft: `calc(${indent}ch + 12px)`, textIndent: `-${indent}ch` } : undefined}
    >
      <CodeText tokens={tokens} span={span} fallback={text} />
    </td>
  )
}

/** The coloured tokens of a line, with the part that changed from its partner marked. */
function CodeText({ tokens, span, fallback }: { tokens: Token[]; span: [number, number] | null; fallback: string }) {
  if (tokens.length === 0) return fallback || <span className="dv-blank"> </span>
  const parts: ReactNode[] = []
  let offset = 0
  tokens.forEach((token, at) => {
    const start = offset
    const end = offset + token.text.length
    offset = end
    const cuts = [start, end]
    if (span) for (const edge of span) if (edge > start && edge < end) cuts.push(edge)
    cuts.sort((a, b) => a - b)
    for (let cut = 0; cut < cuts.length - 1; cut += 1) {
      const from = cuts[cut]!
      const to = cuts[cut + 1]!
      if (from === to) continue
      const marked = span !== null && from >= span[0] && to <= span[1]
      const className = [token.kind === 'plain' ? null : `tk-${token.kind}`, marked ? 'dv-em' : null].filter(Boolean).join(' ')
      parts.push(
        <span key={`${at}:${from}`} className={className || undefined}>
          {token.text.slice(from - start, to - start)}
        </span>,
      )
    }
  })
  return <>{parts}</>
}

function NoteStack({
  file,
  lines,
  notes,
  composer,
  step,
}: {
  file: DiffFile
  lines: DiffLine[]
  notes: Notes
  composer: Composer | null
  step: string | null
}) {
  const actions = useActions()
  return (
    <div className="dv-note-stack">
      {notes.steps.map((item) => (
        <StepCard
          key={item.id}
          step={item}
          total={actions.tourLength}
          current={item.id === step}
          onStep={actions.onStep}
          onComment={() => actions.onStepComment(file.path, lines, item)}
        />
      ))}
      {notes.threads.map((thread) => (
        <ThreadCard
          key={thread.id}
          prKey={actions.prKey}
          thread={{ ...thread, diffHunk: null }}
          prUrl={actions.prUrl}
          onReply={actions.onReply}
          onResolve={actions.onResolve}
          compact
        />
      ))}
      {notes.drafts.map((draft) => (
        <article key={draft.id} className="thread-card dv-draft" data-draft={draft.id}>
          <div className="thread-file">
            <span className="pill">Pending</span>
            <span className="faint">{anchorLabel(draft)}</span>
          </div>
          <Markdown text={draft.body} />
          <div className="thread-actions">
            <button type="button" className="ghost" onClick={() => actions.onEdit(file.path, lines, draft)}>
              Edit
            </button>
            <button type="button" className="ghost" onClick={() => actions.onDelete(draft.id)}>
              Delete
            </button>
          </div>
        </article>
      ))}
      {notes.composing && composer ? <LineComposer key={`${composer.side}:${composer.to}:${composer.draftId ?? 'new'}`} composer={composer} /> : null}
    </div>
  )
}

function LineComposer({ composer }: { composer: Composer }) {
  const actions = useActions()
  const [text, setText] = useState(composer.initial)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const empty = text.trim().length === 0
  return (
    <form
      className="thread-card dv-composer"
      onSubmit={(event) => {
        event.preventDefault()
        if (!empty) actions.onSave(text.trim())
      }}
    >
      <p className="faint">
        {composer.draftId ? 'Edit pending comment on' : 'Comment on'} {anchorLabel(composer.anchor)}
      </p>
      <MarkdownEditor
        value={text}
        rows={4}
        autoFocus
        placeholder="Write a comment. Markdown is supported."
        ariaLabel="Comment"
        disabled={pending}
        onChange={(next) => {
          setText(next)
          actions.onTyped(next)
        }}
      />
      {error ? <p className="launch-error">{error}</p> : null}
      <div className="thread-actions">
        <button type="submit" className="primary" disabled={empty || pending}>
          {composer.draftId ? 'Save' : 'Add to review'}
        </button>
        {composer.draftId ? null : (
          <button
            type="button"
            className="ghost"
            disabled={empty || pending}
            onClick={() => {
              setPending(true)
              setError(null)
              actions
                .onCommentNow(text.trim())
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not post the comment'))
                .finally(() => setPending(false))
            }}
          >
            {pending ? 'Commenting…' : 'Comment now'}
          </button>
        )}
        <button type="button" className="ghost" disabled={pending} onClick={actions.onCancel}>
          Cancel
        </button>
        <span className="faint dv-hint">
          <kbd>⌘↵</kbd> {composer.draftId ? 'saves' : 'adds to review'}
        </span>
      </div>
    </form>
  )
}
