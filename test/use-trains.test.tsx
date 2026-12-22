// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShipRow, TrainsSnapshot } from '../src/shared/trains.ts'
import { api } from '../src/web/api.ts'
import { useTrains } from '../src/web/use-trains.ts'

vi.mock('../src/web/api.ts', () => ({ api: { trains: vi.fn(), keptTrains: vi.fn() } }))
vi.mock('../src/web/changes.ts', () => ({ hearing: () => true }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const row = { key: 'acme/api#12', status: 'deploying' } as ShipRow
const kept: TrainsSnapshot = { source: 'acme/config/trains.json', lines: [], shipping: [row], readAt: '2026-12-15T09:00:00Z', error: null, kept: true }
const fresh: TrainsSnapshot = { ...kept, shipping: [{ ...row, status: 'live' }], readAt: '2026-12-15T12:00:00Z', kept: undefined }

describe('useTrains', () => {
  let root: Root
  let shown: TrainsSnapshot | null
  const onLive = vi.fn()

  function Probe() {
    shown = useTrains(false, onLive)[0]
    return null
  }

  beforeEach(() => {
    shown = null
    onLive.mockReset()
    root = createRoot(document.createElement('div'))
  })
  afterEach(() => act(() => root.unmount()))

  it('shows the last read from before until GitHub answers, and calls nothing in between news', async () => {
    let answer = (_: TrainsSnapshot) => {}
    vi.mocked(api.keptTrains).mockResolvedValue(kept)
    vi.mocked(api.trains).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await act(async () => root.render(<Probe />))
    expect(shown).toBe(kept)
    await act(async () => answer(fresh))
    expect(shown).toBe(fresh)
    expect(onLive).not.toHaveBeenCalled()
  })

  it('does not go back to the last read from before once GitHub has answered', async () => {
    let answer = (_: TrainsSnapshot) => {}
    vi.mocked(api.trains).mockResolvedValue(fresh)
    vi.mocked(api.keptTrains).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await act(async () => root.render(<Probe />))
    await act(async () => answer(kept))
    expect(shown).toBe(fresh)
  })
})
