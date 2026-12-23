import { AGENT_PROVIDERS } from '../shared/agents.ts'
import { NOTIFICATION_EVENT_NAMES } from './notification-settings.tsx'
import type { AgentProviderId } from '../shared/types.ts'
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

/** Other things each provider is looked for by: a name it used to have, and what there is to set on it. */
const PROVIDER_WORDS: Record<AgentProviderId, string> = {
  cursor: 'cursor xai cloud',
  inspect: 'cloud',
  t3: 't3code pair pairing threads machine environment',
  orca: 'worktrees machine cleanup',
}

const here = (tab: SettingsTab, title: string, words?: string): SettingEntry => ({ title, tab, words, find: title })

const ENTRIES: SettingEntry[] = [
  here('repositories', 'Repositories', 'add remove repository sync repo repos projects icon'),
  { title: 'Approval checks', tab: 'repositories', words: 'counts as approval ci required checks status' },
  { title: 'Bot reviewers', tab: 'repositories', words: 'bots ai review coderabbit graphite copilot' },
  here('repositories', 'Every bot seen', 'bots unknown reviewers report'),
  { title: 'Agent for a repository', tab: 'repositories', words: 'provider override folder checkout' },
  here('pulls', 'Pull requests', 'merge requests prs mrs'),
  here('pulls', 'Open pull requests in', 'links github host graphite merge requests prs'),
  here('pulls', 'Merge method', 'stack squash rebase queue land strategy one at a time'),
  here('pulls', 'Allow merge without approval', 'unapproved review'),
  here('pulls', 'Show hidden comments', 'markdown html invisible'),
  { title: 'Agents', tab: 'agents', words: 'ai assistant coding providers claude codex' },
  here('agents', 'Start agents with', 'default provider ai'),
  here('agents', "If it can't start, offer", 'fallback retry'),
  ...AGENT_PROVIDERS.map(({ id, label }) => here('agents', label, `provider switch off disable ${PROVIDER_WORDS[id]}`)),
  { title: 'Machines', tab: 'machines', words: 'devbox devboxes station server box computer tailnet tailscale start stop power' },
  here('machines', 'Add a devbox', 'machine station tailnet tailscale server box'),
  here('initiatives', 'Initiatives', 'linear projects epics goals'),
  here('releases', 'Release trains', 'staging production deploy deployment ship'),
  here('releases', 'Train config', 'release trains file json deploy'),
  here('appearance', 'Theme', 'dark mode light mode colour color scheme skin'),
  here('appearance', 'Show page names', 'rail sidebar navigation nav labels icons expand collapse wide layout'),
  here('appearance', 'Animations', 'reduce motion confetti effects'),
  here('appearance', 'Button sounds', 'audio mute volume noise'),
  here('appearance', 'Seasonal themes', 'holiday christmas xmas festive decorations'),
  ...['Christmas', 'Fairy lights', 'Snow', 'Trimmings', 'Sidebar scene'].map((title) => ({
    ...here('appearance', title, 'christmas xmas festive seasonal holiday decorations'),
    christmas: true,
  })),
  here('notifications', 'Notifications', 'toasts desktop alerts popups banners'),
  ...NOTIFICATION_EVENT_NAMES.map((name) => here('notifications', name, 'notification toast desktop')),
  here('sync', 'Sync', 'status refresh reload polling github api budget rate limit queue'),
]

/**
 * The settings that match what was typed, best first. Every word typed has to be in the setting's name, its other
 * words or the name of its page. A match in the name comes before one anywhere else.
 */
export function searchSettings(
  query: string,
  about: { offered: (tab: SettingsTab) => boolean; pageName: (tab: SettingsTab) => string; repos: string[]; machines?: string[]; christmas: boolean },
): SettingEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const entries = [
    ...ENTRIES,
    ...about.repos.map((repo) => here('repositories', repo, 'repository')),
    ...(about.machines ?? []).map((name) => here('machines', name, 'machine devbox')),
  ]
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
  const named = [...root.querySelectorAll<HTMLElement>('h2, h3, th[scope="row"], .repo-name, .agent-health-name, .bot-catalog-title')].find(
    (element) => (element.firstChild?.textContent ?? '').trim() === name,
  )
  const target = named?.closest<HTMLElement>('.panel-row, tr, .repo-item, .agent-provider, .panel-head') ?? named
  if (!target) return false
  target.scrollIntoView?.({ block: 'center' })
  target.dataset.found = ''
  window.setTimeout(() => delete target.dataset.found, 1800)
  return true
}
