import { AGENT_PROVIDERS } from '../shared/agents.ts'
import { NOTIFICATION_EVENT_NAMES } from './notification-settings.tsx'
import type { SettingsTab } from './settings.tsx'

/** One thing search can find: a setting, by the name it has on its page, and the other words someone might look for it by. */
export type SettingEntry = {
  title: string
  tab: SettingsTab
  words?: string
  /** The heading to bring into view on the page. Left out, the result shows the page from its top. */
  find?: string
  /** Only listed while Christmas has settings to show. */
  christmas?: boolean
}

const here = (tab: SettingsTab, title: string, words?: string): SettingEntry => ({ title, tab, words, find: title })

const ENTRIES: SettingEntry[] = [
  here('repositories', 'Repositories', 'add remove repository sync repo icon'),
  { title: 'Approval checks', tab: 'repositories', words: 'counts as approval ci required checks' },
  { title: 'Bot reviewers', tab: 'repositories', words: 'bots review coderabbit graphite' },
  { title: 'Agent for a repository', tab: 'repositories', words: 'provider override folder checkout' },
  here('pulls', 'Open pull requests in', 'links github host graphite'),
  here('pulls', 'Merge method', 'stack squash rebase queue one at a time'),
  here('pulls', 'Allow merge without approval', 'unapproved review'),
  here('pulls', 'Show hidden comments', 'markdown html'),
  here('agents', 'Start agents with', 'default provider'),
  here('agents', "If it can't start, offer", 'fallback retry'),
  ...AGENT_PROVIDERS.map(({ label }) => here('agents', label, 'provider switch off disable pair pairing machine environment worktrees')),
  here('initiatives', 'Initiatives', 'linear projects'),
  here('releases', 'Release trains', 'staging production'),
  here('releases', 'Train config', 'release trains file'),
  here('appearance', 'Theme', 'dark light colour color'),
  here('appearance', 'Animations', 'motion reduce'),
  here('appearance', 'Button sounds', 'audio mute'),
  here('appearance', 'Seasonal themes', 'holiday'),
  ...['Christmas', 'Fairy lights', 'Snow', 'Trimmings', 'Sidebar scene'].map((title) => ({
    ...here('appearance', title, 'christmas xmas festive seasonal'),
    christmas: true,
  })),
  here('notifications', 'Notifications', 'toasts desktop alerts'),
  ...NOTIFICATION_EVENT_NAMES.map((name) => here('notifications', name, 'notification toast desktop')),
  here('sync', 'Sync', 'refresh github budget rate limit queue'),
]

/**
 * The settings that match what was typed, best first. Every word typed has to be in the setting's name, its other
 * words or the name of its page. A match in the name comes before one anywhere else.
 */
export function searchSettings(
  query: string,
  about: { offered: (tab: SettingsTab) => boolean; pageName: (tab: SettingsTab) => string; repos: string[]; christmas: boolean },
): SettingEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const entries = [...ENTRIES, ...about.repos.map((repo) => here('repositories', repo, 'repository'))]
  const rank = (entry: SettingEntry) => {
    const title = entry.title.toLowerCase()
    if (title.startsWith(words[0]!)) return 0
    return words.every((word) => title.includes(word)) ? 1 : 2
  }
  return entries
    .filter((entry) => about.offered(entry.tab) && (about.christmas || !entry.christmas))
    .filter((entry) => {
      const text = `${entry.title} ${entry.words ?? ''} ${about.pageName(entry.tab)}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
    .map((entry, at) => ({ entry, at, rank: rank(entry) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ entry }) => entry)
}

/** Brings the setting with this name into view on the page on show, and marks it for a moment. False when the page has none. */
export function revealSetting(root: ParentNode, name: string): boolean {
  const named = [...root.querySelectorAll<HTMLElement>('h2, h3, th[scope="row"], .repo-name, .agent-health-name')].find(
    (element) => (element.firstChild?.textContent ?? '').trim() === name,
  )
  const target = named?.closest<HTMLElement>('.panel-row, tr, .repo-item, .agent-provider, .panel-head') ?? named
  if (!target) return false
  target.scrollIntoView?.({ block: 'center' })
  target.dataset.found = ''
  window.setTimeout(() => delete target.dataset.found, 1800)
  return true
}
