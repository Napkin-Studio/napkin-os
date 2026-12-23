// @vitest-environment happy-dom
// The Shots picker and the Claude decides switch in the Storyboard band (features/pt-step-controls.clan, phase 1; mock
// pt-step-controls-v1 band-off, band-refused, states): every state of each control. On, the picker is off with its reason;
// off, Auto or an exact count; a count that cannot fit is dashed, and picked it is refused with the two fixes; a count under
// the clip model's shortest clip is allowed with a warning; while a plan runs, both wait for the next press.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StepSwitch } from '../ui/StepSwitch'
import { CLAUDE_COUNTS, ShotsPicker } from './ShotsPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const VEO = { label: 'Veo 3.1', shortestS: 4, longestS: 8 }

function mount(props: Partial<Parameters<typeof ShotsPicker>[0]> = {}) {
  const onPick = vi.fn()
  const onLength = vi.fn()
  const el = document.createElement('div')
  document.body.appendChild(el)
  act(() => {
    root = createRoot(el)
    root.render(createElement(ShotsPicker, { count: undefined, targetS: 15, clip: VEO, decides: false, onPick, onLength, ...props }))
  })
  const button = () => el.querySelector<HTMLButtonElement>('.sb-shots')!
  const open = () => act(() => { button().click() })
  const pop = () => document.querySelector<HTMLElement>('.shots-pop')
  const num = (label: string) => [...pop()!.querySelectorAll<HTMLButtonElement>('.shots-nums > button')].find((b) => b.textContent === label)!
  return { el, onPick, onLength, button, open, pop, num }
}

describe('the Shots picker', () => {
  it('with Producer decides on, shows "Shots · Producer", off, with the reason', () => {
    const { button } = mount({ decides: true, count: 6 })
    expect(button().textContent).toBe('Shots Producer')
    expect(button().disabled).toBe(true)
    expect(button().title).toBe(CLAUDE_COUNTS)
  })

  it('off: Auto by default; picking a count writes it, Auto clears it', () => {
    const { button, open, pop, num, onPick } = mount()
    expect(button().textContent).toBe('Shots Auto')
    open()
    expect(pop()!.textContent).toContain('Shots in this film')
    expect(pop()!.querySelector('.shots-auto')!.getAttribute('aria-pressed')).toBe('true')
    act(() => { num('6').click() })
    expect(onPick).toHaveBeenLastCalledWith(6)
  })

  it('a count that fits says so; one under the clip model\'s shortest clip warns, with the clip model', () => {
    const fits = mount({ count: 3 })
    fits.open()
    expect(fits.pop()!.querySelector('.shots-msg')!.textContent).toBe('3 shots in 15 s, 5 s each.')
    act(() => root?.unmount()); document.body.innerHTML = ''
    const warn = mount({ count: 8 })
    expect(warn.button().className).toContain('warn')
    warn.open()
    expect(warn.num('8').className).toBe('on')
    expect(warn.pop()!.querySelector('.shots-msg.warn')!.textContent).toBe('8 shots in 15 s is 1.9 s each. Veo 3.1 makes clips of 4 s at least, so each clip is made 4 s long and cut to fit.')
  })

  it('counts that cannot fit are dashed; a picked one is refused with the two fixes as buttons', () => {
    const { button, open, pop, num, onPick, onLength } = mount({ count: 8, targetS: 6 })
    expect(button().className).toContain('bad')
    open()
    expect(num('10').className).toBe('off')
    expect(num('10').title).toBe('10 shots don’t fit in 6 s')
    expect(num('12').className).toBe('off')
    expect(num('6').className).toBe('')
    expect(num('8').className).toBe('bad')
    const msg = pop()!.querySelector('.shots-msg.bad')!
    expect(msg.textContent).toContain('8 shots in 6 s is under a second each. A shot runs 1 to 10 s.')
    const fixes = [...msg.querySelectorAll<HTMLButtonElement>('button')]
    expect(fixes.map((b) => b.textContent)).toEqual(['Make it 8 s', '6 shots'])
    act(() => { fixes[1].click() })
    expect(onPick).toHaveBeenLastCalledWith(6)
    act(() => { fixes[0].click() })
    expect(onLength).toHaveBeenLastCalledWith(8)
  })

  it('Other… takes any count from 2 to 24, and ignores one outside', () => {
    const { open, pop, onPick } = mount()
    open()
    act(() => { [...pop()!.querySelectorAll<HTMLButtonElement>('.shots-nums > button')].at(-1)!.click() })
    const input = pop()!.querySelector<HTMLInputElement>('input')!
    const type = (v: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    type('30')
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(onPick).not.toHaveBeenCalled()
    act(() => { [...pop()!.querySelectorAll<HTMLButtonElement>('.shots-nums > button')].at(-1)!.click() })
    const again = pop()!.querySelector<HTMLInputElement>('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(again, '16')
      again.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => { again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(onPick).toHaveBeenLastCalledWith(16)
  })

  it('waits while a plan runs', () => {
    const { button } = mount({ count: 6, targetS: 30, busy: true })
    expect(button().disabled).toBe(true)
    expect(button().title).toBe('Planning: change it for the next plan')
  })
})

describe('the Producer decides switch', () => {
  function sw(on: boolean, busy = false) {
    const onChange = vi.fn()
    const el = document.createElement('div')
    document.body.appendChild(el)
    act(() => { root = createRoot(el); root.render(createElement(StepSwitch, { id: 'x', on, busy, onChange })) })
    return { el, onChange, button: el.querySelector<HTMLButtonElement>('button[role="switch"]')! }
  }

  it('on and off say what they do, and a click flips it', () => {
    const on = sw(true)
    expect(on.button.getAttribute('aria-checked')).toBe('true')
    expect(on.el.textContent).toBe('Producer decides')
    expect(on.button.title).toMatch(/^On: The Producer decides how many shots/)
    act(() => { on.button.click() })
    expect(on.onChange).toHaveBeenCalledWith(false)
    act(() => root?.unmount()); document.body.innerHTML = ''
    const off = sw(false)
    expect(off.button.getAttribute('aria-checked')).toBe('false')
    expect(off.button.title).toMatch(/^Off: only what you set and link/)
  })

  it('waits while the step\'s job is sending', () => {
    const { button } = sw(false, true)
    expect(button.disabled).toBe(true)
    expect(button.title).toBe('Sending: change it for the next press')
  })
})
