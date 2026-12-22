import { useEffect, useRef } from 'react'

/**
 * The keys of a dialog over the page: Escape closes it and reaches nothing under it, and an Enter still held from
 * choosing what opened it does not press its button. `onClose` is null while it cannot be closed.
 */
export function useDialogKeys(onClose: (() => void) | null) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && event.repeat && !(event.target instanceof HTMLTextAreaElement)) event.preventDefault()
      if (event.key !== 'Escape') return
      event.stopImmediatePropagation()
      close.current?.()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}
