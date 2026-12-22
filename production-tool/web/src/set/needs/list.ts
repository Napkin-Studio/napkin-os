// The list of what the job needs, made from what every source said (features/producer-reads-all.clan). The model only says
// which findings are the same thing (relay setread merge); this makes each line from the findings themselves, so a number on
// the list is always one a source gave or a sum from a drawing. Two promises are kept in code, not asked of the model:
// a finding no group names is a line of its own, so nothing read is dropped; and sources that give one thing different
// counts or sizes make a conflict line, for the person.
import { rankBetween } from '../../../../clan-store/src/rank'
import { SET_STAGES, type SetFinding, type SetGroup, type SetNeedFacts, type SetRequirement, type SetSourceKind, type SetStage } from '../../contracts/types'
import { fmt } from '../model'

/** One finding with where it came from and its places on the ground worked out (ground.ts). */
export interface Found { id: string; source: string; kind: SetSourceKind; finding: SetFinding; facts: SetNeedFacts }
export type Needs = Record<string, SetRequirement>

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`)
const LITTLE = new Set(['the', 'a', 'an', 'of', 'for', 'and', 'to', 'in', 'on', 'at', 'with', 'new', 'no', 'x', 'by', 'm'])
/** The words that tell one thing from another: lower case, singular, without the little ones. */
export function wordsOf(s: string): string[] {
  return (s.toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !LITTLE.has(w)).map((w) => (w.length > 3 ? w.replace(/(?:ies)$/, 'y').replace(/([^s])s$/, '$1') : w))
}
export const sameName = (a: string, b: string) => { const x = wordsOf(a), y = wordsOf(b); return x.length > 0 && x.slice().sort().join(' ') === y.slice().sort().join(' ') }

/** "6", "30 × 15 m", "3.5 m high", "1,200 m²": what a line or a finding says, in numbers. */
export function factWords(f: SetNeedFacts): string {
  const size = f.w && f.d ? `${fmt(f.w)} × ${fmt(f.d)} m` : f.w || f.d ? `${fmt((f.w ?? f.d)!)} m` : ''
  return [f.count !== undefined && (f.count !== 1 || !size) ? fmt(f.count, 0) : '', size, f.h ? `${fmt(f.h)} m high` : '', f.qty ? `${fmt(f.qty)} ${f.unit}` : ''].filter(Boolean).join(', ')
}

const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)
const NEAR = 3

/** What one source said twice, once: a drawing goes in cuts that overlap, so the same exit is seen in two of them. */
export function onceEach(all: readonly Found[]): Found[] {
  const out: Found[] = []
  for (const f of all) {
    const twin = out.find((o) => o.source === f.source && o.kind === 'drawing' && sameName(o.finding.what, f.finding.what) && sameThing(o.facts, f.facts))
    if (!twin) { out.push({ ...f, facts: { ...f.facts } }); continue }
    const a = twin.facts, b = f.facts
    const spots = [...(a.places ?? (a.at ? [a.at] : []))]
    for (const p of b.places ?? (b.at ? [b.at] : [])) if (!spots.some((q) => far(p, q) < NEAR)) spots.push(p)
    const merged: SetNeedFacts = { ...b, ...a }
    if (spots.length > 1 && (a.places || b.places)) { merged.places = spots.slice(0, 130); delete merged.at }
    const n = Math.max(a.count ?? 0, b.count ?? 0, merged.places?.length ?? 0)
    if (n) merged.count = n
    // the edge seen in more detail
    if (b.points && (!a.points || b.points.length > a.points.length)) merged.points = b.points
    twin.facts = merged
  }
  return out
}
/** Two sightings of one name on one drawing: the same thing unless they stand apart as single things. */
function sameThing(a: SetNeedFacts, b: SetNeedFacts): boolean {
  if (a.at && b.at && !a.places && !b.places) return far(a.at, b.at) < Math.max(NEAR, 0.3 * Math.max(a.w ?? 0, a.d ?? 0))
  return true
}

/** Which source a number is taken from when they disagree: what is drawn to scale, then what is priced, then the brief. */
const TRUST: readonly SetSourceKind[] = ['drawing', 'document', 'brief', 'note', 'research', 'route', 'picture']
const trust = (f: Found) => TRUST.indexOf(f.kind) + (f.finding.basis === 'assumed' ? 10 : 0)
/** Whether a finding's numbers are worth a conflict: a render or an assumption never is. */
const firm = (f: Found) => f.finding.basis !== 'assumed' && f.kind !== 'picture'
const sizeOf = (f: SetNeedFacts): [number, number] | null => (f.w && f.d ? [Math.max(f.w, f.d), Math.min(f.w, f.d)] : null)
const near = (a: number, b: number, loose: boolean) => Math.abs(a - b) <= Math.max(loose ? 1 : 0.1, (loose ? 0.1 : 0.02) * Math.max(a, b))

/** The findings of one thing that give it another number than the first does, by what they disagree on. */
function disagree(own: readonly Found[]): { what: 'count' | 'size' | 'height'; by: Found[] }[] {
  const out: { what: 'count' | 'size' | 'height'; by: Found[] }[] = []
  const split = <T>(what: 'count' | 'size' | 'height', get: (f: Found) => T | null | undefined, same: (a: T, b: T, loose: boolean) => boolean) => {
    const by: Found[] = []
    for (const f of own.filter(firm)) {
      const v = get(f)
      if (v === null || v === undefined) continue
      if (!by.some((o) => same(get(o)!, v, o.finding.basis === 'measured' || f.finding.basis === 'measured'))) by.push(f)
    }
    if (by.length > 1 && new Set(by.map((f) => f.source)).size > 1) out.push({ what, by })
  }
  split('count', (f) => f.facts.count, (a, b) => a === b)
  split('size', (f) => sizeOf(f.facts), (a, b, l) => near(a[0], b[0], l) && near(a[1], b[1], l))
  split('height', (f) => f.facts.h, near)
  return out
}

const option = (f: Found) => {
  const { count, w, d, h } = f.facts
  return { says: clip(factWords(f.facts) || f.finding.what, 200), source: clip(f.finding.where ? `${f.source}, ${f.finding.where}` : f.source, 200), ...(count !== undefined ? { count } : {}), ...(w ? { w } : {}), ...(d ? { d } : {}), ...(h ? { h } : {}) }
}

/** The list, in the order it is built: stage by stage, as found. `before`: the list the set has; what a person wrote or
 *  changed on it stays as it is, and the items bound to a line stay bound to the same line. */
export function makeList(all: readonly Found[], groups: readonly SetGroup[], before: Needs = {}): Needs {
  const byId = new Map(all.map((f) => [f.id, f]))
  const used = new Set<string>()
  const things: { own: Found[]; g?: SetGroup }[] = []
  for (const g of groups) {
    const own = g.ids.filter((id) => byId.has(id) && !used.has(id)).map((id) => { used.add(id); return byId.get(id)! })
    if (own.length) things.push({ own, g })
  }
  for (const f of all) if (!used.has(f.id)) things.push({ own: [f] })
  // in the order the first finding of each was read
  const at = new Map(all.map((f, i) => [f.id, i]))
  things.sort((a, b) => Math.min(...a.own.map((f) => at.get(f.id)!)) - Math.min(...b.own.map((f) => at.get(f.id)!)))

  const lines: { id: string; r: Omit<SetRequirement, 'rank'> }[] = []
  const ids = new Set<string>()
  const kept = Object.entries(before).filter(([, r]) => r.edited)
  for (const [id] of kept) ids.add(id)
  const newId = (what: string) => {
    const base = `r_${wordsOf(what).join('_').replace(/[^a-z0-9_]/g, '').slice(0, 40) || 'line'}`
    let id = base
    for (let n = 2; ids.has(id); n++) id = `${base}_${n}`
    ids.add(id)
    return id
  }
  for (const { own, g } of things) {
    const best = [...own].sort((a, b) => trust(a) - trust(b))
    const what = clip(g?.what || best[0]!.finding.what, 200).replace(/^\p{Ll}/u, (c) => c.toUpperCase())
    if (kept.some(([, r]) => r.type !== 'conflict' && sameName(r.what, what))) continue
    const type = g?.type ?? (own.some((f) => f.finding.type === 'need') ? 'need' : best[0]!.finding.type)
    const facts: SetNeedFacts = {}
    for (const f of best) for (const [k, v] of Object.entries(f.facts)) if (v !== undefined && !(k in facts)) (facts as Record<string, unknown>)[k] = v
    // a size is one source's, whole: never a width from one and a depth from another
    const sized = best.find((f) => f.finding.basis === 'stated' && sizeOf(f.facts)) ?? best.find((f) => sizeOf(f.facts))
    if (sized) { facts.w = sized.facts.w; facts.d = sized.facts.d }
    if (facts.places && facts.at) delete facts.at
    if (facts.at || facts.places || facts.points) delete facts.on
    const split = type === 'cannot' ? [] : disagree(own)
    if (split.some((x) => x.what === 'count') && facts.places && facts.count !== facts.places.length) facts.count = facts.places.length
    const basis: SetRequirement['basis'] = split.length ? 'assumed' : own.some((f) => f.finding.basis === 'stated') ? 'stated' : own.some((f) => f.finding.basis === 'measured') ? 'measured' : 'assumed'
    const old = Object.entries(before).find(([id, r]) => !r.edited && !ids.has(id) && r.type === type && sameName(r.what, what))
    const id = old ? (ids.add(old[0]), old[0]) : newId(what)
    const first = split[0]
    lines.push({
      id, r: {
        what, type, stage: g?.stage ?? best[0]!.finding.stage, basis, ...facts,
        sources: best.slice(0, 20).map((f) => ({ name: clip(f.source, 200), ...(f.finding.where ? { where: f.finding.where } : {}), ...(factWords(f.facts) ? { says: clip(factWords(f.facts), 200) } : {}) })),
        ...(first ? { why: clip(`The sources disagree: ${factWords(facts)} is used until you choose.`, 300) } : g?.why ? { why: g.why } : {}),
        ...(old?.[1].items?.length ? { items: old[1].items } : {}),
      },
    })
    const clash = (said: string, options: NonNullable<SetRequirement['options']>) => {
      const was = Object.entries(before).find(([cid, r]) => r.type === 'conflict' && r.settled && !ids.has(cid) && r.about === id)
      lines.push({ id: newId(`${what} conflict`), r: { what: clip(said, 200), type: 'conflict', stage: g?.stage ?? best[0]!.finding.stage, basis: 'stated', about: id, options: options.slice(0, 8), sources: best.slice(0, 20).map((f) => ({ name: clip(f.source, 200), ...(f.finding.where ? { where: f.finding.where } : {}) })), ...(was ? { settled: true } : {}) } })
    }
    for (const x of split) clash(`${what}: ${x.by.map((f) => `${x.what === 'count' ? fmt(f.facts.count!, 0) : x.what === 'height' ? `${fmt(f.facts.h!)} m high` : factWords({ w: f.facts.w, d: f.facts.d })} in ${f.source}`).join(', ')}`, x.by.map(option))
    if (g?.conflict) clash(g.conflict, own.length > 1 ? own.map(option) : [])
  }
  // the person's own lines come first in their stage, as they were
  const all2 = [...kept.map(([id, r]) => ({ id, r: r as Omit<SetRequirement, 'rank'> })), ...lines]
  const order = (s: SetStage) => SET_STAGES.indexOf(s)
  all2.sort((a, b) => order(a.r.stage) - order(b.r.stage))
  return ranked(all2.slice(0, 400))
}

/** Lines in order as the set keeps them. */
export function ranked(lines: readonly { id: string; r: Omit<SetRequirement, 'rank'> }[]): Needs {
  const out: Needs = {}
  let last: string | null = null
  for (const { id, r } of lines) { last = rankBetween(last, null); out[id] = { ...r, rank: last } }
  return out
}

export const inOrder = (needs: Needs | undefined): (SetRequirement & { id: string })[] =>
  Object.entries(needs ?? {}).map(([id, r]) => ({ ...r, id })).sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1))
