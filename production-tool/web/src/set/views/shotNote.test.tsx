// @vitest-environment happy-dom
// UAT 2026-12-21 R45: two shots shared one note. The Note box kept the last shot's text when another shot was picked,
// and leaving it wrote that text into the shot now picked. Each shot's inspector is its own now.

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newSet, type SetEntity } from '../model'
import { ShotInspector } from './Shots'
import { shotsOf } from './shots'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const set = (): SetEntity => ({
  ...newSet('Cannes'), id: 'set_01K7A0000000000000000000ST',
  cameras: {
    shot_1: { name: 'Shot 1', pos: [0, 1.7, 20], look: [0, 1.7, 0], fov: 40, rank: 'a0', note: 'Arrival at golden hour' },
    shot_2: { name: 'Shot 2', pos: [5, 1.7, 20], look: [0, 1.7, 0], fov: 40, rank: 'a1' },
  },
} as SetEntity)

let host: HTMLDivElement | null = null
afterEach(() => { host?.remove(); host = null })

describe('the shot inspector', () => {
  it('shows each shot its own note, and never writes one shot\'s note into another', async () => {
    const s = set()
    const [one, two] = shotsOf(s)
    const changes: [string, Record<string, unknown>][] = []
    host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const show = (shot: typeof one) => act(() => root.render(createElement(ShotInspector, {
      set: s, shot: shot!, issues: [], looking: false, onLook: vi.fn(),
      onChange: (fields: Record<string, unknown>) => { changes.push([shot!.id, fields]) },
    })))
    const note = () => host!.querySelector('textarea[aria-label="Note"]') as HTMLTextAreaElement
    await show(one)
    expect(note().value).toBe('Arrival at golden hour')
    // pick Shot 2: its own (empty) note, and leaving the box changes nothing
    await show(two)
    expect(note().value).toBe('')
    await act(async () => { note().focus(); note().blur() })
    expect(changes).toEqual([])
    // a note typed on Shot 2 goes to Shot 2 only
    await act(async () => { note().focus(); note().value = 'Wide on the terrace'; note().blur() })
    expect(changes).toEqual([['shot_2', { note: 'Wide on the terrace' }]])
    // back on Shot 1: its own note, and leaving the box writes nothing to it
    await show(one)
    expect(note().value).toBe('Arrival at golden hour')
    await act(async () => { note().focus(); note().blur() })
    expect(changes).toHaveLength(1)
    act(() => root.unmount())
  })

  it('places the camera by numbers: where it stands and what it looks at, in metres (R46)', async () => {
    const s = set()
    const [one] = shotsOf(s)
    const changes: Record<string, unknown>[] = []
    host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(() => root.render(createElement(ShotInspector, { set: s, shot: one!, issues: [], looking: false, onLook: vi.fn(), onChange: (f: Record<string, unknown>) => { changes.push(f) } })))
    const field = (label: string) => [...host!.querySelectorAll('label.si-num')].find((l) => l.querySelector('.sr-only')?.textContent === label)!.querySelector('input') as HTMLInputElement
    expect(field('Stands at x in metres').value).toBe('0')
    expect(field('Looks at z in metres').value).toBe('0')
    const set3 = (el: HTMLInputElement, v: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => { field('Stands at x in metres').focus() })
    await act(async () => { set3(field('Stands at x in metres'), '-12.5') })
    await act(async () => { field('Stands at x in metres').blur() })
    expect(changes).toEqual([{ pos: [-12.5, 1.7, 20] }])
    // the point it looks at has a height of its own, so a shot can look up at a roof (#561)
    expect(field('Aim height in metres').value).toBe('1.7')
    await act(async () => { field('Aim height in metres').focus() })
    await act(async () => { set3(field('Aim height in metres'), '14') })
    await act(async () => { field('Aim height in metres').blur() })
    expect(changes[1]).toEqual({ look: [0, 14, 0] })
    act(() => root.unmount())
  })
})
