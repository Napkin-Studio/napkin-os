// @vitest-environment happy-dom
// "Claude may add pictures" in the send tray (features/pt-link-anything.clan; the owner's manual mode, 2026-12-10): on by
// default, remembered with the app's choices (AppUi, not the project's), off by a click, and it waits while a send runs.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import { SnapshotStore } from '../doc/store'
import { initialUi, splitUi, type UiState } from '../doc/ui'
import { AddPicturesSwitch } from './AddPicturesSwitch'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

function mount(busy = false) {
  const ui = new SnapshotStore<UiState>(initialUi())
  const el = document.createElement('div')
  document.body.appendChild(el)
  act(() => {
    root = createRoot(el)
    root.render(createElement(ServicesContext.Provider, { value: { ui } as unknown as Services }, createElement(AddPicturesSwitch, { busy })))
  })
  return { el, ui }
}

describe('the send tray\'s "Claude may add pictures"', () => {
  it('is on by default, turns off and on again, and is kept as the person\'s, not the project\'s', async () => {
    const { el, ui } = mount()
    const sw = () => el.querySelector<HTMLButtonElement>('button[role="switch"]')!
    expect(sw().getAttribute('aria-checked')).toBe('true')
    expect(el.textContent).toContain('Claude may add pictures')
    await act(async () => { sw().click() })
    expect(ui.get().mayAddPictures).toBe(false)
    expect(sw().getAttribute('aria-checked')).toBe('false')
    expect(el.textContent).toContain('Off: only what you named, linked or said goes.')
    expect(splitUi(ui.get()).app).toHaveProperty('mayAddPictures', false)
    expect(splitUi(ui.get()).project).not.toHaveProperty('mayAddPictures')
    await act(async () => { sw().click() })
    expect(ui.get().mayAddPictures).toBeUndefined()
    expect(sw().getAttribute('aria-checked')).toBe('true')
  })

  it('waits while a send is under way, and says why', () => {
    const { el } = mount(true)
    const sw = el.querySelector<HTMLButtonElement>('button[role="switch"]')!
    expect(sw.disabled).toBe(true)
    expect(sw.title).toBe('Sending: change it for the next one')
  })
})
