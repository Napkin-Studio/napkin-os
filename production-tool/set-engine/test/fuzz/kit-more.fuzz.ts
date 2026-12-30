// The same invariants (settle, nan, quote, determ) for plans with water, outlines and hospitality
// (features/set-kit-more.clan). A family of its own: gen.js stays unchanged, so the corpus seeds make the plans they
// always did; here each seed's plan gains ponds, channels (a loop is a moat), outlined buildings, furniture of every
// form, containers and an AC plant, some of them hostile (crossing outlines, water with one point, afloat on land).
import { describe, expect, test } from 'vitest'
import { compile } from '../../src/plan/compile'
import { applyProposal } from '../../src/plan/proposal'
import { FURNITURE } from '../../src/plan/schema'
import type { Json } from '../../src/types'
import * as GEN from './gen.js'
import { shortDigest } from '../oracle/digest'
import { artCalls } from '../oracle/protoAtlas'

const N = Math.max(10, Math.round(+(process.env.FUZZ_SEEDS || 250) / 5)), FROM = +(process.env.FUZZ_FROM || 1000) + 50000
const FORMS = Object.keys(FURNITURE)

/** A seed's gen.js plan with the new kinds added (deterministic from the seed). */
export function kitMore(seed: number, big = false): Json {
  const p = GEN.make(seed, { big, hostile: seed % 3 === 0 }), R = GEN.rng(seed ^ 0x5eed), W = p.site?.w ?? 60, D = p.site?.d ?? 60
  const rr = (a: number, b: number) => a + R() * (b - a), ri = (a: number, b: number) => Math.floor(rr(a, b + 1)), pick = <T>(a: T[]): T => a[Math.floor(R() * a.length)]
  const at = (m = 0.45): [number, number] => [+rr(-W * m, W * m).toFixed(1), +rr(-D * m, D * m).toFixed(1)]
  const items: Json[] = p.items, pathIds = items.filter((it) => it.kind === 'path').map((it) => it.id)
  let n = 0
  const id = (k: string) => (seed % 3 === 0 && R() < 0.3 ? `${GEN.MARK}_${k}_${n++}` : `${k}_k${n++}`)
  for (let i = ri(0, 2); i > 0; i--) items.push({ id: id('pond'), kind: 'water', zone: R() < 0.5 ? { at: at(), w: +rr(4, W * 0.3).toFixed(1), d: +rr(4, D * 0.3).toFixed(1) } : { poly: Array.from({ length: ri(3, 7) }, () => at(0.4)) } })
  for (let i = ri(0, 2); i > 0; i--) items.push({ id: id('channel'), kind: 'water', points: Array.from({ length: R() < 0.1 ? 1 : ri(2, 6) }, () => at(0.48)), width: +rr(1, 12).toFixed(1), loop: R() < 0.4, curve: R() < 0.3 })
  for (let i = ri(0, 2); i > 0; i--) {
    const k = ri(3, big ? 300 : 12), r = rr(4, 20), o: Json = { id: id('hall'), kind: 'existing', h: +rr(3, 14).toFixed(1), yaw: ri(0, 359) }
    o.outline = Array.from({ length: k }, (_, j) => { const a = (j / k) * Math.PI * 2, s = j % 2 && R() < 0.5 ? 0.55 : 1; return [+(Math.cos(a) * r * s).toFixed(2), +(Math.sin(a) * r * 0.7 * s).toFixed(2)] })
    if (R() < 0.15) o.outline = [[0, 0], [10, 10], [10, 0], [0, 10]]   // crosses itself: refused on that item only
    if (R() < 0.5) o.at = at(); else o.outline = o.outline.map(([x, z]: number[]) => [x + 20, z - 10])
    items.push(o)
  }
  for (let i = ri(0, big ? 300 : 12); i > 0; i--) { const form = pick(FORMS); items.push({ id: id(form), kind: 'furniture', form, at: at(), yaw: ri(0, 359), ...(R() < 0.2 ? { afloat: true } : {}), ...(form === 'screen' && R() < 0.5 ? { slats: true } : {}), ...(form === 'counter' && R() < 0.5 ? { art: { face: { text: 'Welcome' } } } : {}) }) }
  for (let i = ri(0, 3); i > 0; i--) items.push({ id: id('container'), kind: 'container', at: at(), yaw: ri(0, 359), storeys: ri(1, 3), glazed: R() < 0.5, w: pick([6.1, 12.2]) })
  if (R() < 0.5) items.push({ id: id('ac'), kind: 'generator', form: 'ac', at: at(), w: 2, d: 1.2, h: 1.8 })
  if (R() < 0.3) items.push({ id: id('lounge'), kind: 'row', from: at(), to: at(), n: ri(2, 8), size: [2, 0.9], piece: 'furniture', form: 'sofa' })
  if (R() < 0.3) items.push({ id: id('guests'), kind: 'crowd_zone', zone: { at: at(), w: +rr(5, 30).toFixed(1), d: +rr(5, 30).toFixed(1) }, n: ri(5, 200), seated: true })
  if (pathIds.length && R() < 0.5) items.push({ id: id('span'), kind: 'bridge', at: at(), span: ri(4, 20), w: 2, h: 1.2, on_path_ok: true })
  return p
}

describe('invariants with water, outlines and hospitality', () => {
  for (let s = FROM; s < FROM + N; s++) {
    test(`seed ${s}`, () => {
      const p = kitMore(s)
      let a: Json
      expect(() => { a = compile(structuredClone(p), { art: true }) }).not.toThrow()
      expect(a.issues.filter((i: Json) => i.check === 'build_failed')).toEqual([])
      for (const part of a.parts.list) expect(part.m.elements.every(Number.isFinite)).toBe(true)
      for (const i of a.issues) for (const f of ['msg', 'fix']) if (typeof i[f] === 'string' && i[f].includes(GEN.MARK)) expect(i[f], `${i.check} ${f}`).toMatch(new RegExp(`"[^"]*${GEN.MARK}`))
      const b = compile(GEN.shuffleKeys(structuredClone(p), GEN.rng(s)), { art: true })
      expect(shortDigest(b)).toEqual(shortDigest(a))
      expect(artCalls(b)).toEqual(artCalls(a))
      // every bridge fix goes through the pin-checked path: it applies, or is refused only for a pinned item it would move
      for (const i of a.issues.filter((x: Json) => x.check === 'water_crossing').slice(0, 2)) {
        expect(i.ids[0], 'a plan path').toSatisfy((id: string) => (p.items as Json[]).some((it) => it.id === id && it.kind === 'path'))
        const r = applyProposal(structuredClone(p), { base_version: p.version ?? 0, ...i.fix_patch })
        expect((r.issues ?? []).filter((x: Json) => x.check !== 'pinned_moved')).toEqual([])
      }
    })
  }
})
