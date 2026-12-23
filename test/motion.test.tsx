// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Fold, useMovingRows, useSlidingRows } from '../src/web/motion.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ROW = 50
let root: Root
let host: HTMLElement
let slides: Map<string, string>
let folds: Keyframe[][]
let lit: string[]
let over: string[]
/** How far along every animation is, from 0 to 1. */
let progress: number

function Rows({ names }: { names: string[] }) {
  const body = useRef<HTMLTableSectionElement>(null)
  useSlidingRows(body)
  return (
    <table>
      <tbody ref={body}>
        {names.map((name) => (
          <tr key={name} data-flip={name} />
        ))}
      </tbody>
    </table>
  )
}

function Groups({ groups, view }: { groups: Record<string, string[]>; view?: string }) {
  const list = useRef<HTMLDivElement>(null)
  useMovingRows(list, view)
  return (
    <div ref={list}>
      {Object.entries(groups).flatMap(([group, names]) => [
        <p key={group} data-flip={group} />,
        ...names.map((name) => <button key={name} type="button" data-flip={name} data-group={group} />),
      ])}
    </div>
  )
}

async function draw(node: React.ReactNode) {
  await act(async () => root.render(node))
}

beforeEach(() => {
  slides = new Map()
  folds = []
  lit = []
  over = []
  progress = 1
  window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia
  // Rows are laid out by their place in the list, since the test page has no layout of its own.
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      return [...(this.parentElement?.children ?? [])].indexOf(this) * ROW
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 120 })
  HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    const name = this.dataset.flip
    if (!name) folds.push(frames)
    else if (frames[0]!.backgroundColor) lit.push(name)
    else {
      slides.set(name, String(frames[0]!.transform))
      if (frames[0]!.zIndex) over.push(name)
    }
    return { cancel() {}, effect: { getComputedTiming: () => ({ progress }) } } as unknown as Animation
  } as typeof HTMLElement.prototype.animate
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('useSlidingRows', () => {
  const stack = Array.from({ length: 14 }, (_, index) => `stack-${index}`)

  it('slides the rows under a long stack up when it closes', async () => {
    await draw(<Rows names={['above', ...stack, 'under', 'last']} />)
    await draw(<Rows names={['above', 'stack-0', 'under', 'last']} />)
    expect(slides.has('above')).toBe(false)
    // Thirteen rows went, which is further than a re-sorted row is allowed to travel.
    expect(slides.get('under')).toBe(`translateY(${13 * ROW}px)`)
    expect(slides.get('last')).toBe(`translateY(${13 * ROW}px)`)
  })

  it('moves a row a long way without a slide when the order changed', async () => {
    const names = Array.from({ length: 14 }, (_, index) => `row-${index}`)
    await draw(<Rows names={names} />)
    await draw(<Rows names={[...names.slice(1), names[0]!]} />)
    expect(slides.has('row-0')).toBe(false)
    expect(slides.get('row-1')).toBe(`translateY(${ROW}px)`)
  })
})

describe('useMovingRows', () => {
  it('carries a row to its new group over the ones that make room, and lights only that row', async () => {
    await draw(<Groups groups={{ waiting: ['a', 'b', 'c'], running: ['d'] }} />)
    await draw(<Groups groups={{ waiting: ['b', 'c'], running: ['d', 'a'] }} />)
    expect(slides.get('a')).toBe(`translateY(${-4 * ROW}px)`)
    expect(slides.get('b')).toBe(`translateY(${ROW}px)`)
    expect(slides.get('running')).toBe(`translateY(${ROW}px)`)
    expect(lit).toEqual(['a'])
    expect(over).toEqual(['a'])
  })

  it('lights a row whose heading passed it, though it kept its place among the rows', async () => {
    await draw(<Groups groups={{ waiting: ['a', 'b'], running: ['c'] }} />)
    await draw(<Groups groups={{ waiting: ['a'], running: ['b', 'c'] }} />)
    expect(lit).toEqual(['b'])
  })

  it('sets off again from where a row had got to', async () => {
    await draw(<Groups groups={{ all: ['a', 'b'] }} />)
    await draw(<Groups groups={{ all: ['b', 'a'] }} />)
    expect(slides.get('b')).toBe(`translateY(${ROW}px)`)
    progress = 0.5
    await draw(<Groups groups={{ all: ['a', 'b'] }} />)
    expect(slides.get('b')).toBe(`translateY(${-ROW / 2}px)`)
  })

  it('carries nothing when the user picks another way to look at the list', async () => {
    await draw(<Groups view="state" groups={{ waiting: ['a'], running: ['b'] }} />)
    await draw(<Groups view="machine" groups={{ mac: ['b', 'a'] }} />)
    expect(slides.size).toBe(0)
    expect(lit).toEqual([])
  })

  it('keeps the focus on a row that changes group', async () => {
    await draw(<Groups groups={{ waiting: ['a', 'b'], running: ['c'] }} />)
    host.querySelector<HTMLElement>('[data-flip="a"]')!.focus()
    await draw(<Groups groups={{ waiting: ['b'], running: ['c', 'a'] }} />)
    expect((document.activeElement as HTMLElement).dataset.flip).toBe('a')
  })
})

describe('Fold', () => {
  it('stays on the page while it closes, then goes', async () => {
    vi.useFakeTimers()
    await draw(
      <Fold open>
        <p>Inside</p>
      </Fold>,
    )
    expect(folds).toHaveLength(0)
    await draw(
      <Fold open={false}>
        <p>Inside</p>
      </Fold>,
    )
    expect(host.textContent).toBe('Inside')
    expect(folds.at(-1)?.[1]).toMatchObject({ height: '0px' })
    await act(async () => vi.advanceTimersByTime(250))
    expect(host.textContent).toBe('')
    await draw(
      <Fold open>
        <p>Inside</p>
      </Fold>,
    )
    expect(folds.at(-1)?.[0]).toMatchObject({ height: '0px' })
    expect(folds.at(-1)?.[1]).toMatchObject({ height: '120px' })
  })

  it('keeps what is inside when asked to, hidden', async () => {
    vi.useFakeTimers()
    await draw(
      <Fold open={false} keep>
        <p>Inside</p>
      </Fold>,
    )
    expect(host.querySelector('.fold-box')?.hasAttribute('hidden')).toBe(true)
    await draw(
      <Fold open keep>
        <p>Inside</p>
      </Fold>,
    )
    expect(host.querySelector('.fold-box')?.hasAttribute('hidden')).toBe(false)
    await draw(
      <Fold open={false} keep>
        <p>Inside</p>
      </Fold>,
    )
    expect(host.querySelector('.fold-box')?.hasAttribute('hidden')).toBe(false)
    await act(async () => vi.advanceTimersByTime(250))
    expect(host.querySelector('.fold-box')?.hasAttribute('hidden')).toBe(true)
  })
})
