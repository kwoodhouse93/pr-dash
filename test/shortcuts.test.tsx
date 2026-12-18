// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { Shortcuts } from '../src/web/shortcuts.tsx'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

function render() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root?.render(
      <>
        <table className="prs">
          <tbody>
            {['a', 'b', 'c'].map((id) => (
              <tr key={id} data-row={id}>
                <td>
                  <button type="button" className="row-menu">
                    Menu {id}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className="elsewhere">
          Elsewhere
        </button>
        <Shortcuts open={false} onOpen={() => {}} onClose={() => {}} />
      </>,
    ),
  )
  Element.prototype.scrollIntoView = () => {}
}

function marked(): string[] {
  return [...document.querySelectorAll<HTMLElement>('tr[data-cursor]')].map((row) => row.dataset.row ?? '')
}

function press(element: Element) {
  act(() => {
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  })
}

function key(name: string) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
  })
}

describe('row marking', () => {
  it('marks a row pressed with the mouse, and keys move on from it', () => {
    render()
    press(document.querySelector('tr[data-row="b"] .row-menu') as Element)
    expect(marked()).toEqual(['b'])
    key('j')
    expect(marked()).toEqual(['c'])
  })

  it('keeps the mark when something outside the rows is pressed', () => {
    render()
    press(document.querySelector('tr[data-row="a"] td') as Element)
    press(document.querySelector('.elsewhere') as Element)
    expect(marked()).toEqual(['a'])
  })
})
