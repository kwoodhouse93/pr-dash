import { type KeyboardEvent, type PointerEvent, type RefObject, useRef } from 'react'

const KEY_STEP = 16

type ResizerProps = {
  label: string
  /** The panel the handle sizes. Its width is set directly while dragging, so the diff beside it is not drawn again on every move. */
  panel: RefObject<HTMLElement | null>
  /** The panel's edge the handle sits on: dragging away from the panel widens it. */
  edge: 'left' | 'right'
  width: number
  limits: { min: number; max: number; start: number }
  onResize: (width: number) => void
}

/** A handle on a panel's edge to drag, or move with the arrow keys, to set its width. A double click puts it back. */
export function Resizer({ label, panel, edge, width, limits, onResize }: ResizerProps) {
  const drag = useRef<{ x: number; width: number; now: number } | null>(null)
  const grow = edge === 'right' ? 1 : -1
  const clamp = (value: number) => Math.round(Math.min(limits.max, Math.max(limits.min, value)))

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !panel.current) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const now = panel.current.getBoundingClientRect().width
    drag.current = { x: event.clientX, width: now, now }
    panel.current.closest('.dv-page')?.classList.add('resizing')
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || !panel.current) return
    start.now = clamp(start.width + (event.clientX - start.x) * grow)
    panel.current.style.width = `${start.now}px`
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start) return
    drag.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
    panel.current?.closest('.dv-page')?.classList.remove('resizing')
    onResize(start.now)
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? KEY_STEP : event.key === 'ArrowLeft' ? -KEY_STEP : 0
    if (step === 0) return
    event.preventDefault()
    onResize(clamp(width + step * grow))
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={width}
      className={`dv-resize ${edge}`}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onResize(limits.start)}
    />
  )
}
