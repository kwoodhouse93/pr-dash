import { useEffect, useState } from 'react'
import { askDesktopPermission, desktopPermission, type NotificationKind, type Notifications } from './notifications.ts'

const IN_PAGE: { kind: NotificationKind; name: string; note: string }[] = [
  { kind: 'merged', name: 'Merged', note: 'One of your pull requests merges. Off also stops its confetti and sound.' },
  { kind: 'live', name: 'Live in production', note: 'One of yours reaches production on a release train. Off also stops its confetti and sound.' },
  { kind: 'best', name: 'Personal best', note: 'Your day or week passes your best so far.' },
  { kind: 'held', name: 'Merge held', note: 'The merge queue sets a merge aside. The queue page shows it either way.' },
  { kind: 'problems', name: 'Refresh problems', note: 'An automatic refresh fails, or any refresh finishes with problems.' },
  { kind: 'unsent', name: 'Unsent review comments', note: 'You close a review with comments you have not sent.' },
  { kind: 'linear', name: 'Linear key not set', note: 'Pull requests link to Linear issues and there is no key to read them.' },
  { kind: 'confirmations', name: 'Confirmations', note: 'Something you did worked, such as copying a link or sending a comment.' },
]

export function NotificationSettingsPanel({
  notifications,
  onChange,
}: {
  notifications: Notifications
  onChange: (kind: NotificationKind, on: boolean) => void
}) {
  const [permission, setPermission] = useState(desktopPermission)
  // Leave can be given or taken away in the browser's own settings, so it is read again on the way back.
  useEffect(() => {
    const read = () => setPermission(desktopPermission())
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [])
  const ask = () => void askDesktopPermission().then(() => setPermission(desktopPermission()))

  return (
    <>
      <section className="panel">
        <header className="panel-head">
          <h2>On your desktop</h2>
          <span className="panel-note">Saved in this browser</span>
        </header>
        <Choice
          name="Live in production"
          note="One of your pull requests reaches production on a release train while this window is not in front."
          label="Live in production, on your desktop"
          on={notifications.liveDesktop}
          onChange={(on) => {
            onChange('liveDesktop', on)
            if (on) ask()
          }}
        />
        {notifications.liveDesktop && permission === 'default' ? (
          <p className="panel-row panel-note">
            This browser has not been asked to allow notifications yet.{' '}
            <button type="button" className="text-btn" onClick={ask}>
              Allow
            </button>
          </p>
        ) : null}
        {notifications.liveDesktop && permission === 'denied' ? (
          <p className="panel-row panel-note">This browser is blocking notifications. Allow them for this page in the browser's site settings.</p>
        ) : null}
        {permission === 'unsupported' ? <p className="panel-row panel-note">This browser cannot send desktop notifications.</p> : null}
      </section>
      <section className="panel">
        <header className="panel-head">
          <h2>In the dashboard</h2>
          <span className="panel-note">Saved in this browser</span>
        </header>
        {IN_PAGE.map(({ kind, name, note }) => (
          <Choice key={kind} name={name} note={note} label={name} on={notifications[kind]} onChange={(on) => onChange(kind, on)} />
        ))}
        <p className="panel-row panel-note">When something you did fails, the dashboard always says so.</p>
      </section>
    </>
  )
}

function Choice({ name, note, label, on, onChange }: { name: string; note: string; label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="panel-row setting">
      <div>
        <h3>{name}</h3>
        <p className="panel-note">{note}</p>
      </div>
      <div className="segmented" role="group" aria-label={label}>
        <button type="button" aria-pressed={on} onClick={() => onChange(true)}>
          On
        </button>
        <button type="button" aria-pressed={!on} onClick={() => onChange(false)}>
          Off
        </button>
      </div>
    </div>
  )
}
