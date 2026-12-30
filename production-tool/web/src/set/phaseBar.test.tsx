// @vitest-environment happy-dom
// The phase bar and the inspector's two phase controls as a person uses them (features/set-phases.clan; issue #559).

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SCHEMAS } from '../../../set-engine/src/plan/schema'
import { Inspector, type InspectorActions } from './Inspector'
import { Outliner } from './LeftPanel'
import { newSet, type SetEntity } from './model'
import { PhaseBar } from './PhaseBar'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const set = {
  ...newSet('Show'),
  phases: { wk1: { rank: 'a', name: 'Week 1', start: '2027-06-01', end: '2027-06-07' }, wk2: { rank: 'b', name: 'Week 2' }, show: { rank: 'c', name: 'Show' } },
  items: {
    track: { kind: 'path', label: 'Trackway', points: [[0, 0], [0, 40]], rank: 'a0', phase_in: 'wk1' },
    hall: { kind: 'tent', label: 'Food hall', at: [15, 1], w: 20, d: 10, rank: 'a1', phase_in: 'wk2' },
    crane: { kind: 'prop', label: 'Crane', at: [30, 1], rank: 'a2', phase_in: 'wk1', phase_out: 'show' },
    bar: { kind: 'stall', label: 'Bar', at: [40, 1], rank: 'a3' },
  },
} as unknown as SetEntity

let root: Root | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); host.remove(); document.body.innerHTML = '' })
const mount = (el: ReturnType<typeof createElement>) => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(el))
}
const click = (el: Element) => act(() => { (el as HTMLElement).click() })
const choose = (s: HTMLSelectElement, value: string) => act(() => { s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })) })

describe('the phase bar', () => {
  it('lists All and the phases in order, each with its dates and what stands in it, All by default', () => {
    mount(createElement(PhaseBar, { set, phase: null, onPhase: vi.fn(), onChange: vi.fn() }))
    const radios = [...host.querySelectorAll('[role="radio"]')]
    expect(radios.map((r) => r.querySelector('b')!.textContent)).toEqual(['All', 'Week 1', 'Week 2', 'Show'])
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true')
    expect(radios[0]!.textContent).toContain('4 items')
    expect(radios[1]!.textContent).toContain('1 Jun – 7 Jun · 3 standing')
    expect(radios[2]!.textContent).toContain('4 standing')
    expect(radios[3]!.textContent).toContain('3 standing')
  })
  it('picks a phase, and picking it again goes back to All', () => {
    const onPhase = vi.fn()
    mount(createElement(PhaseBar, { set, phase: 'wk2', onPhase, onChange: vi.fn() }))
    expect(host.querySelector('[data-phase="wk2"]')!.getAttribute('aria-checked')).toBe('true')
    click(host.querySelector('[data-phase="show"]')!)
    click(host.querySelector('[data-phase="wk2"]')!)
    click(host.querySelector('[data-phase="all"]')!)
    expect(onPhase.mock.calls.map((c) => c[0])).toEqual(['show', null, null])
  })
  it('Edit renames, dates, reorders, adds and removes, each as one write', () => {
    const onChange = vi.fn()
    mount(createElement(PhaseBar, { set, phase: null, onPhase: vi.fn(), onChange }))
    click(host.querySelector('.sv-phaseedit')!)
    const row = (id: string) => document.querySelector(`[data-phase-row="${id}"]`)!
    const name = row('wk2').querySelector('input[type="text"]') as HTMLInputElement
    act(() => { name.focus(); name.value = 'Marquees'; name.blur() })
    click(row('wk2').querySelector('[aria-label="Move Week 2 earlier"]')!)
    click(row('show').querySelector('[aria-label="Remove Show"]')!)
    click([...document.querySelectorAll('.sv-phaseacts button')].find((b) => b.textContent === '+ Phase')!)
    const calls = onChange.mock.calls as [{ id: string; name: string }[], string][]
    expect(calls[0]![0].map((p) => p.name)).toEqual(['Week 1', 'Marquees', 'Show'])
    expect(calls[0]![1]).toBe('rename the phase "Week 2" to "Marquees"')
    expect(calls[1]![0].map((p) => p.id)).toEqual(['wk2', 'wk1', 'show'])
    expect(calls[2]![0].map((p) => p.id)).toEqual(['wk1', 'wk2'])
    expect(calls[3]![0].map((p) => p.id)).toEqual(['wk1', 'wk2', 'show', 'phase_4'])
    expect(row('show').querySelector('[aria-label="Remove Show"]')!.getAttribute('title')).toMatch(/1 item names it/)
  })
})

describe('the inspector\'s phases', () => {
  const show = (ids: string[]) => {
    const setPhase = vi.fn()
    mount(createElement(Inspector, { set, ids, built: null, schemaOf: (k: string) => SCHEMAS[k] ?? null, actions: { setPhase, setFields: vi.fn() } as unknown as InspectorActions }))
    return setPhase
  }
  const select = (label: string) => host.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement
  const words = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent)

  it('one item: the phase it goes in, and only later phases to come out in', () => {
    const setPhase = show(['hall'])
    expect(select('Goes in').value).toBe('wk2')
    expect(words(select('Goes in'))).toEqual(['Week 1 (from the start)', 'Week 2', 'Show'])
    expect(words(select('Comes out'))).toEqual(['Stays to the end', 'In Show'])
    choose(select('Comes out'), 'show')
    choose(select('Goes in'), 'wk1')
    expect(setPhase.mock.calls.map((c) => c[0])).toEqual([{ phase_out: 'show' }, { phase_in: undefined }])
    // the generated fields do not show the two as raw text boxes
    expect(host.querySelector('[title="phase_in"]')).toBeNull()
  })
  it('an item with no phase stands from the start; one moved past its coming out stays to the end', () => {
    expect(show(['bar'])).toBeDefined()
    expect(select('Goes in').value).toBe('wk1')
    expect(select('Comes out').value).toBe('')
    act(() => root!.unmount()); host.remove()
    const setPhase = show(['crane'])
    expect(select('Comes out').value).toBe('show')
    choose(select('Goes in'), 'show')
    expect(setPhase).toHaveBeenCalledWith({ phase_in: 'show', phase_out: undefined })
  })
  it('several items at once: Mixed until one phase is picked for all', () => {
    const setPhase = show(['track', 'hall', 'bar'])
    expect(host.querySelector('.si-phases')!.textContent).toContain('3 items')
    expect(words(select('Goes in'))[0]).toBe('Mixed')
    choose(select('Goes in'), 'wk2')
    expect(setPhase).toHaveBeenCalledWith({ phase_in: 'wk2' })
  })
})

describe('the outliner in a phase', () => {
  it('dims what does not stand in the phase shown and marks each item\'s phase', () => {
    mount(createElement(Outliner, { set, built: null, selected: [], hidden: new Set<string>(), away: new Set(['hall']), groups: null,
      actions: { select: vi.fn(), frame: vi.fn(), togglePin: vi.fn(), toggleHide: vi.fn(), rename: vi.fn() } }))
    expect(host.querySelector('[data-item="hall"]')!.className).toContain('away')
    expect(host.querySelector('[data-item="track"]')!.className).not.toContain('away')
    expect(host.querySelector('[data-item="crane"] .sl-phase')!.getAttribute('title')).toBe('Week 1 → out in Show')
    expect(host.querySelector('[data-item="bar"] .sl-phase')).toBeNull()
  })
})

describe('the date scrubber (features/set-phases-more.clan)', () => {
  it('shows when two or more phases have dates; dragging a day shows the phase standing then', () => {
    const onPhase = vi.fn()
    const dated = { ...set, phases: { ...set.phases, wk2: { rank: 'b', name: 'Week 2', start: '2027-06-10', end: '2027-06-12' } } } as unknown as SetEntity
    mount(createElement(PhaseBar, { set: dated, phase: null, onPhase, onChange: vi.fn() }))
    const range = host.querySelector('.sv-scrub input[type="range"]') as HTMLInputElement
    expect(host.querySelector('[data-set-scrubday]')!.textContent).toBe('Drag to pick a day')
    const day = (iso: string) => String(Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000))
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, day('2027-06-08'))
      range.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onPhase).toHaveBeenLastCalledWith('wk1')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, day('2027-06-09'))
      range.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onPhase).toHaveBeenLastCalledWith('wk1')
  })

  it('is not there when fewer than two phases have dates', () => {
    mount(createElement(PhaseBar, { set, phase: null, onPhase: vi.fn(), onChange: vi.fn() }))
    expect(host.querySelector('.sv-scrub')).toBeNull()
  })
})
