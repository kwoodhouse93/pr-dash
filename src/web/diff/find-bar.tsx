import type { RefObject } from 'react'
import { formatCount } from '../format.ts'
import { Icon } from '../icons.tsx'

const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'

/** The find box in the review page's header, or the button that opens it. */
export function FindBar({
  open,
  query,
  matchCase,
  at,
  total,
  capped,
  searched,
  inputRef,
  onOpen,
  onQuery,
  onMatchCase,
  onStep,
  onClose,
}: {
  open: boolean
  query: string
  matchCase: boolean
  /** The match in hand, from 0, or -1 when there is none. */
  at: number
  total: number
  capped: boolean
  /** The search has caught up with what was typed. */
  searched: boolean
  inputRef: RefObject<HTMLInputElement | null>
  onOpen: () => void
  onQuery: (query: string) => void
  onMatchCase: () => void
  onStep: (by: 1 | -1) => void
  onClose: () => void
}) {
  if (!open) {
    return (
      <button type="button" className="dv-icon-btn" aria-label="Find in the changes" title={`Find in the changes (${MOD}F)`} onClick={onOpen}>
        <Icon name="search" />
      </button>
    )
  }
  const count = !query ? '' : total === 0 ? (searched ? 'No results' : '') : `${formatCount(at + 1)} of ${formatCount(total)}${capped ? '+' : ''}`
  return (
    <div className="dv-find" role="search" aria-label="Find in the changes">
      <Icon name="search" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        placeholder="Find in code, paths and comments"
        aria-label="Find"
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          onStep(event.shiftKey ? -1 : 1)
        }}
      />
      <output className="dv-find-count" aria-live="polite">
        {count}
      </output>
      <button type="button" className="dv-find-btn dv-find-case" aria-pressed={matchCase} title="Match case" onClick={onMatchCase}>
        Aa
      </button>
      <button
        type="button"
        className="dv-find-btn"
        aria-label="Previous match"
        title={`Previous match (⇧↵ or ⇧${MOD}G)`}
        disabled={total === 0}
        onClick={() => onStep(-1)}
      >
        <Icon name="up" />
      </button>
      <button
        type="button"
        className="dv-find-btn"
        aria-label="Next match"
        title={`Next match (↵ or ${MOD}G)`}
        disabled={total === 0}
        onClick={() => onStep(1)}
      >
        <Icon name="down" />
      </button>
      <button type="button" className="dv-find-btn dv-find-close" aria-label="Close find" title="Close (Esc)" onClick={onClose}>
        <Icon name="x" />
      </button>
    </div>
  )
}
