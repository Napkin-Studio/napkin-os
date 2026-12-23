// The drawing under the plan (features/set-underlay.clan; issues #550, #551): its geometry (a pixel to the ground and
// back, with a turn), the scale from two clicks and a known length, each write as one undo step, that no plan leaving
// the room carries it (the engine, a still, the Producer's plan), what the Producer is told instead (the picture as the
// site map, with sitePlan), and that the Plan view draws it and its snapshot does not.

import { describe, expect, it } from 'vitest'
import type { Link, ProductionDocument } from '../contracts/types'
import { loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { MAYA, modelStore } from '../test/model'
import { setPlanRows } from '../ui/sendRows'
import { planOf } from './agent/diff'
import { setPlanRefs } from './agent/jobs'
import type { Built, PlanIn, ViewState } from './engine'
import { addSetEntity, changeSet, newSet, planSite, setOf, toPlan, type SetEntity, type Vec2 } from './model'
import { buildItem, PlanView } from './planView'
import { refsToSend } from './refs'
import {
  calibrate, changeUnderlay, fitUnderlay, groundToPx, isCalibrated, onUnderlay, putUnderlay, pxToGround, removeUnderlay, sitePlanOf, underlayCorners, underlayOf,
  underlaySize, underlayWords, withWidth, type SetUnderlay,
} from './underlay'
import { planKey, refsNamed, studioPlan } from './views/plan'

const REF = 'ref_01K7A0000000000000000000SP'
const near = (a: Vec2, b: Vec2, digits = 6) => { expect(a[0]).toBeCloseTo(b[0], digits); expect(a[1]).toBeCloseTo(b[1], digits) }
const U: SetUnderlay = { ref: REF, px: [1000, 800], m_per_px: 0.5, at: [10, -20], yaw: 0, opacity: 0.6 }

describe('the drawing’s place on the ground', () => {
  it('a new one fits the site, in the middle, unturned, not to scale yet', () => {
    const u = fitUnderlay(REF, [2000, 1000], { w: 300, d: 220 })
    expect(u).toEqual({ ref: REF, px: [2000, 1000], m_per_px: 0.15, at: [0, 0], yaw: 0, opacity: 0.6 })
    expect(underlaySize(u)).toEqual([300, 150])
    expect(isCalibrated(u)).toBe(false)
    // a tall picture fits by its height
    expect(fitUnderlay(REF, [500, 2200], { w: 300, d: 220 }).m_per_px).toBe(0.1)
  })
  it('a pixel lies on the ground by the scale and the middle; x runs east and y down the picture runs south', () => {
    near(pxToGround(U, [500, 400]), [10, -20])
    near(pxToGround(U, [0, 0]), [-240, -220])
    near(pxToGround(U, [1000, 800]), [260, 180])
    near(groundToPx(U, [260, 180]), [1000, 800])
    expect(underlayCorners(U)).toEqual([[-240, -220], [260, -220], [260, 180], [-240, 180]])
    expect(underlayWords(U)).toBe('500 × 400 m')
  })
  it('it turns as an item turns: at 90 its bottom edge lies to the east', () => {
    const t: SetUnderlay = { ...U, at: [0, 0], yaw: 90, px: [100, 40], m_per_px: 1 }
    const [tl, tr, br, bl] = underlayCorners(t)
    near(tl!, [-20, 50]); near(tr!, [-20, -50]); near(br!, [20, -50]); near(bl!, [20, 50])
    for (const p of [[0, 0], [37, 12], [100, 40]] as Vec2[]) near(groundToPx(t, pxToGround(t, p)), p)
    expect(onUnderlay(t, [19, 0])).toBe(true)
    expect(onUnderlay(t, [21, 0])).toBe(false)   // 20 m either side of the middle, east to west, once turned
    expect(onUnderlay(t, [0, 49])).toBe(true)
  })
})

describe('setting the scale', () => {
  it('two clicks and a known length: a 75 m hall drawn 43 m long at the fitted scale makes the drawing 1.74 times bigger, and the first point stays', () => {
    // the hall's ends as clicked on the ground at the fitted scale: 43 m apart
    const a: Vec2 = [-50, 30], b: Vec2 = [-7, 30]
    const pa = groundToPx(U, a)
    const next = calibrate(U, a, b, 75)!
    expect(next.m_per_px).toBeCloseTo(0.5 * (75 / 43), 6)
    near(pxToGround(next, pa), a, 1)                       // the first point did not move (its middle is kept to the centimetre)
    const pb = groundToPx(U, b)
    const [bx, bz] = pxToGround(next, pb)
    expect(Math.hypot(bx - a[0], bz - a[1])).toBeCloseTo(75, 1)   // the hall is 75 m now
    expect(next.cal).toEqual({ a: [380, 500], b: [466, 500], m: 75 })
    expect(isCalibrated(next)).toBe(true)
    expect(next.ref).toBe(REF)
  })
  it('works on a turned drawing', () => {
    const t: SetUnderlay = { ...U, yaw: 30 }
    const a = pxToGround(t, [100, 100]), b = pxToGround(t, [400, 500])   // 500 px apart
    const next = calibrate(t, a, b, 100)!
    expect(next.m_per_px).toBeCloseTo(0.2, 6)
    near(pxToGround(next, [100, 100]), a, 1)
    expect(next.yaw).toBe(30)
  })
  it('refuses the same spot twice, and a length that is not above 0', () => {
    expect(calibrate(U, [0, 0], [0, 0], 10)).toBeNull()
    expect(calibrate(U, [0, 0], [10, 0], 0)).toBeNull()
    expect(calibrate(U, [0, 0], [10, 0], Number.NaN)).toBeNull()
    expect(calibrate(U, [0, 0], [10, 0], -4)).toBeNull()
  })
  it('the keyboard’s way: the drawing’s whole width in metres, its middle kept', () => {
    const next = withWidth({ ...U, cal: { a: [0, 0], b: [10, 0], m: 5 } }, 900)!
    expect(next.m_per_px).toBe(0.9)
    expect(next.at).toEqual(U.at)
    expect(next.cal).toBeUndefined()   // a typed width is not a two-click calibration
    expect(withWidth(U, 0)).toBeNull()
  })
  it('what the Producer is told', () => {
    expect(sitePlanOf(U)).toEqual({ mPerPx: 0.5, px: [1000, 800], at: [10, -20], yaw: 0, calibrated: false })
    expect(sitePlanOf(calibrate(U, [0, 0], [10, 0], 20)!).calibrated).toBe(true)
  })
})

async function withSet() {
  const s = modelStore()
  await s.create(MAYA, 'Show site')
  const set: SetEntity = { ...newSet('Show site'), items: { hall: { kind: 'tent', rank: 'a0', at: [0, 0], w: 75, d: 30 } } }
  await addSetEntity(s, set)
  await s.flush()
  return { s, id: set.id }
}

describe('the drawing in the set', () => {
  it('putting it under the plan is one undo step; so is each change; undo takes them back one by one', async () => {
    const { s, id } = await withSet()
    expect(await putUnderlay(s, id, fitUnderlay(REF, [1200, 800], setOf(s.get(), id)!.site))).toBe(true)
    await s.flush()
    const put = setOf(s.get(), id)!.site.underlay!
    expect(put).toEqual({ ref: REF, px: [1200, 800], m_per_px: 0.1, at: [0, 0], yaw: 0, opacity: 0.6 })
    expect(s.undoer.serialize().undo).toHaveLength(1)

    expect(await changeUnderlay(s, id, { ...put, at: [12.3456, -4.001], yaw: 375, locked: true, hidden: false }, 'move the drawing')).toBe(true)
    await s.flush()
    const moved = setOf(s.get(), id)!.site.underlay!
    expect(moved.at).toEqual([12.35, -4])
    expect(moved.yaw).toBe(15)
    expect(moved.locked).toBe(true)
    expect('hidden' in moved).toBe(false)
    expect(s.undoer.serialize().undo).toHaveLength(2)
    expect(s.undoLabels().undo).toContain('move the drawing')

    expect((await s.undo()).done).toBe(true)
    expect(setOf(s.get(), id)!.site.underlay).toEqual(put)
    expect((await s.undo()).done).toBe(true)
    expect(setOf(s.get(), id)!.site.underlay).toBeUndefined()
    expect(setOf(s.get(), id)!.site).toEqual({ w: 120, d: 80, use: 'outdoor' })
  })
  it('Remove takes it out and leaves the site; resizing the site keeps the drawing', async () => {
    const { s, id } = await withSet()
    await putUnderlay(s, id, U)
    await changeSet(s, id, (x) => { x.site = { ...x.site, w: 500 } }, 'change the site')
    await s.flush()
    expect(setOf(s.get(), id)!.site.underlay).toEqual(U)
    expect(await removeUnderlay(s, id)).toBe(true)
    await s.flush()
    expect(setOf(s.get(), id)!.site).toEqual({ w: 500, d: 80, use: 'outdoor' })
    expect((await s.undo()).done).toBe(true)
    expect(setOf(s.get(), id)!.site.underlay).toEqual(U)
  })
  it('a set with a drawing is a document the contract takes, and one saved before it still is', async () => {
    const d = loadJson<ProductionDocument>('examples/document.set.json')
    const ajv = makeAjv()
    expect(ajv.validate(SCHEMA('document'), d) || ajv.errors).toBe(true)
    const with1 = loadJson<ProductionDocument>('examples/document.set-underlay.json')
    expect(Object.values(with1.sets!)[0]!.site.underlay?.cal?.m).toBe(75)
    expect(ajv.validate(SCHEMA('document'), with1) || ajv.errors).toBe(true)
  })
})

describe('no plan that leaves the room carries the drawing', () => {
  const set: SetEntity = { ...newSet('Show site'), site: { w: 500, d: 400, use: 'outdoor', underlay: U }, items: { hall: { kind: 'tent', rank: 'a0', at: [0, 0], w: 75, d: 30 } } }
  it('the engine’s plan, a still’s plan and the Producer’s plan have the site alone', () => {
    expect(planSite(set.site)).toEqual({ w: 500, d: 400, use: 'outdoor' })
    expect(toPlan(set).site).toEqual({ w: 500, d: 400, use: 'outdoor' })
    expect(studioPlan(set).site).toEqual({ w: 500, d: 400, use: 'outdoor' })
    expect(planOf(set).site).toEqual({ w: 500, d: 400, use: 'outdoor' })
    expect(JSON.stringify([toPlan(set), studioPlan(set), planOf(set)])).not.toContain(REF)
    expect(set.site.underlay).toBe(U)   // the set itself is untouched
  })
  it('a still is the same build whatever the drawing is: its key does not change, and no picture is read for it', () => {
    const bare = { ...set, site: planSite(set.site) }
    const moved = { ...set, site: { ...set.site, underlay: { ...U, at: [50, 50] as Vec2, opacity: 1 } } }
    expect(planKey(studioPlan(moved), [])).toBe(planKey(studioPlan(bare), []))
    expect(refsNamed(studioPlan(set))).toEqual([])
  })
})

describe('what the Producer is sent', () => {
  const SET = 'set_01K7A0000000000000000000ST'
  const sha = (c: string) => `sha256:${c.repeat(64)}` as const
  function doc(under?: SetUnderlay): ProductionDocument {
    const d = structuredClone(loadJson<ProductionDocument>('examples/document.ad.json'))
    d.sets = { [SET]: { ...newSet('Show site'), id: SET, ...(under ? { site: { w: 500, d: 400, use: 'outdoor', underlay: under } } : {}) } as never }
    let n = 0
    const ref = (id: string, key: string, role: string, asset: string, label?: string) => {
      d.refs[id] = { id, v: 1, field_v: {}, key, variant: 'main', role, asset, ...(label ? { label } : {}) } as never
      const l = { id: `link_${String(n++).padStart(26, '0')}`, v: 1, field_v: {}, from: { kind: 'ref', id }, to: { kind: 'set', id: SET }, role } as unknown as Link
      d.links[l.id] = l
    }
    ref('ref_01K7A0000000000000000000V1', 'village', 'site_map', sha('a'), 'Village plan 1:250')
    ref('ref_01K7A0000000000000000000R1', 'stage', 'style', sha('b'), 'Stage render')
    ref(REF, 'picture', 'character', sha('c'), 'Site plan')
    return d
  }
  it('the drawing goes first, as the site map whatever it was linked as, with where it lies; the others as before', async () => {
    const { send } = refsToSend(doc(U), SET)
    expect(send.map((r) => [r.role, r.name, r.sitePlan?.mPerPx])).toEqual([
      ['site_map', 'Site plan', 0.5],
      ['site_map', 'Village plan 1:250', undefined],
      ['style', 'Stage render', undefined],
    ])
    const refs = await setPlanRefs(doc(U), SET, async (s) => ({ sha256: s as never, url: 'https://cdn.example/x.png', mime: 'image/png' }))
    expect(refs[0]!.sitePlan).toEqual({ mPerPx: 0.5, px: [1000, 800], at: [10, -20], yaw: 0, calibrated: false })
    expect('sitePlan' in refs[1]!).toBe(false)
    // the contract's setPlan takes it, and the plan that goes with it has no underlay
    const ajv = makeAjv()
    const input = { setPlan: { step: 'site', base_version: 1, plan: { site: planOf(doc(U).sets![SET] as never).site, items: {} }, refs } }
    expect(ajv.validate(`${SCHEMA('relay-api')}#/$defs/JobInput`, input) || ajv.errors).toBe(true)
    expect(JSON.stringify(input.setPlan.plan)).not.toContain('underlay')
  })
  it('without a drawing nothing changes: no sitePlan, the linked site map first', () => {
    const { send } = refsToSend(doc(), SET)
    expect(send.map((r) => [r.role, r.name])).toEqual([['site_map', 'Village plan 1:250'], ['style', 'Stage render'], ['style', 'Site plan']])
    expect(send.some((r) => 'sitePlan' in r)).toBe(false)
  })
  it('a drawing whose reference is gone from the document is no drawing', () => {
    const d = doc(U)
    delete d.refs[REF]
    expect(underlayOf(d, d.sets![SET]!)).toBeNull()
    expect(refsToSend(d, SET).send.some((r) => r.sitePlan)).toBe(false)
  })
  it('the send list says the drawing goes as the site plan, and whether it is to scale', () => {
    const row = (d: ProductionDocument) => setPlanRows(d, SET, { items: 1, checks: 0, scope: [], layout: false }).find((r) => r.key === 'refs')?.detail ?? ''
    expect(row(doc(U))).toContain('Site plan is the drawing under the plan: it goes as the site plan, with its size (not to scale yet), place and turn')
    expect(row(doc(calibrate(U, [0, 0], [10, 0], 20)!))).toContain('with its scale, place and turn')
    expect(row(doc())).not.toContain('drawing under the plan')
  })
})

describe('the Plan view', () => {
  function canvas() {
    const drawn: { args: unknown[]; alpha: number; turn: number }[] = []
    let turn = 0
    const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
      get: (t, k) => (k === 'drawImage' ? (...args: unknown[]) => { drawn.push({ args, alpha: t.globalAlpha as number, turn }) }
        : k === 'rotate' ? (a: number) => { turn = a } : k === 'restore' ? () => { turn = 0; t.globalAlpha = 1 } : k in t ? t[k as string] : () => undefined),
      set: (t, k, v) => { t[k as string] = v; return true },
    })
    return { el: { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement, drawn }
  }
  const items = [{ id: 'hall', kind: 'tent', rank: 'a0', at: [0, 0], w: 75, d: 30, h: 8 }]
  const plan = { name: 'T', site: { w: 500, d: 400 }, items, cameras: [] } as unknown as PlanIn
  const built = { items: new Map(items.map((i) => [i.id, buildItem(i as never)])), issues: [], people: 0, ms: 0 } as unknown as Built
  const state = { mode: 'plan', selected: [], hover: null, hidden: new Set(), ghost: null, issue: null, dark: false, lane: 4, boxes: true } as unknown as ViewState
  const image = {} as CanvasImageSource

  it('draws the drawing at its scale, place, turn and opacity; nothing when there is none', () => {
    const { el, drawn } = canvas()
    const v = new PlanView(el)
    v.resize(600, 400)
    v.frame(null, plan.site, built)
    v.draw(plan, built, state)
    expect(drawn).toHaveLength(0)
    v.draw(plan, built, { ...state, underlay: { image, u: { ...U, yaw: 90 } } })
    expect(drawn).toHaveLength(1)
    const [img, x, y, w, h] = drawn[0]!.args as [unknown, number, number, number, number]
    const scale = (v.screen(1, 0).x - v.screen(0, 0).x)   // px per metre
    expect(img).toBe(image)
    expect(w).toBeCloseTo(500 * scale, 6)
    expect(h).toBeCloseTo(400 * scale, 6)
    expect([x, y]).toEqual([-w / 2, -h / 2])
    expect(drawn[0]!.alpha).toBe(0.6)
    expect(drawn[0]!.turn).toBeCloseTo(-Math.PI / 2, 9)
  })
  it('a snapshot of the plan (the card’s preview) never has it', async () => {
    const { el } = canvas()
    const v = new PlanView(el)
    v.resize(600, 400)
    v.draw(plan, built, { ...state, underlay: { image, u: U } })
    const made: { drawn: unknown[] }[] = []
    const real = globalThis.document
    // the snapshot draws on a canvas of its own: give it one that records
    ;(globalThis as { document?: unknown }).document = { createElement: () => { const c = canvas(); made.push(c); return c.el } }
    try { await v.snapshot(320, 200) } finally { (globalThis as { document?: unknown }).document = real }
    expect(made).toHaveLength(1)
    expect(made[0]!.drawn).toHaveLength(0)
  })
})
