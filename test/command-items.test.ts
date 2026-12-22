import { describe, expect, it } from 'vitest'
import { type CommandItem, rankItems } from '../src/web/command-items.ts'

const item = (group: string, label: string, over: Partial<CommandItem> = {}): CommandItem => ({
  id: `${group}:${label}`,
  group,
  icon: 'link',
  label,
  run: () => {},
  ...over,
})
const labels = (items: CommandItem[], typed: string) => rankItems(items, typed).map((found) => found.label)

describe('ranking what the command box lists', () => {
  it('lists everything as given with nothing typed', () => {
    const items = [item('Go to', 'Review'), item('Go to', 'Agents')]
    expect(rankItems(items, '  ')).toEqual(items)
  })

  it('puts the exact name first, then one that starts with it, then a word that does, then any match', () => {
    const items = [
      item('Pull requests', 'Unmerged work', { detail: 'web #4' }),
      item('Pull requests', 'Other', { keywords: ['after a merge'] }),
      item('Pull requests', 'Fix the merge order'),
      item('Pull requests', 'Merge trains faster'),
      item('Pull requests', 'Merge'),
    ]
    expect(labels(items, 'merge')).toEqual(['Merge', 'Merge trains faster', 'Fix the merge order', 'Unmerged work', 'Other'])
  })

  it('wants every word typed, in any order and any case, across the label, detail and keywords', () => {
    const items = [item('Pull requests', 'Fix the login page', { detail: 'frontend #12' }), item('Pull requests', 'Fix the footer', { detail: 'frontend #13' })]
    expect(labels(items, 'FRONTEND  login')).toEqual(['Fix the login page'])
    expect(labels(items, 'login nowhere')).toEqual([])
  })

  it('finds a pull request by its number, with or without #, before longer numbers', () => {
    const items = [item('Pull requests', 'Long', { keywords: ['#120', '120'] }), item('Pull requests', 'Short', { keywords: ['#12', '12'] })]
    expect(labels(items, '12')).toEqual(['Short', 'Long'])
    expect(labels(items, '#12')).toEqual(['Short', 'Long'])
  })

  it('keeps each group together, the group with the best match first, and equal matches as given', () => {
    const items = [
      item('Go to', 'Merge queue'),
      item('Pull requests', 'About the theme'),
      item('Settings', 'Theme'),
      item('Settings', 'Seasonal themes'),
      item('Pull requests', 'A theme for spring'),
    ]
    expect(labels(items, 'theme')).toEqual(['Theme', 'Seasonal themes', 'About the theme', 'A theme for spring'])
  })

  it('lists only the best few of a group', () => {
    const items = [...Array.from({ length: 20 }, (_, at) => item('Pull requests', `Do the fix ${at}`)), item('Pull requests', 'Fix')]
    const found = labels(items, 'fix')
    expect(found).toHaveLength(8)
    expect(found[0]).toBe('Fix')
  })
})
