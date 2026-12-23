// Is each line met? Worked out from the set as built (features/producer-reads-all.clan; issue #549). Counts, sizes, places,
// runs and areas are measured here, from the engine's own numbers (set-engine compile and quantities); the model's word is
// taken only for which items stand for a line, and for the lines nothing can measure, and that judgement holds only for the
// very plan it was made on. So no line is ever "met" because somebody said so, and an edit changes the answer at once.
import type { SetNeedLine, SetNeedStatus, SetRequirement } from '../../contracts/types'
import type { Built, BuiltItem, Foot } from '../engine'
import { fmt, type SetEntity, type SetItem, type Vec2 } from '../model'
import { inOrder, wordsOf } from './list'

export interface NeedState {
  status: SetNeedStatus
  /** One plain sentence: what is there, or what is not. */
  why: string
  /** The items it was measured on. */
  items: string[]
  /** Nothing can measure it: the model judges it (relay setread check). */
  ask?: true
}

/** A short hash of what stands in the set: a judgement holds for this and nothing after it. */
export function planHash(set: Pick<SetEntity, 'site' | 'items' | 'cameras'>): string {
  const s = JSON.stringify([set.site.w, set.site.d, Object.keys(set.items).sort().map((k) => [k, set.items[k]]), Object.keys(set.cameras ?? {}).sort().map((k) => [k, set.cameras![k]])])
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677) }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`
}

/** The items a line stands on: those bound to it that are still there, else the ones that carry its name. */
function itemsFor(r: SetRequirement, set: SetEntity): string[] {
  if (r.stage === 'cameras' && r.type === 'need') {
    const bound = (r.items ?? []).filter((id) => set.cameras?.[id])
    return bound
  }
  const bound = (r.items ?? []).filter((id) => set.items[id])
  if (bound.length) return bound
  const want = wordsOf(r.what)
  if (!want.length) return []
  return Object.entries(set.items).filter(([, it]) => {
    const own = new Set(wordsOf([it.label, it.name].filter((x) => typeof x === 'string').join(' ')))
    return own.size > 0 && want.every((w) => own.has(w)) && (!r.kind || it.kind === r.kind)
  }).map(([id]) => id)
}

const LINES = new Set(['path', 'fence'])
const PEOPLE = new Set(['crowd_zone', 'queue', 'walk', 'seated'])

/** A zone's own sides: of a four-cornered one along its edges, whatever its turn; of any other, the box round it. */
const sides = (pts: readonly Vec2[]): [number, number] => (pts.length === 4 ? [dist(pts[0]!, pts[1]!), dist(pts[1]!, pts[2]!)] : [box(pts).w, box(pts).d])
const box = (pts: readonly Vec2[]): { at: Vec2; w: number; d: number } => {
  const x = pts.map((p) => p[0]), z = pts.map((p) => p[1])
  const [x1, x2, z1, z2] = [Math.min(...x), Math.max(...x), Math.min(...z), Math.max(...z)]
  return { at: [(x1 + x2) / 2, (z1 + z2) / 2], w: x2 - x1, d: z2 - z1 }
}
const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1])
function toSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1], l = dx * dx + dz * dz
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l)) : 0
  return dist(p, [a[0] + t * dx, a[1] + t * dz])
}
/** How far a ground point is from a footprint: 0 inside it. */
function toFoot(p: Vec2, f: Foot): number {
  const dx = p[0] - f.cx, dz = p[1] - f.cz, c = Math.cos(f.yaw), s = Math.sin(f.yaw)
  const lx = Math.abs(dx * c - dz * s) - f.hw, lz = Math.abs(dx * s + dz * c) - f.hd
  return Math.hypot(Math.max(0, lx), Math.max(0, lz))
}
/** How far a ground point is from an item, whatever it is drawn as. */
function toItem(p: Vec2, b: BuiltItem): number {
  let d = Infinity
  for (const l of [b.line, b.poly && [...b.poly, b.poly[0]!]]) if (l) for (let i = 1; i < l.length; i++) d = Math.min(d, toSegment(p, l[i - 1]!, l[i]!))
  if (!b.line && !b.poly) for (const f of b.foots) d = Math.min(d, toFoot(p, f))
  return d
}
/** One thing that stands on several feet (a portal's legs, a bridge's ramps), not a row of things. */
const oneThing = (b: BuiltItem, built: Built): boolean => b.foots.length > 1 && (built.measure?.([b.id]) ?? []).filter((l) => l.unit === 'each' && l.basis === 'measured' && !/cubicle/i.test(l.item)).reduce((n, l) => n + l.quantity, 0) === 1
/** The middle of each piece of an item. */
const middles = (b: BuiltItem, built: Built): Vec2[] => (b.poly?.length ? [box(b.poly).at]
  : oneThing(b, built) ? [box(b.foots.map((f): Vec2 => [f.cx, f.cz])).at]
    : b.foots.length ? b.foots.map((f): Vec2 => [f.cx, f.cz]) : b.line?.length ? [box(b.line).at] : [])
/** How big each piece of an item is on the ground: what it says of itself, when it is one thing on several feet. */
function sizes(b: BuiltItem, it: SetItem, built: Built): [number, number][] {
  if (LINES.has(b.kind)) return []
  if (b.poly?.length) return [sides(b.poly)]
  if (oneThing(b, built)) {
    const w = it.w ?? it.span, d = it.d ?? it.width
    return typeof w === 'number' && typeof d === 'number' ? [[w, d]] : []
  }
  return b.foots.map((f): [number, number] => [2 * f.hw, 2 * f.hd])
}

/** How far off a place may be: a few metres, more for something big. */
const slack = (r: SetRequirement) => Math.min(10, Math.max(3, 0.2 * Math.max(r.w ?? 0, r.d ?? 0)))
const fits = (got: number, want: number) => Math.abs(got - want) <= Math.max(0.3, want * 0.05)
const sized = (w: number, d: number, r: SetRequirement) => (fits(w, r.w!) && fits(d, r.d!)) || (fits(w, r.d!) && fits(d, r.w!))
const some = (n: number, one: string) => `${fmt(n, 0)} ${one}${n === 1 ? '' : 's'}`

/** How many of a thing its items come to: the pieces of a row, the people of a crowd, else the items themselves. */
function countOf(ids: readonly string[], set: SetEntity, built: Built, r: SetRequirement): number {
  let n = 0
  const pieces = (id: string) => (built.measure?.([id]) ?? []).filter((l) => l.unit === 'each' && l.basis === 'measured')
  for (const id of ids) {
    const kind = set.items[id]!.kind
    if (PEOPLE.has(kind)) { n += built.items.get(id)?.people ?? 0; continue }
    const own = pieces(id)
    // a toilet block is one block and so many cubicles: the line's own word says which it counts
    const inner = own.find((l) => l.item !== l.kind && /cubicle/i.test(l.item) && /cubicle|toilet|wc/i.test(r.what) && !/block/i.test(r.what))
    n += inner ? inner.quantity : own.length ? own.filter((l) => !/cubicle/i.test(l.item)).reduce((s, l) => s + l.quantity, 0) : 1
  }
  return n
}

/** A line about the site itself ("Site", "Show site area"): its size is the set's, not an item's. */
const SITE = /^(?:the |whole |overall |full |total |event |show |tender )*site(?: (?:area|boundary|extents?|size|footprint|dimensions))?$/i
export const isSite = (r: Pick<SetRequirement, 'what' | 'type' | 'w' | 'd'>): boolean => r.type === 'need' && !!r.w && !!r.d && SITE.test(r.what.trim())

export const namesSite = (what: string): boolean => SITE.test(what.trim())
/** How the drawing under the plan says so in what was read (sources.ts): the one that gives the site its size and its places. */
export const UNDER = 'under the plan'

/** The site drawing that could not be read, by name, while nobody has said how big the site is: then nothing is built, since
 *  the size it would be built at is a guess (build.ts, NeedsCard.tsx). Null when there is something to go on. */
export function siteUnread(set: Pick<SetEntity, 'requirements' | 'reading'>): string | null {
  const lines = Object.values(set.requirements ?? {}).filter((r) => r.type === 'need')
  if (lines.some((r) => r.edited && isSite(r))) return null
  const drawings = (set.reading?.sources ?? []).filter((s) => s.kind === 'drawing')
  const under = drawings.filter((s) => s.size?.startsWith(UNDER)), main = under.length ? under : drawings
  const sized = lines.some(isSite), placed = lines.some((r) => r.at || r.places?.length || r.points?.length)
  // The drawing under the plan holds the places too, so a size from elsewhere does not stand in for it.
  const gone = main.find((s) => s.state === 'not_read' && (under.length > 0 || !sized)) ?? (sized || placed ? undefined : main.find((s) => s.state === 'part'))
  return gone?.name ?? null
}

/** The site the list needs: the size it states, and room for every place read off the drawing. Never smaller than it is
 *  once something stands on it. Null when it already does. */
export function siteFor(set: Pick<SetEntity, 'site' | 'items' | 'requirements'>): { w: number; d: number } | null {
  const lines = Object.values(set.requirements ?? {})
  const own = lines.find(isSite)
  const pts = lines.filter((r) => r.type === 'need').flatMap((r) => [...(r.places ?? []), ...(r.points ?? []), ...(r.at ? [[Math.abs(r.at[0]) + (r.w ?? 0) / 2, Math.abs(r.at[1]) + (r.d ?? 0) / 2]] : [])])
  const reach = (k: 0 | 1) => (pts.length ? 2 * Math.ceil(Math.max(...pts.map((p) => Math.abs(p[k]!)))) : 0)
  const empty = !Object.keys(set.items).length
  const side = (k: 0 | 1, stated?: number) => { const min = Math.max(stated ?? 0, reach(k)); const now = k ? set.site.d : set.site.w; return empty && stated ? min : Math.max(now, min) }
  const w = Math.min(10000, side(0, own?.w)), d = Math.min(10000, side(1, own?.d))
  return w === set.site.w && d === set.site.d ? null : { w, d }
}

/** One line against the set as built. */
export function checkLine(r: SetRequirement, set: SetEntity, built: Built, hash = planHash(set)): NeedState {
  if (r.type === 'conflict') return r.settled ? { status: 'met', why: 'You chose.', items: [] } : { status: 'unknown', why: 'The sources disagree. Choose which is right.', items: [] }
  if (r.type === 'cannot') return { status: 'unknown', why: r.why || 'A set does not hold this. Take care of it elsewhere.', items: [] }
  const judged = r.judged?.plan === hash ? r.judged : undefined
  if (r.type === 'rule') {
    const items = (r.items ?? []).filter((id) => set.items[id])
    return judged ? { status: judged.status, why: judged.why ?? '', items } : { status: 'unknown', why: r.judged ? 'The set has changed since this was checked.' : 'Not checked yet.', items, ask: true }
  }
  const items = itemsFor(r, set)
  if (isSite(r)) {
    const { w, d } = set.site
    return w >= r.w! * 0.98 && d >= r.d! * 0.98 ? { status: 'met', why: `The site is ${fmt(w)} × ${fmt(d)} m.`, items } : { status: 'partly', why: `The site is ${fmt(w)} × ${fmt(d)} m, not ${fmt(r.w!)} × ${fmt(r.d!)} m.`, items }
  }
  if (!items.length) return { status: 'missing', why: 'Nothing in the set stands for it.', items }
  if (r.stage === 'cameras') {
    const n = r.count ?? 1
    return items.length >= n ? { status: 'met', why: some(items.length, 'camera'), items } : { status: 'partly', why: `${items.length} of ${n} cameras.`, items }
  }
  const built1 = items.map((id) => built.items.get(id)).filter((b): b is BuiltItem => !!b)
  const wrong: string[] = [], right: string[] = []
  // What the line asks for that nothing here could measure: then it is never called met.
  const unsure: string[] = []
  const say = (ok: boolean, good: string, bad: string) => { (ok ? right : wrong).push(ok ? good : bad) }

  if (r.count !== undefined) {
    const n = countOf(items, set, built, r)
    const people = items.every((id) => PEOPLE.has(set.items[id]!.kind))
    say(people ? fits(n, r.count) : n === r.count, `${fmt(n, 0)} there`, `${fmt(n, 0)} there, ${fmt(r.count, 0)} needed`)
    if (n === 0) return { status: r.count === 0 ? 'met' : 'missing', why: `None placed, ${fmt(r.count, 0)} needed.`, items }
  }
  if (r.w && r.d) {
    const all = built1.flatMap((b) => sizes(b, set.items[b.id]!, built))
    const off = all.filter(([w, d]) => !sized(w, d, r))
    if (!all.length) unsure.push('its size')
    else say(!off.length, `${fmt(r.w)} × ${fmt(r.d)} m`, `${all.length > 1 ? `${off.length} of ${all.length} are not` : `${fmt(off[0]?.[0] ?? 0)} × ${fmt(off[0]?.[1] ?? 0)} m, not`} ${fmt(r.w)} × ${fmt(r.d)} m`)
  } else if (r.w || r.d) {
    const want = (r.w ?? r.d)!
    const widths = built1.map((b) => b.width ?? (b.foots[0] ? 2 * b.foots[0].hw : undefined)).filter((x): x is number => x !== undefined)
    const deep = built1.flatMap((b) => (b.width === undefined && b.foots[0] ? [2 * b.foots[0].hd] : []))
    if (!widths.length) unsure.push('its size')
    else say([...widths, ...deep].some((x) => fits(x, want)), `${fmt(want)} m`, `${fmt(widths[0]!)} m, not ${fmt(want)} m`)
  }
  if (r.h) {
    const off = built1.filter((b) => !fits(b.h, r.h!))
    say(!off.length, `${fmt(r.h)} m high`, `${fmt(off[0]?.h ?? 0)} m high, not ${fmt(r.h)} m`)
  }
  if (r.qty && r.unit) {
    const got = (built.measure?.(items) ?? []).filter((l) => l.unit === r.unit && !/cubicle/i.test(l.item)).reduce((s, l) => s + l.quantity, 0)
    say(got >= r.qty * 0.95 && got <= r.qty * 1.1, `${fmt(got)} ${r.unit}`, `${fmt(got)} ${r.unit}, ${fmt(r.qty)} ${r.unit} needed`)
  }
  const off = slack(r)
  if (r.places?.length) {
    // each place takes a piece of its own, the nearest first, so one sign never answers for two exits
    const free = built1.flatMap((b) => middles(b, built))
    let empty = 0
    for (const p of r.places) {
      let k = -1
      free.forEach((q, i) => { if (dist(p, q) <= off && (k < 0 || dist(p, q) < dist(p, free[k]!))) k = i })
      if (k < 0) empty++
      else free.splice(k, 1)
    }
    say(!empty, 'each in its place', `${empty} of ${r.places.length} places have nothing at them`)
  } else if (r.at) {
    const d = Math.min(...built1.flatMap((b) => middles(b, built)).map((q) => dist(q, r.at!)), Infinity)
    if (d === Infinity) unsure.push('its place')
    else say(d <= off, 'in its place', `${fmt(d, 0)} m from where the drawing has it`)
  }
  if (r.points && r.points.length > 1) {
    const stray = r.points.filter((p) => Math.min(...built1.map((b) => toItem(p, b))) > Math.max(5, off)).length
    say(!stray, 'along its line', `${stray} of ${r.points.length} points of its line are not followed`)
  }
  if (wrong.length) return { status: 'partly', why: sentence(wrong), items }
  if (unsure.length) return judged ? { status: judged.status, why: judged.why ?? '', items } : { status: 'unknown', why: sentence([...right, `${unsure.join(' and ')} could not be measured`]), items, ask: true }
  if (right.length) return { status: 'met', why: sentence(r.on ? [...right, 'its place was not checked, the drawing it is on has no scale'] : right), items }
  // Nothing to measure: the thing being there is enough only when it is the kind of thing asked for.
  if (r.kind && items.every((id) => set.items[id]!.kind === r.kind)) return { status: 'met', why: 'It is in the set.', items }
  return judged ? { status: judged.status, why: judged.why ?? '', items } : { status: 'unknown', why: 'Something stands for it, not checked yet.', items, ask: true }
}
const sentence = (l: readonly string[]) => { const s = l.join('; '); return `${s.charAt(0).toUpperCase()}${s.slice(1)}.` }

export type NeedStates = Map<string, NeedState>
/** Every line against the set as built. */
export function checkAll(set: SetEntity, built: Built): NeedStates {
  const hash = planHash(set)
  return new Map(inOrder(set.requirements).map((r) => [r.id, checkLine(r, set, built, hash)]))
}

export interface Tally { met: number; partly: number; missing: number; unknown: number; conflicts: number; cannot: number; of: number }
export function tally(set: Pick<SetEntity, 'requirements'>, states: NeedStates): Tally {
  const t: Tally = { met: 0, partly: 0, missing: 0, unknown: 0, conflicts: 0, cannot: 0, of: 0 }
  for (const [id, r] of Object.entries(set.requirements ?? {})) {
    if (r.type === 'conflict') { if (!r.settled) t.conflicts++; continue }
    if (r.type === 'cannot') { t.cannot++; continue }
    t.of++
    t[states.get(id)?.status ?? 'unknown']++
  }
  return t
}
/** "12 met · 3 partly · 4 missing · 2 to check · 1 for you to choose". */
export const tallyWords = (t: Tally): string =>
  [`${t.met} met`, t.partly && `${t.partly} partly`, t.missing && `${t.missing} missing`, t.unknown && `${t.unknown} to check`, t.conflicts && `${t.conflicts} for you to choose`].filter(Boolean).join(' · ')

/** A line as the Producer reads it, with what the check found missing. */
export function lineFor(r: SetRequirement & { id: string }, state?: NeedState): SetNeedLine {
  const { id, what, type, stage, basis, kind, count, w, d, h, qty, unit, at, places, points, on } = r
  const items = state?.items.length ? state.items.slice(0, 60) : undefined
  const from = r.sources?.[0]
  const line: SetNeedLine = { id, what, type, stage, basis, kind, count, w, d, h, qty, unit, at, places, points, on, items, from: from ? `${from.name}${from.where ? `, ${from.where}` : ''}`.slice(0, 200) : undefined, gap: state && (state.status === 'partly' || (state.status === 'missing' && items)) ? state.why.slice(0, 400) : undefined }
  return JSON.parse(JSON.stringify(line)) as SetNeedLine
}
