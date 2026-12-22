// What a person should see before they apply a proposal, worked out from the changes themselves and never from the
// Producer's words (features/set-agent.clan; UAT 2026-12-21): infrastructure it moves, how many changes are outside the
// focus the person had selected, and a size they asked for that nothing on the plan has. Pure.

import { itemName, type Proposal, type SetItem } from '../model'
import { rowsOf, zoneShape, type ChangeRow, type DocPlan } from './diff'

/** A structure this long is infrastructure, as every path and fence is (set_plan.v1 "Move the small thing"). */
export const INFRA_M = 20
/** The fields that move, turn or size an item. */
const PLACING = new Set(['at', 'points', 'zone', 'from', 'to', 'yaw', 'face', 'rel', 'on', 'along', 'w', 'd', 'r', 'span', 'width'])
const NAMED = 3
/** How near a side must be to the size asked for (m). */
const NEAR = 0.25

const num = (v: unknown): number => (typeof v === 'number' ? v : 0)
const longest = (it: SetItem) => Math.max(num(it.w), num(it.d), num(it.span), num(it.r) * 2)
const isInfra = (it: SetItem | undefined): it is SetItem => !!it && (it.kind === 'path' || it.kind === 'fence' || (!it.zone && longest(it) >= INFRA_M))

function list(rows: readonly ChangeRow[]): string {
  const named = rows.slice(0, NAMED).map((r) => `“${r.name}” (${r.what}: ${r.words})`).join(', ')
  return rows.length > NAMED ? `${named} and ${rows.length - NAMED} more` : named
}

const SIZE = /(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)?\s*(?:x|×|by)\s*(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)(?![\p{L}\d²])/giu
/** The sizes a text gives in metres: "14 x 8 m", "75 by 30 metres". */
export const sizesIn = (text: string): [number, number][] => [...text.matchAll(SIZE)].map((m) => [Number(m[1]), Number(m[2])])

/** The kinds whose whole size is made of their pieces, so no field of theirs says it. */
const PIECES = /_(?:grid|row)$|^(?:row|path|fence|bunting|tree_scatter)$/

/** The sizes asked for that nothing on the plan has, when the changes could have made them. */
function notMade(ask: string, touched: readonly SetItem[], after: DocPlan): string[] {
  if (!touched.length || touched.some((it) => PIECES.test(it.kind))) return []
  const have: [number, number][] = [[after.site.w, after.site.d]]
  for (const it of Object.values(after.items)) {
    const z = zoneShape(it.zone)
    if (z) have.push([z.w, z.d])
    have.push([num(it.w), num(it.d)], [num(it.w), num(it.h)], [num(it.span), num(it.h)])
    for (const t of [it.stall, it.size]) if (Array.isArray(t)) have.push([num(t[0]), num(t[1])])
  }
  const is = (a: number, b: number) => Math.abs(a - b) <= NEAR
  const out = sizesIn(ask).filter(([a, b]) => !have.some(([w, d]) => (is(a, w) && is(b, d)) || (is(a, d) && is(b, w))))
  return [...new Set(out.map(([a, b]) => `${a} × ${b} m`))]
}

/** The notes under a proposal's words. `before`: the set as asked about; `after`: the copy with the whole proposal. */
export function heedNotes(p: Proposal, before: DocPlan, after: DocPlan, o: { words?: string; scope?: readonly string[]; layout?: boolean }): string[] {
  const rows = rowsOf(p, before)
  if (!rows.length || o.layout) return []
  const out: string[] = []
  const infra = rows.filter((r) => isInfra(before.items[r.id]) && (r.kind === 'removed' || Object.keys(p.set?.[r.id] ?? {}).some((k) => PLACING.has(k))))
  if (infra.length) out.push(`Changes infrastructure: ${list(infra)}. Untick what should stay as it is.`)
  const scope = o.scope ?? []
  if (scope.length) {
    const others = rows.filter((r) => !scope.includes(r.id)).length
    const focus = scope.slice(0, NAMED).map((id) => `“${itemName(id, before.items[id])}”`).join(', ') + (scope.length > NAMED ? ` and ${scope.length - NAMED} more` : '')
    if (others) out.push(`Your focus was ${focus}: ${others} of the ${rows.length} ${rows.length === 1 ? 'change is' : 'changes are'} to other items.`)
  }
  const touched = rows.filter((r) => r.kind !== 'removed').map((r) => after.items[r.id]).filter((x): x is SetItem => !!x)
  const sizes = notMade(o.words ?? '', touched, after)
  if (sizes.length) out.push(`The ask says ${sizes.join(' and ')}: nothing on the plan is that size with these changes. The sizes it has are in the list below.`)
  return out
}
