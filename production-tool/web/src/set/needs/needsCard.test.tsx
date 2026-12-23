// @vitest-environment happy-dom
// The Producer's card at the two new endings of a build (features/producer-reads-all.clan): stopped at a cap, with what was
// built kept; and not started, since the site drawing was not read and nobody has said how big the site is. Then the person
// can read it again, or give the size and build at it.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SetRequirement } from '../../contracts/types'
import { newSet, type SetEntity } from '../model'
import type { BuildEnd } from './build'
import type { NeedStates, Tally } from './check'
import { UNDER } from './check'
import { NeedsCard } from './NeedsCard'
import type { NeedsAgent, NeedsRun } from './useNeeds'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
const type = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
const button = (words: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === words) as HTMLButtonElement | undefined

const GATE: SetRequirement = { rank: 'a1', what: 'Visitor gate', type: 'need', stage: 'site', basis: 'stated', kind: 'arch', count: 2 }
const unreadSite = (requirements: Record<string, SetRequirement>): SetEntity => ({
  ...newSet('Show'), requirements,
  reading: { at: '2026-12-22T00:00:00Z', key: 'k', sources: [{ name: 'Site plan 2026', kind: 'drawing', state: 'not_read', size: `${UNDER}, 1:1000`, why: 'Part of it was too much to read in the time there is.' }] },
})
const TALLY: Tally = { met: 0, partly: 0, missing: 1, unknown: 0, conflicts: 0, cannot: 0, of: 1 }
function agent(run: NeedsRun, more: Partial<NeedsAgent> = {}): NeedsAgent {
  const states: NeedStates = new Map([['r_gate', { status: 'missing', why: 'Nothing in the set stands for it.' }]]) as NeedStates
  return {
    run, busy: false, linked: 1, states, tally: TALLY, estimate: null, toRead: [], changed: false,
    look: vi.fn(), read: vi.fn(), build: vi.fn(), check: vi.fn(), stop: vi.fn(), dismiss: vi.fn(), edit: vi.fn(), add: vi.fn(), remove: vi.fn(), choose: vi.fn(), sized: vi.fn(async () => {}),
    ...more,
  }
}
const ended = (stop: BuildEnd['stop'], more: Partial<BuildEnd> = {}): NeedsRun => ({ phase: 'built', end: { stop, refused: [], notes: [], done: [], left: [], calls: 0, lost: 0, usd: 0, estimated: false, ...more } })

describe('the card, when the site drawing was not read', () => {
  it('asks first, instead of a Build button that would stop at once', () => {
    const needs = agent({ phase: 'read' })
    mount(createElement(NeedsCard, { set: unreadSite({ r_gate: GATE }), needs, onList: vi.fn() }))
    expect(button('Build it')).toBeUndefined()
    expect(host.querySelector('[data-needs-site]')!.textContent).toContain('“Site plan 2026” could not be read')
    click(button('Read it again')!)
    expect(needs.read).toHaveBeenCalledOnce()
  })

  it('offers no size of its own when the list has none, and builds at the size the person gives', async () => {
    const needs = agent({ phase: 'read' })
    mount(createElement(NeedsCard, { set: unreadSite({ r_gate: GATE }), needs, onList: vi.fn() }))
    const [w, d] = [...host.querySelectorAll<HTMLInputElement>('.sn-size input')]
    expect([w!.value, d!.value]).toEqual(['', ''])
    expect(button('Build at this size')!.disabled).toBe(true)
    type(w!, '300'); type(d!, '0')
    expect(button('Build at this size')!.disabled).toBe(true)
    type(d!, '200')
    await act(async () => { button('Build at this size')!.click() })
    expect(needs.sized).toHaveBeenCalledWith(300, 200)
    expect(needs.build).toHaveBeenCalledOnce()
  })

  it('offers the size the list gives, for the person to confirm', () => {
    const site: SetRequirement = { rank: 'a0', what: 'Show site', type: 'need', stage: 'site', basis: 'stated', w: 500, d: 400 }
    mount(createElement(NeedsCard, { set: unreadSite({ r_site: site, r_gate: GATE }), needs: agent({ phase: 'read' }), onList: vi.fn() }))
    expect([...host.querySelectorAll<HTMLInputElement>('.sn-size input')].map((i) => i.value)).toEqual(['500', '400'])
  })

  it('says so when a build did not start for it', () => {
    mount(createElement(NeedsCard, { set: unreadSite({ r_gate: GATE }), needs: agent(ended('site')), onList: vi.fn() }))
    expect(host.querySelector('[data-needs-end="site"] .sa-who')!.textContent).toBe('Nothing built yet: the site drawing was not read')
    expect(button('Read it again')).toBeDefined()
    expect(button('Go on building')).toBeUndefined()
  })
})

describe('the card, when a build stopped at its limit', () => {
  it('says what was kept and why it stopped, and offers to go on', () => {
    const set: SetEntity = { ...newSet('Show'), requirements: { r_gate: GATE } }
    const needs = agent(ended('limit', { error: 'It took 30 steps, the most one build may take.', done: ['site'] }))
    mount(createElement(NeedsCard, { set, needs, onList: vi.fn() }))
    expect(host.querySelector('[data-needs-end="limit"] .sa-who')!.textContent).toBe('It stopped at its limit. What was built is kept')
    expect(host.textContent).toContain('It took 30 steps, the most one build may take.')
    expect(host.textContent).not.toMatch(/\$\d/)
    click(button('Go on building')!)
    expect(needs.build).toHaveBeenCalledOnce()
  })
})
