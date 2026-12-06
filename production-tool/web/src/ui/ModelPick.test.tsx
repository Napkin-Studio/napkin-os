// @vitest-environment happy-dom
// Auto in the model menu (features/claude-layer.clan item 13): its first item where it is offered, the menu starts on it,
// the chip reads "Auto", and a model picked here stays the pick (the routed default too). No price, ever.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONFIGS } from '../contracts/load'
import type { Config } from '../contracts/types'
import type { ModelPickValue } from '../capabilities'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let config: Config = CONFIGS.live
vi.mock('../app/context', () => ({ useConfig: () => ({ config }) }))

const { ModelPick } = await import('./ModelPick')
const { shownPick } = await import('../capabilities')

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  config = CONFIGS.live
})

function render(op: 'frame' | 'view', value: ModelPickValue | undefined, onChange: (c: ModelPickValue) => void) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(createElement(ModelPick, { op, value, onChange })))
  return host
}

describe('Auto in the model menu', () => {
  it('starts on Auto where it is offered: the chip reads Auto, and Auto is the first item, with its line', () => {
    const picked: ModelPickValue[] = []
    const host = render('frame', undefined, (c) => picked.push(c))
    const chip = host.querySelector('.modelchip')!
    expect(chip.textContent).toContain('Auto')
    expect(chip.querySelector('.pmark-auto')?.textContent).toBe('a')
    act(() => (chip as HTMLButtonElement).click())
    const items = [...document.querySelectorAll('.modelmenu [role="menuitem"]')]
    expect(items[0].textContent).toContain('Auto')
    expect(items[0].textContent).toContain('Dex picks the model for this job')
    expect(items[0].getAttribute('aria-current')).toBe('true')
    // The routed default picked by name stays a pick, never Auto.
    act(() => (items[1] as HTMLButtonElement).click())
    expect(picked).toEqual([{ provider: 'runway', model: 'gemini_image3_pro' }])
    expect(document.body.textContent ?? '').not.toMatch(/\$|credit/i)
  })

  it('a model picked shows by name; Auto is not offered with the flag off, nor on an op Dex does not pick for', () => {
    const host = render('frame', { provider: 'runway', model: 'gemini_image3.1_flash' }, () => {})
    expect(host.querySelector('.modelchip')!.textContent).toContain('Gemini 3.1 Flash')
    act(() => root!.unmount())
    config = { ...CONFIGS.live, flags: { ...CONFIGS.live.flags, autoModel: false } }
    const off = render('frame', undefined, () => {})
    expect(off.querySelector('.modelchip')!.textContent).not.toContain('Auto')
    expect(shownPick(undefined, false)).toBeUndefined()
    expect(shownPick('auto', false)).toBeUndefined()
    expect(shownPick(undefined, true)).toBe('auto')
  })
})
