import { useEffect, useState } from 'react'
import { InfoTip } from './info-tip.tsx'
import { askDesktopPermission, desktopPermission, type DesktopKind, type NotificationKind, type Notifications, type ToastKind } from './notifications.ts'
import { Switch } from './switch.tsx'

type Event = { name: string; about?: string; toast: ToastKind | 'Always' | 'Never'; desktop: DesktopKind | 'Never' }

/**
 * Each thing you can be told about, grouped by what it is about, and the switch it has in each column. Without one, the
 * column says why in a word. A name says what happens. `about` is for what the name cannot hold.
 */
const GROUPS: { name: string; events: Event[] }[] = [
  {
    name: 'Your pull requests',
    events: [
      { name: 'Merged', toast: 'merged', desktop: 'merged' },
      { name: 'Live in production', about: 'One of yours reaches production on a release train.', toast: 'live', desktop: 'live' },
      { name: 'Held by the merge queue', toast: 'held', desktop: 'held' },
      { name: 'Personal best beaten', about: 'Your day or week passes your best so far.', toast: 'best', desktop: 'best' },
    ],
  },
  {
    name: 'Things you do',
    events: [
      { name: 'An action failed', toast: 'Always', desktop: 'failures' },
      { name: 'An action worked', about: 'Such as starting an agent or copying a link.', toast: 'confirmations', desktop: 'confirmations' },
      { name: 'Review closed with unsent comments', toast: 'unsent', desktop: 'Never' },
    ],
  },
  {
    name: 'The dashboard',
    events: [
      { name: 'A refresh had problems', about: 'An automatic refresh fails, or any refresh finishes with problems.', toast: 'problems', desktop: 'problems' },
      { name: 'Linear key not set', about: 'Pull requests link to Linear issues and there is no key to read them.', toast: 'linear', desktop: 'linear' },
      // The Machines button's pip already says so in the dashboard.
      {
        name: 'A machine is struggling',
        about: "For each machine whose Alert when it's struggling is on in Settings › Machines.",
        toast: 'Never',
        desktop: 'struggling',
      },
    ],
  },
]

/** What each row is called, for finding one by name. */
export const NOTIFICATION_EVENT_NAMES = GROUPS.flatMap((group) => group.events.map((event) => event.name))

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
            <th scope="col">
              Desktop
              <InfoTip about="desktop notifications">Sent while the dashboard is not in front.</InfoTip>
            </th>
          </tr>
        </thead>
        {GROUPS.map((group) => (
          <tbody key={group.name}>
            <tr className="notify-group">
              <th scope="rowgroup" colSpan={3}>
                {group.name}
              </th>
            </tr>
            {group.events.map(({ name, about, toast, desktop }) => (
              <tr key={name}>
                <th scope="row">
                  {name}
                  {about ? <InfoTip about={name}>{about}</InfoTip> : null}
                </th>
                <td>
                  {toast === 'Always' || toast === 'Never' ? (
                    <span className="panel-note">{toast}</span>
                  ) : (
                    <Switch label={`${name}, in the dashboard`} on={notifications[toast]} onChange={(on) => onChange(toast, on)} />
                  )}
                </td>
                <td>
                  {desktop === 'Never' ? (
                    <span className="panel-note">{desktop}</span>
                  ) : (
                    <Switch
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
        ))}
      </table>
    </section>
  )
}
