// The plan view sees into tents (issue #558): a marquee is drawn see-through over what stands inside it, and a click
// on something inside it picks that, not the marquee.
import { expect, it } from 'vitest'
import type { Built, PlanIn, ViewState } from './engine'
import { buildItem, PlanView } from './planView'

it('a marquee is drawn see-through, and a click inside it picks the stand', () => {
  const alphas: number[] = []
  const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
    get: (t, k) => (k === 'fill' ? () => { alphas.push(t.globalAlpha as number) } : k in t ? t[k as string] : () => undefined),
    set: (t, k, v) => { t[k as string] = v; return true },
  })
  const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
  const items = [
    { id: 'stand', kind: 'stall', rank: 'a0', at: [5, 0], w: 3, d: 3, h: 3 },
    { id: 'hall', kind: 'tent', rank: 'a1', at: [0, 0], w: 30, d: 20, h: 8 },
  ]
  const plan = { name: 'T', site: { w: 60, d: 40 }, items, cameras: [] } as unknown as PlanIn
  const built = { items: new Map(items.map((i) => [i.id, buildItem(i as never)])), issues: [], people: 0, ms: 0 } as unknown as Built
  const v = new PlanView(canvas)
  v.resize(600, 400)
  v.draw(plan, built, { selected: [], hover: null, hidden: new Set(), ghost: null, issue: null, dark: false } as unknown as ViewState)
  expect(alphas).toEqual([1, 0.35])   // rows and stands first, the marquee over them
  const p = v.screen(5, 0), q = v.screen(-8, 0)
  expect(v.pick(p.x, p.y)).toBe('stand')
  expect(v.pick(q.x, q.y)).toBe('hall')
})

// An area and a keep-out are ground (features/set-production-kit.clan, issue #563): drawn as their outline, named, and picked.
it('an area has its name written on it, a keep-out is marked, and a click inside picks each', () => {
  const texts: string[] = []
  const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
    get: (t, k) => (k === 'fillText' ? (s: string) => { texts.push(s) } : k in t ? t[k as string] : () => undefined),
    set: (t, k, v) => { t[k as string] = v; return true },
  })
  const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
  const items = [
    { id: 'car_park', kind: 'area', rank: 'a0', label: 'Car park', zone: { at: [-15, 0], w: 20, d: 20 } },
    { id: 'lawn', kind: 'keep_out', rank: 'a1', zone: { at: [15, 0], w: 20, d: 20 } },
  ]
  const plan = { name: 'T', site: { w: 60, d: 40 }, items, cameras: [] } as unknown as PlanIn
  const built = { items: new Map(items.map((i) => [i.id, buildItem(i as never)])), issues: [], people: 0, ms: 0 } as unknown as Built
  const v = new PlanView(canvas)
  v.resize(600, 400)
  v.frame(null, plan.site, built)   // (a name is written only where its area is wide enough on the screen to hold it)
  v.draw(plan, built, { selected: [], hover: null, hidden: new Set(), ghost: null, issue: null, dark: false } as unknown as ViewState)
  expect(texts).toEqual(expect.arrayContaining(['Car park', 'Keep out']))
  const p = v.screen(-15, 0), q = v.screen(15, 0)
  expect(v.pick(p.x, p.y)).toBe('car_park')
  expect(v.pick(q.x, q.y)).toBe('lawn')
})
