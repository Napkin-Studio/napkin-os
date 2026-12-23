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

  // features/set-node.clan: the Set row is there only with flags.set on (the stage passes onSet), and adds a set.
  it('has a Set row only when the stage passes onSet (flags.set on)', async () => {
    off = canvasActions.register({ node: () => {}, board: () => {} })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const rowsWith = async (onSet?: () => void) => {
      await act(async () => root.render(createElement(CanvasToolbar, { chrome, ratio: '16:9', onNode: () => {}, onSet })))
      await act(async () => (host.querySelector('.tb-node') as HTMLButtonElement).click())
      const rows = [...document.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[]
      await act(async () => (host.querySelector('.tb-node') as HTMLButtonElement).click())
      return rows
    }
    expect((await rowsWith()).some((r) => r.hasAttribute('data-set-new'))).toBe(false)
    let added = 0
    const rows = await rowsWith(() => { added++ })
    const set = rows.filter((r) => r.hasAttribute('data-set-new'))
    expect(set).toHaveLength(1)
    expect(set[0].textContent).toBe('Setnew')
    expect(set[0].getAttribute('data-tip')).toBe('Build the event in 3D from a kit, then shoot it')
    await act(async () => (host.querySelector('.tb-node') as HTMLButtonElement).click())
    await act(async () => (document.querySelector('[data-set-new]') as HTMLButtonElement).click())
    expect(added).toBe(1)
    await act(async () => root.unmount())
  })
})
