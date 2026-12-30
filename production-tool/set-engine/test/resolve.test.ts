// art/resolve.ts: compile asks for art, resolve draws it (here into a stand-in atlas: the real one needs a canvas
// and is tested in the browser) and fills the handles the parts carry; the art's issues are said as plan.js said them.
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { resolveArt, resolveArtSteps } from '../src/art/resolve'
import type { Atlas } from '../src/art/atlas'
import type { Json } from '../src/types'
import festival from './golden/festival.json'

/** A stand-in atlas: each request gets page `page`, and says the issues `say` gives for it. */
function fakeAtlas(page: number, say: (kind: string, id: string) => Json[] = () => []): Atlas {
  const a: Json = {
    issues: [] as Json[], texts: [] as string[],
    *warmGlyphs(texts: string[]) { a.texts.push(...texts); yield },
    text(id: string, w: number, h: number) { a.issues.push(...say('text', id)); return { page, rect: [0, 0, 0.1, 0.1], px: [Math.round(w * 100), Math.round(h * 100)], id, ppm: 100, text: 'x' } },
    image(id: string, _src: Json, w: number, h: number) { a.issues.push(...say('image', id)); return { page, rect: [0, 0, 0.2, 0.2], px: [w * 50, h * 50], srcPx: [10, 10], id } },
  }
  return a as Atlas
}

const v1 = (festival as Json).v1.plan

describe('art requests and their handles', () => {
  test('compile without an atlas leaves every handle empty; resolve fills them and a second pass replaces them', () => {
    const C = compile(structuredClone(v1), { art: true })
    const withArt = C.parts.list.filter((p) => p.art)
    expect(withArt.length).toBeGreaterThan(0)
    expect(withArt.every((p) => p.art!.page === undefined)).toBe(true)
    const A = fakeAtlas(3)
    expect(resolveArt(C.art, A, {}, C.issues)).toEqual([])
    expect(withArt.every((p) => p.art!.page === 3 && p.art!.rect)).toBe(true)
    expect((A as Json).texts.length).toBeGreaterThan(0)
    // a pass with smaller art (the texture budget): every handle shows the new cell, nothing of the old one stays
    const B: Json = fakeAtlas(1); B.text = (id: string) => ({ page: 1, rect: [0.5, 0.5, 0.1, 0.1], id })
    resolveArt(C.art, B, {}, C.issues)
    const txt = C.art.filter((r) => r.kind === 'text' && r.ref)
    expect(txt.every((r) => r.ref!.page === 1 && r.ref!.px === undefined && r.ref!.ppm === undefined)).toBe(true)
  })

  test('a sign that draws nothing has no handle, and the atlas still says why', () => {
    const p = structuredClone(v1)
    const shop = p.items.find((x: Json) => x.id === 'shop0'); shop.art.fascia = { text: ' \u200b ' }
    const C = compile(p, { art: true })
    const r = C.art.find((x) => x.id === 'shop0.fascia')
    expect(r && r.kind === 'text' && r.draws).toBe(false)
    expect(r!.ref).toBeNull()
  })
})

describe('the art issues, said as the prototype said them', () => {
  test('the same finding on more than 50 surfaces is said once, with how many and which', () => {
    const C = compile(structuredClone(v1), { art: true })
    const p = structuredClone(v1)
    for (let i = 0; i < 8; i++) p.items.push({ ...structuredClone(p.items.find((x: Json) => x.id === 'shop0')), id: `extra${i}`, at: [-60 + i * 8, -70] })
    const C2 = compile(p, { art: true }), n = C2.art.filter((r) => r.kind === 'text').length
    expect(n).toBeGreaterThan(50)
    const out = resolveArt(C2.art, fakeAtlas(0, (k, id) => k === 'text' ? [{ check: 'font_missing', id, msg: 'Geist has no "x"', fix: 'Add a font', extra: { level: 'error' } }] : []), {}, C2.issues)
    expect(C.art.length).toBeLessThan(C2.art.length)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ check: 'font_missing', level: 'error', count: n })
    expect(out[0].msg).toMatch(new RegExp(`^Geist has no "x" \\(on ${n} surfaces: ".+", ".+", ".+" and ${n - 3} more\\)$`))
    expect(out[0].ids).toHaveLength(Math.min(200, n))
  })

  test('50 or fewer are said one by one; a surface a check already named is not said again', () => {
    const C = compile(structuredClone(v1), { art: true })
    const first = C.art.filter((r) => r.kind === 'text').slice(0, 5).map((r) => r.id)
    const issues: Json[] = [...C.issues, { check: 'text_overflow', id: first[0], msg: 'already said', level: 'warn' }]
    const out = resolveArt(C.art, fakeAtlas(0, (_k, id) => first.includes(id) ? [{ check: 'text_overflow', id, msg: `"${id}" can't fit`, fix: 'Shorten it' }, { check: 'text_overflow', id, msg: 'twice' }] : []), {}, issues)
    expect(out.map((i) => i.id)).toEqual(first.slice(1))
    expect(out.every((i) => i.level === 'warn' && i.fix === 'Shorten it')).toBe(true)
  })

  test('compile with an atlas puts the art issues after the checks, as plan.js did', () => {
    const atlas = fakeAtlas(0, (k, id) => k === 'image' ? [{ check: 'artwork_lowres', id, msg: 'low', extra: { short: 2 } }] : [])
    const C = compile(structuredClone(v1), { atlas })
    const plain = compile(structuredClone(v1), { art: true })
    expect(C.issues.slice(0, plain.issues.length)).toEqual(plain.issues)
    const extra = C.issues.slice(plain.issues.length)
    expect(extra.length).toBe(plain.art.filter((r) => r.kind === 'image').length)
    expect(extra.every((i) => i.check === 'artwork_lowres' && i.short === 2)).toBe(true)
  })
})

describe('the art steps leave the page free (features/set-engine-speed.clan, F4)', () => {
  test('a task per picture and per 8 signs, as the prototype yielded', () => {
    const p = structuredClone(v1)
    for (let i = 0; i < 8; i++) p.items.push({ ...structuredClone(p.items.find((x: Json) => x.id === 'shop0')), id: `extra${i}`, at: [-60 + i * 8, -70] })
    const C = compile(p, { art: true }), log: string[] = []
    const A: Json = fakeAtlas(0); const text = A.text, image = A.image
    A.text = (...a: Json[]) => { log.push('t'); return text(...a) }
    A.image = (...a: Json[]) => { log.push('i'); return image(...a) }
    const g = resolveArtSteps(C.art, A as Atlas, {}, C.issues)
    for (;;) { const r = g.next(); if (r.done) break; log.push('|') }
    const tasks = log.join('').split('|')
    expect(log.filter((x) => x === 'i').length).toBe(C.art.filter((r) => r.kind === 'image').length)
    expect(log.filter((x) => x === 't').length).toBeGreaterThan(16)
    for (const t of tasks) { expect((t.match(/i/g) || []).length).toBeLessThanOrEqual(1); expect((t.match(/t/g) || []).length).toBeLessThanOrEqual(8) }
  })
})
