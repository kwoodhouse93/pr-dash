import { type ReactNode, useId } from 'react'
import { Icon } from './icons.tsx'

/**
 * An explanation kept out of the way: a small (i) beside a heading that shows it on hover, on focus or at a tap.
 * A setting's name should say what it does. This is for what the name cannot hold.
 */
export function InfoTip({ about, children }: { about: string; children: ReactNode }) {
  const id = useId()
  return (
    <span className="info-tip">
      <button type="button" aria-label={`About ${about}`} aria-describedby={id}>
        <Icon name="info" />
      </button>
      <span role="tooltip" id={id}>
        {children}
      </span>
    </span>
  )
}
