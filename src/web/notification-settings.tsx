import { useEffect, useState } from 'react'
import { askDesktopPermission, desktopPermission, type DesktopKind, type NotificationKind, type Notifications, type ToastKind } from './notifications.ts'

/** Each thing you can be told about, and the switch it has in each column. Without one, the column says why in a word. */
const EVENTS: { name: string; note: string; toast: ToastKind | 'Always'; desktop: DesktopKind | 'Never' }[] = [
  { name: 'Merged', note: 'One of your pull requests merges.', toast: 'merged', desktop: 'merged' },
  { name: 'Live in production', note: 'One of yours reaches production on a release train.', toast: 'live', desktop: 'live' },
  { name: 'Merge held', note: 'The merge queue sets a merge aside.', toast: 'held', desktop: 'held' },
  { name: 'Personal best', note: 'Your day or week passes your best so far.', toast: 'best', desktop: 'best' },
  { name: 'Failures', note: 'Something you did failed.', toast: 'Always', desktop: 'failures' },
  { name: 'Confirmations', note: 'Something you did worked, such as starting an agent or copying a link.', toast: 'confirmations', desktop: 'confirmations' },
  { name: 'Refresh problems', note: 'An automatic refresh fails, or any refresh finishes with problems.', toast: 'problems', desktop: 'problems' },
  { name: 'Unsent review comments', note: 'You close a review with comments you have not sent.', toast: 'unsent', desktop: 'Never' },
  { name: 'Linear key not set', note: 'Pull requests link to Linear issues and there is no key to read them.', toast: 'linear', desktop: 'linear' },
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
    <section className="panel">
      <header className="panel-head">
        <h2>Notifications</h2>
        <span className="panel-note">Saved in this browser</span>
      </header>
      {permission === 'default' ? (
        <p className="panel-row panel-note">
          Desktop notifications need this browser's permission.
          <button type="button" className="text-btn" onClick={ask}>
            Allow
          </button>
        </p>
      ) : null}
      {permission === 'denied' ? (
        <p className="panel-row panel-note">This browser is blocking desktop notifications. Allow them for this page in the browser's site settings.</p>
      ) : null}
      {permission === 'unsupported' ? <p className="panel-row panel-note">This browser cannot send desktop notifications.</p> : null}
      <table className="notify-table">
        <thead>
          <tr>
            <th scope="col">Event</th>
            <th scope="col">Dashboard</th>
            <th scope="col">Desktop</th>
          </tr>
        </thead>
        <tbody>
          {EVENTS.map(({ name, note, toast, desktop }) => (
            <tr key={name}>
              <th scope="row">
                {name}
                <p className="panel-note">{note}</p>
              </th>
              <td>
                {toast === 'Always' ? (
                  <span className="panel-note">{toast}</span>
                ) : (
                  <OnOff label={`${name}, in the dashboard`} on={notifications[toast]} onChange={(on) => onChange(toast, on)} />
                )}
              </td>
              <td>
                {desktop === 'Never' ? (
                  <span className="panel-note">{desktop}</span>
                ) : (
                  <OnOff
                    label={`${name}, on your desktop`}
                    on={notifications[`${desktop}Desktop`]}
                    onChange={(on) => {
                      onChange(`${desktop}Desktop`, on)
                      if (on) ask()
                    }}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="panel-row panel-note">Desktop notifications are sent while the dashboard is not in front.</p>
    </section>
  )
}

function OnOff({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      <button type="button" aria-pressed={on} onClick={() => onChange(true)}>
        On
      </button>
      <button type="button" aria-pressed={!on} onClick={() => onChange(false)}>
        Off
      </button>
    </div>
  )
}
