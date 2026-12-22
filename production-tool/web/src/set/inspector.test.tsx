// @vitest-environment happy-dom
// The inspector as a person reads it (UAT 2026-12-21: #529 raw JSON and every item in every list, #532 a bound shown as
// a new prop's offset).

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SCHEMAS } from '../../../set-engine/src/plan/schema'
import { Inspector, type InspectorActions } from './Inspector'
import { newSet, type SetEntity } from './model'
import { buildItem, defaultItem } from './planView'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const set = {
  ...newSet('Show'),
  items: {
    main: { kind: 'stage', label: 'Evening stage', at: [15, 1], rank: 'a0' },
    walk: { kind: 'path', label: 'Arrival walk', points: [[0, 0], [0, 40]], rank: 'a1' },
    guests: { kind: 'crowd_zone', label: 'Guests', zone: { at: [15, 30], w: 20, d: 10 }, n: 100, face: [15, 1], rank: 'a2' },
    prop_1: { ...defaultItem('prop', [40, 40]), rank: 'a3' },
    totem: { kind: 'prop', at: [50, 40], face: { toward: [15, 1] }, attach: 'main.roof', rank: 'a4' },
  },
} as unknown as SetEntity
const built = { items: new Map(Object.entries(set.items).map(([id, it]) => [id, buildItem({ ...it, id })])), issues: [], people: 0, ms: 0 }

let root: Root | null = null
let host: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); host.remove() })

const show = (id: string) => {
  const setFields = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(createElement(Inspector, { set, ids: [id], built, schemaOf: (k: string) => SCHEMAS[k] ?? null, actions: { setFields } as unknown as InspectorActions })))
  return setFields
}
const select = (label: string) => host.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement
const words = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent)
const choose = (s: HTMLSelectElement, value: string) => act(() => { s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })) })

describe('the inspector', () => {
  it('a new prop: no bound shown as if it were a value (#532)', () => {
    show('prop_1')
    const offset = [...host.querySelectorAll('label.si-num')].find((l) => l.textContent!.startsWith('Offset along'))!.querySelector('input')!
    expect(offset.value).toBe('')
    for (const i of host.querySelectorAll('input')) expect(i.placeholder, i.placeholder).not.toMatch(/\d/)
  })

  it('a crowd facing a spot names what is there, with a picker, and never shows JSON (#529)', () => {
    const setFields = show('guests')
    const face = select('Faces')
    expect(face.selectedOptions[0]!.textContent).toBe('A spot at Evening stage')
    expect(host.textContent).not.toMatch(/[{[]/)
    expect(words(face)).toContain('Evening stage')
    expect(words(face)).not.toContain('Arrival walk')
    choose(face, 'item:main')
    expect(setFields).toHaveBeenCalledWith({ face: 'main' })
  })

  it('a structure facing a spot: the same picker, writing the form a structure takes', () => {
    const setFields = show('totem')
    expect(host.textContent).not.toContain('toward')
    expect(select('Faces').selectedOptions[0]!.textContent).toBe('A spot at Evening stage')
    choose(select('Faces'), 'item:main')
    expect(setFields).toHaveBeenLastCalledWith({ face: { toward: 'main' } })
    choose(select('Faces'), 'dir:north')
    expect(setFields).toHaveBeenLastCalledWith({ face: 'north' })
  })

  it('On, Attached to and Hangs from list only what can hold it (#529)', () => {
    const setFields = show('prop_1')
    for (const l of ['On', 'Attached to', 'Hangs from']) {
      expect(words(select(l)), l).toEqual(['None', 'Evening stage', 'totem'])
    }
    choose(select('Hangs from'), 'main.roof')
    expect(setFields).toHaveBeenCalledWith({ hang: 'main.roof' })
  })

  it('a part of an item is named, not shown as a code', () => {
    show('totem')
    expect(select('Attached to').selectedOptions[0]!.textContent).toBe('Evening stage, roof')
  })
})
