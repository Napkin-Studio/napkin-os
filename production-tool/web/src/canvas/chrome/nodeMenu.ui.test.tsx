// @vitest-environment happy-dom
// + Node's From Napkin row (features/pt-from-napkin-any.clan; owner, UAT 2026-12-14: one button, three options): one row for a
// brief, a research or an Ideation board, opening Assets › From Napkin; the brief-only row is gone.

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { canvasActions } from './actions'
import { CanvasToolbar } from './CanvasChrome'
import type { CanvasChrome } from './controls'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chrome: CanvasChrome = { tool: () => 'select', setTool: () => {}, zoom: () => 1, zoomBy: () => {}, fitAll: () => {}, fitRect: () => {}, onChange: () => () => {}, setPen: () => {} }

let off: (() => void) | null = null
afterEach(() => { off?.(); off = null; document.body.innerHTML = '' })

describe('+ Node', () => {
  // features/audio-studio.clan, behind config flags.sound.
  it('offers a Radio ad only with sound on', async () => {
    const made: string[] = []
    off = canvasActions.register({ node: (k) => { made.push(k) }, board: () => {} })
    let close = async () => {}
    const rowsWith = async (sound?: boolean) => {
      await close()
      document.body.innerHTML = ''
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      close = async () => { await act(async () => root.unmount()) }
      await act(async () => root.render(createElement(CanvasToolbar, { chrome, ratio: '16:9', onNode: () => {}, ...(sound === undefined ? {} : { sound }) })))
      await act(async () => (host.querySelector('.tb-node') as HTMLButtonElement).click())
      return [...document.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[]
    }
    expect((await rowsWith()).some((r) => /radio/i.test(r.textContent ?? ''))).toBe(false)
    expect((await rowsWith(false)).some((r) => /radio/i.test(r.textContent ?? ''))).toBe(false)
    const row = (await rowsWith(true)).find((r) => /radio/i.test(r.textContent ?? ''))!
    expect(row.textContent).toBe('Radionew')
    await act(async () => row.click())
    expect(made).toEqual(['radio'])
    await close()
  })

  it('has one From Napkin row (a brief, research or board) that opens From Napkin', async () => {
    off = canvasActions.register({ node: () => {}, board: () => {} })
    let opened = 0
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(CanvasToolbar, { chrome, ratio: '16:9', onNode: () => {}, onBrief: () => { opened++ }, onAssets: () => {} })))
    await act(async () => (host.querySelector('.tb-node') as HTMLButtonElement).click())
    const rows = [...document.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[]
    const napkin = rows.filter((r) => r.textContent?.includes('From Napkin'))
    expect(napkin).toHaveLength(1)
    expect(napkin[0].textContent).toBe('From Napkin…a brief, research or board')
    expect(rows.some((r) => /Brief Maker/.test(r.textContent ?? ''))).toBe(false)
    await act(async () => napkin[0].click())
    expect(opened).toBe(1)
    await act(async () => root.unmount())
  })
})
