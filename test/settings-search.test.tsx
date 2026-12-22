// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsPage, type SettingsTab } from '../src/web/settings.tsx'
import { searchSettings, type SettingEntry } from '../src/web/settings-search.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const about = { offered: () => true, pageName: (tab: SettingsTab) => tab, repos: ['acme/web'], christmas: false }
const titles = (query: string, patch = {}) => searchSettings(query, { ...about, ...patch }).map((entry) => entry.title)

describe('settings search', () => {
  let root: Root | null = null

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ viewer: null, repos: [], truncated: false, warning: null })),
    )
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('finds a setting by its name, by another word for it, or by its page, names first', () => {
    // A match in the name comes before one on another word for the setting.
    expect(titles('merge')).toEqual([
      'Merge method',
      'Merged',
      'Allow merge without approval',
      'Held by the merge queue',
      'Pull requests',
      'Open pull requests in',
    ])
    // What something used to be called, or is called elsewhere, finds it too.
    expect(titles('cursor')).toEqual(['Grok Build'])
    expect(titles('merge requests')).toEqual(['Pull requests', 'Open pull requests in'])
    expect(titles('dark mode')).toEqual(['Theme'])
    expect(titles('deploy')).toEqual(['Release trains', 'Train config'])
    expect(titles('fallback')).toEqual(["If it can't start, offer"])
    expect(titles('SQUASH')).toEqual(['Merge method'])
    expect(titles('acme')).toEqual(['acme/web'])
    expect(titles('sync')).toContain('Sync')
    expect(titles('   ')).toEqual([])
    expect(titles('no such thing')).toEqual([])
  })

  it('finds Machines by other words for a machine, and each added machine by its name', () => {
    expect(titles('station')).toEqual(['Machines', 'Add a devbox'])
    expect(titles('devbox-a', { machines: ['devbox-ada'] })).toEqual(['devbox-ada'])
    expect(titles('ada', { machines: ['devbox-ada'] })).toEqual(['devbox-ada'])
  })

  it('leaves out what is not on offer: a page that is not shown, and Christmas out of season', () => {
    expect(titles('orca')).toEqual(['Orca'])
    expect(titles('orca', { offered: (tab: SettingsTab) => tab !== 'agents' })).toEqual([])
    expect(titles('snow')).toEqual([])
    expect(titles('snow', { christmas: true })).toEqual(['Snow'])
  })

  function Page({ seek }: { seek?: SettingEntry }) {
    const [tab, setTab] = useState<SettingsTab>('repositories')
    const [sought, setSought] = useState(seek ?? null)
    return (
      <SettingsPage
        tab={tab}
        seek={sought}
        onSeek={() => setSought(null)}
        onTab={setTab}
        status={null}
        repos={['acme/app']}
        mineSyncedAt={null}
        reviewSyncedAt={null}
        onEnqueue={() => {}}
        onCancelSync={() => {}}
        onAddRepo={async () => undefined}
        onRemoveRepo={async () => undefined}
      />
    )
  }

  it('goes to a setting it is opened at, and marks it', async () => {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root?.render(<Page seek={searchSettings('unapproved', about)[0]!} />))
    expect(document.querySelector('.settings-rail button[aria-pressed="true"]')?.textContent).toBe('Pull requests')
    expect(document.querySelector('[data-found] h3')?.firstChild?.textContent).toBe('Allow merge without approval')
  })

  it('lists what it finds in place of the page, and goes to the one picked and marks it', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root?.render(<Page />))
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    const press = (key: string) => act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    const results = () => [...document.querySelectorAll('.settings-results button')]
    await type('zzz')
    expect(document.querySelector('[aria-label="Search results"]')?.textContent).toBe('No setting matches “zzz”.')
    await type('merge')
    expect(document.querySelector('.settings-crumbs')?.textContent).toBe('Settings / Search')
    // Agents and Notifications are not offered here, so their settings are not found.
    expect(results().map((item) => item.textContent)).toEqual([
      'Merge methodWorkspace / Pull requests',
      'Allow merge without approvalWorkspace / Pull requests',
      'Pull requestsWorkspace / Pull requests',
      'Open pull requests inWorkspace / Pull requests',
    ])
    expect(results()[0]?.hasAttribute('data-picked')).toBe(true)
    await press('ArrowDown')
    expect(results()[1]?.hasAttribute('data-picked')).toBe(true)
    await press('Enter')
    expect(input.value).toBe('')
    expect(document.querySelector('.settings-rail button[aria-pressed="true"]')?.textContent).toBe('Pull requests')
    const marked = document.querySelector('[data-found]')
    expect(marked?.querySelector('h3')?.firstChild?.textContent).toBe('Allow merge without approval')
    // Escape clears what was typed and brings the page back.
    await type('theme')
    await press('Escape')
    expect(input.value).toBe('')
    expect(document.querySelector('.settings-results')).toBeNull()
  })
})
