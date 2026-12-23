// A compile's result as numbers and strings that two engines can be compared by: the prototype (recorded once into
// test/golden by record.test.ts) and this port. Every part is hashed from its owner, primitive, material, colour,
// whether it carries art, its motion group and its matrix (to 1e-6); the people from where each stands and faces.
import type { Json } from '../../src/types'

export const fnv = (s: string, h = 2166136261): number => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
const n6 = (v: number): string => (Object.is(v, -0) ? 0 : v).toFixed(6)
export const hashOf = (v: Json): string => fnv(JSON.stringify(v)).toString(16)

export interface Digest {
  parts: number; partsHash: string; artParts: number
  spots: number; spotsHash: string
  items: string[]; paths: string[]; cams: string[]
  issues: string[]
  trees: number; solids: number
}
export const issueLine = (i: Json): string => [i.check, i.id, i.level, i.msg, i.fix ?? '', (i.ids ?? []).join(',')].join(' | ')

export function digest(C: Json): Digest {
  let h = 2166136261, art = 0
  for (const p of C.parts.list) {
    if (p.art) art++
    h = fnv(`${p.sid}|${p.prim}|${p.mat}|${p.color}|${p.art ? 1 : 0}|${p.move ?? ''}|${Array.from(p.m.elements as number[], n6).join(',')}`, h)
  }
  let s = 2166136261
  for (const q of C.spots) s = fnv(`${n6(q.x)},${n6(q.z)},${n6(q.face)},${q.kind},${q.len == null ? '' : n6(q.len)}`, s)
  return {
    parts: C.parts.list.length, partsHash: h.toString(16), artParts: art,
    spots: C.spots.length, spotsHash: s.toString(16),
    items: [...C.items.keys()].map(String), paths: [...C.paths.keys()].map(String), cams: C.cams.map((c: Json) => String(c.name)),
    issues: C.issues.map(issueLine),
    trees: C.trees.length, solids: C.solids.length,
  }
}
/** A short form, for the corpus (the whole issue list is hashed; its checks are counted). */
export function shortDigest(C: Json): Json {
  const d = digest(C), checks: Record<string, number> = {}
  for (const l of d.issues) { const k = l.split(' | ')[0]; checks[k] = (checks[k] || 0) + 1 }
  return { ...d, items: d.items.length, itemsHash: hashOf(d.items), paths: d.paths.length, cams: d.cams.length, issues: d.issues.length, issuesHash: hashOf(d.issues), checks }
}
