// @vitest-environment happy-dom
import { atPlace, placeIn, placeOf } from '../src/web/places.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { loadPreferences, locationSearch, savePreferences, withLocation } from '../src/web/prefs.ts'

afterEach(() => localStorage.clear())

describe('dashboard preferences', () => {
  it('keeps list preferences separate for each tab', () => {
    const prefs = loadPreferences()
    prefs.views.mine.filters.query = 'mine only'
    prefs.views.mine.flat = ['project:Updates']
    prefs.views.review.filters.awaitingOnly = true
    savePreferences(prefs)

    const loaded = loadPreferences()
    expect(loaded.views.mine.filters.query).toBe('mine only')
    expect(loaded.views.mine.filters.awaitingOnly).toBe(false)
    expect(loaded.views.mine.flat).toEqual(['project:Updates'])
    expect(loaded.views.review.filters.query).toBe('')
    expect(loaded.views.review.filters.awaitingOnly).toBe(true)
    expect(loaded.views.review.flat).toEqual([])
  })

  it('keeps the pull request link host, and defaults to the dashboard', () => {
    expect(loadPreferences().prLinks).toBe('dash')
    const prefs = loadPreferences()
    prefs.prLinks = 'graphite'
    savePreferences(prefs)
    expect(loadPreferences().prLinks).toBe('graphite')

    localStorage.setItem('pr-dash.preferences.v1', JSON.stringify({ prLinks: 'elsewhere', page: 'mine' }))
    expect(loadPreferences().prLinks).toBe('dash')
  })

  it('keeps what the Agents page is grouped by', () => {
    expect(loadPreferences().agentsGroup).toBe('state')
    savePreferences({ ...loadPreferences(), agentsGroup: 'machine' })
    expect(loadPreferences().agentsGroup).toBe('machine')
  })

  it('keeps the theme, and starts in the default for a name it does not know', () => {
    expect(loadPreferences().theme).toBe('ember')
    savePreferences({ ...loadPreferences(), theme: 'paper' })
    expect(loadPreferences().theme).toBe('paper')
    localStorage.setItem('pr-dash.preferences.v1', JSON.stringify({ theme: 'neon' }))
    expect(loadPreferences().theme).toBe('ember')
  })

  it('leaves animations to the system until told otherwise, and keeps the choice', () => {
    expect(loadPreferences().animations).toBe('system')
    savePreferences({ ...loadPreferences(), animations: 'off' })
    expect(loadPreferences().animations).toBe('off')
    savePreferences({ ...loadPreferences(), animations: 'sometimes' as never })
    expect(loadPreferences().animations).toBe('system')
  })

  it('shows the rail as icons until its names are asked for, and keeps the choice', () => {
    expect(loadPreferences().railNames).toBe(false)
    savePreferences({ ...loadPreferences(), railNames: true })
    expect(loadPreferences().railNames).toBe(true)
  })

  it('keeps button sounds off once switched off, and starts with them on', () => {
    expect(loadPreferences().sounds).toBe(true)
    savePreferences({ ...loadPreferences(), sounds: false })
    expect(loadPreferences().sounds).toBe(false)
  })

  it('starts with every notification on, and keeps the ones switched off', () => {
    const prefs = loadPreferences()
    expect(Object.values(prefs.notifications).every(Boolean)).toBe(true)
    savePreferences({ ...prefs, notifications: { ...prefs.notifications, merged: false } })
    expect(loadPreferences().notifications).toEqual({ ...prefs.notifications, merged: false })
  })

  it('keeps the Linear notice off where it was hidden for good, until it is switched on', () => {
    localStorage.setItem('pr-dash:linear-hint-hidden', '1')
    savePreferences({ ...loadPreferences(), notifications: undefined as never })
    const prefs = loadPreferences()
    expect(prefs.notifications.linear).toBe(false)
    expect(prefs.notifications.linearDesktop).toBe(false)
    savePreferences({ ...prefs, notifications: { ...prefs.notifications, linear: true } })
    expect(loadPreferences().notifications.linear).toBe(true)
  })

  it('writes the page and its filters to the address, and leaves defaults out', () => {
    const prefs = loadPreferences()
    expect(locationSearch(prefs)).toBe('')

    prefs.page = 'review'
    prefs.views.review.filters = { ...prefs.views.review.filters, query: 'retry hook', repo: 'acme/app', ci: 'red', awaitingOnly: true }
    prefs.views.mine.filters.hideDrafts = true
    expect(locationSearch(prefs)).toBe('?view=review&q=retry+hook&repo=acme%2Fapp&ci=red&awaiting=1')

    prefs.page = 'settings'
    expect(locationSearch(prefs)).toBe('?view=settings')
  })

  it('keeps which side of Activity is open in the address', () => {
    const prefs = loadPreferences()
    prefs.page = 'activity'
    expect(locationSearch(prefs)).toBe('?view=activity')
    prefs.activityView = 'agents'
    expect(locationSearch(prefs)).toBe('?view=activity&of=agents')
    expect(withLocation(loadPreferences(), '?view=activity&of=agents')).toMatchObject({ page: 'activity', activityView: 'agents' })
    // A link without it is the pull requests, whichever side was open last.
    expect(withLocation(prefs, '?view=activity').activityView).toBe('pulls')
  })

  it('keeps which side of Agents is open in the address', () => {
    const history = withLocation(loadPreferences(), '?view=agents&of=history')
    expect(history).toMatchObject({ page: 'agents', agentsView: 'history' })
    expect(locationSearch(history)).toBe('?view=agents&of=history')
    expect(withLocation(history, '?view=agents').agentsView).toBe('now')
  })

  it('keeps which side of Machines is open in the address, and for Back', () => {
    const health = withLocation(loadPreferences(), '?view=machines&of=health')
    expect(health).toMatchObject({ page: 'machines', machinesView: 'health' })
    expect(locationSearch(health)).toBe('?view=machines&of=health')
    expect(withLocation(health, '?view=machines').machinesView).toBe('now')
    const place = placeOf(health, null)
    expect(place.side).toBe('health')
    expect(atPlace(loadPreferences(), placeIn({ place }))).toMatchObject({ page: 'machines', machinesView: 'health' })
  })

  it('opens the list an address describes, whatever was saved', () => {
    const saved = loadPreferences()
    saved.page = 'queue'
    saved.views.review.filters.hideDrafts = true
    saved.views.review.flat = ['band:loose']

    const opened = withLocation(saved, '?view=review&q=retry+hook&repo=acme%2Fapp&ci=red&awaiting=1')
    expect(opened.page).toBe('review')
    expect(opened.views.review.filters).toEqual({
      query: 'retry hook',
      repo: 'acme/app',
      hideDrafts: false,
      ci: 'red',
      review: 'all',
      approvedByMe: 'all',
      awaitingOnly: true,
      requestedOnly: false,
      approvalNeeded: false,
      initiativeId: null,
    })
    expect(opened.views.review.flat).toEqual(['band:loose'])
    expect(locationSearch(opened)).toBe('?view=review&q=retry+hook&repo=acme%2Fapp&ci=red&awaiting=1')

    const requested = withLocation(saved, '?view=review&requested=1')
    expect(requested.views.review.filters.requestedOnly).toBe(true)
    expect(locationSearch(requested)).toBe('?view=review&requested=1')

    const needed = withLocation(saved, '?view=mine&approval=needed')
    expect(needed.views.mine.filters.approvalNeeded).toBe(true)
    expect(locationSearch(needed)).toBe('?approval=needed')
    expect(withLocation(saved, '?requested=1').views.mine.filters.requestedOnly).toBe(false)

    expect(withLocation(saved, '?drafts=hide').page).toBe('mine')
    expect(withLocation(saved, '?drafts=hide').views.mine.filters.hideDrafts).toBe(true)
  })

  it('keeps saved preferences for a bare address, and ignores values it does not know', () => {
    const saved = loadPreferences()
    saved.page = 'review'
    saved.views.review.filters.ci = 'green'

    expect(withLocation(saved, '')).toBe(saved)
    expect(withLocation(saved, '?view=nowhere')).toBe(saved)
    expect(withLocation(saved, '?view=mine').views.review.filters.ci).toBe('green')

    const odd = withLocation(saved, '?view=review&ci=purple&review=maybe&approved=sometimes')
    expect(odd.views.review.filters.ci).toBe('all')
    expect(odd.views.review.filters.review).toBe('all')
    expect(odd.views.review.filters.approvedByMe).toBe('all')
  })
})
