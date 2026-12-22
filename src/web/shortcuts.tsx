import { useEffect, useRef } from 'react'
import { CloseButton } from './menus.tsx'
import { dismiss } from './sounds.ts'
import { isTyping, ON_A_MAC } from './typing.ts'

const SHORTCUTS: { keys: string[]; does: string }[] = [
  { keys: [ON_A_MAC ? '⌘K' : 'Ctrl+K'], does: 'Go to a page, a pull request or a setting, or start something' },
  { keys: ['/'], does: 'Search the list' },
  { keys: ['j'], does: 'Move down a row' },
  { keys: ['k'], does: 'Move up a row' },
  { keys: ['Enter', 'o'], does: 'Open the pull request on the row' },
  { keys: ['x'], does: 'Expand or collapse the stack on the row' },
  { keys: ['.'], does: 'Open the menu for the row' },
  { keys: ['Esc'], does: 'Clear the row, or close what is open' },
  { keys: ['?'], does: 'Show or hide this list' },
]

function listRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('table.prs tr[data-row]')]
}

/**
 * Keyboard movement over the list rows, and the list of shortcuts. The row in hand is marked with `data-cursor`.
 * Pressing anywhere on a row, its menus and popups included, puts the mark there too.
 */
export function Shortcuts({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const cursor = useRef<{ id: string; index: number } | null>(null)
  const openRef = useRef(open)
  openRef.current = open

  useEffect(() => {
    function mark(row: HTMLElement | null, rows: HTMLElement[], scroll = true) {
      for (const other of rows) other.removeAttribute('data-cursor')
      if (!row) {
        cursor.current = null
        return
      }
      row.setAttribute('data-cursor', '')
      cursor.current = { id: row.dataset.row ?? '', index: rows.indexOf(row) }
      if (scroll) row.scrollIntoView({ block: 'nearest' })
    }
    /** The marked row, or after a redraw replaced it, the row with its id, then the row at its place. */
    function current(rows: HTMLElement[]): HTMLElement | null {
      const held = cursor.current
      if (!held) return null
      return rows.find((row) => row.dataset.row === held.id) ?? rows[Math.min(held.index, rows.length - 1)] ?? null
    }
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return
      if (event.key === '?') {
        event.preventDefault()
        if (openRef.current) onClose()
        else onOpen()
        return
      }
      if (openRef.current) {
        if (event.key === 'Escape') {
          dismiss()
          onClose()
        }
        return
      }
      if (document.querySelector('[aria-modal="true"]')) return
      const rows = listRows()
      if (rows.length === 0) return
      const row = current(rows)
      if (event.key === 'j' || event.key === 'k') {
        event.preventDefault()
        const at = row ? rows.indexOf(row) : -1
        const next = event.key === 'j' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1)
        mark(rows[next] ?? null, rows)
        return
      }
      if (!row) return
      if (event.key === 'Escape') {
        mark(null, rows)
      } else if (event.key === 'Enter' || event.key === 'o') {
        if (event.target instanceof HTMLElement && event.target.closest('button, a')) return
        event.preventDefault()
        row.querySelector<HTMLAnchorElement>('.title-line a')?.click()
      } else if (event.key === '.') {
        event.preventDefault()
        row.querySelector<HTMLButtonElement>('.row-menu')?.click()
      } else if (event.key === 'x' && row.classList.contains('stack')) {
        event.preventDefault()
        row.click()
        // The stack redraws as different rows, so the mark is put back once they exist.
        requestAnimationFrame(() => {
          const redrawn = listRows()
          mark(current(redrawn), redrawn)
        })
      }
    }
    function pressedRow(target: EventTarget | null): HTMLElement | null {
      return target instanceof Element ? target.closest<HTMLElement>('table.prs tr[data-row]') : null
    }
    function onPress(event: PointerEvent) {
      const row = pressedRow(event.target)
      if (row) mark(row, listRows(), false)
    }
    function onClick(event: MouseEvent) {
      if (!cursor.current || !pressedRow(event.target)) return
      // A click can open or close a stack, which redraws its rows, so the mark is put back once they exist.
      requestAnimationFrame(() => {
        const redrawn = listRows()
        mark(current(redrawn), redrawn, false)
      })
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('click', onClick, true)
    }
  }, [onOpen, onClose])

  if (!open) return null
  return (
    <div
      className="modal-back"
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        dismiss()
        onClose()
      }}
    >
      <div className="modal shortcuts" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
        <header className="modal-head">
          <h3 id="shortcuts-title">Keyboard shortcuts</h3>
          <CloseButton onClose={onClose} />
        </header>
        <dl>
          {SHORTCUTS.map((item) => (
            <div key={item.does}>
              <dt>
                {item.keys.map((key, index) => (
                  <span key={key}>
                    {index > 0 ? ' or ' : null}
                    <kbd>{key}</kbd>
                  </span>
                ))}
              </dt>
              <dd>{item.does}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
