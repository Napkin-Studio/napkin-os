// What the Set engine built, in the room's terms (set/engine.ts Built), from one compile. Pure: no canvas, no WebGL,
// no document store. The room's engine (engineSet.ts) and the Producer's Node worker (features/producer-run-host.clan;
// relay/producer/set/worker/main.ts) both make their Built here, so the needs check (needs/check.ts) measures the
// same numbers in the browser and in a run.

import type { Compiled } from '../../../set-engine/src/plan/compile'
import { quantities } from '../../../set-engine/src/plan/quantities'
import type { Built, BuiltItem, Foot, PlanIn, SetIssue } from './engine'
import { buildItem } from './planView'
import type { SetItem, Vec2 } from './model'

type Rec = { id: string; kind?: string; group?: string; foots?: Foot[]; h?: number; placed?: number; wanted?: number; poles?: { x: number; z: number }[]; line?: Foot[] }

const NOUN: Record<string, string> = { stall_grid: 'stalls', shop_row: 'shops', pole_row: 'poles', table_rule: 'tables', banner_row: 'banners', along_row: 'pieces', line_row: 'pieces' }

/** One sample per ~2 m of a path's centre line: enough to draw and pick it. */
function thin(S: readonly { x: number; z: number; s?: number }[]): Vec2[] {
  const out: Vec2[] = []
  let last = -Infinity
  S.forEach((q, i) => {
    const s = q.s ?? i
    if (s - last >= 2 || i === S.length - 1) { out.push([q.x, q.z]); last = s }
  })
  return out
}

/** What the engine built of one plan item, in the room's terms. */
function builtOf(it: SetItem & { id: string }, C: Compiled, kids: Map<string, Rec[]>, trees: Map<string, Foot[]>): BuiltItem {
  const base = buildItem(it)
  const r = C.items.get(it.id) as Rec | undefined
  const b: BuiltItem = { ...base }
  if (r?.foots?.length) b.foots = r.foots
  else if (kids.has(it.id)) b.foots = kids.get(it.id)!.flatMap((k) => k.foots ?? [])
  else if (r?.poles?.length) b.foots = r.poles.map((p) => ({ cx: p.x, cz: p.z, hw: 0.3, hd: 0.3, yaw: 0 }))
  else if (trees.has(it.id)) b.foots = trees.get(it.id)!
  if (typeof r?.h === 'number') b.h = r.h
  const path = C.paths.get(it.id) as { width?: number; S?: { x: number; z: number; s?: number }[] } | undefined
  if (path?.S?.length) { b.line = thin(path.S); if (typeof path.width === 'number') b.width = path.width }
  if (it.kind === 'fence' && it.loop && b.line?.length) b.line = [...b.line, b.line[0]!]
  const spots = C.spotsOf.get(it.id) ?? C.spotsOf.get(`queue:${it.id}`) ?? C.spotsOf.get(`walk:${it.id}`)
  if (spots) {
    b.people = spots[1] - spots[0]
    if (b.area) b.density = b.people / b.area
    b.facts = b.people.toLocaleString('en')
  }
  if (typeof r?.placed === 'number') { b.placed = r.placed; b.wanted = r.wanted ?? r.placed }
  const noun = NOUN[it.kind]
  if (noun && typeof b.placed === 'number') b.facts = b.placed === b.wanted ? `${b.placed} ${noun}` : `${b.placed} of ${b.wanted} ${noun}`
  else if (noun && kids.has(it.id)) b.facts = `${kids.get(it.id)!.length} ${noun}`
  if (it.kind === 'tree_scatter' && trees.has(it.id)) b.facts = `${trees.get(it.id)!.length} trees`
  return b
}

/** The Fix button's words: what the patch does, in the engine's own why. */
function fixWords(i: SetIssue): string | undefined {
  if (!i.fix_patch) return undefined
  return Object.values(i.fix_patch.why ?? {})[0] ?? i.fix ?? 'Apply the fix'
}

/** The plan in the engine's document form (engine.plan_form 1): items and cameras as maps keyed by id, each with
 *  its rank, so a key is the engine's name for it (issues and shots use the key). */
export function docForm(plan: PlanIn, version?: number): Record<string, unknown> {
  const items = Object.fromEntries(plan.items.map(({ id, ...it }) => [id, structuredClone(it)]))
  const cameras = Object.fromEntries(plan.cameras.map(({ id, ...c }, i) => [id, { ...structuredClone(c), rank: (c.rank as string | undefined) ?? `c${String(i).padStart(4, '0')}` }]))
  return { name: plan.name, site: { ...plan.site }, items, ...(plan.cameras.length ? { cameras } : {}), ...(plan.phases ? { phases: structuredClone(plan.phases) } : {}), ...(version !== undefined ? { version } : {}) }
}

/** The room's Built from one compile of `plan` (boxes, no art). */
export function builtFrom(plan: PlanIn, C: Compiled): Built {
  const kids = new Map<string, Rec[]>()
  for (const r of C.items.values() as Iterable<Rec>) if (typeof r.group === 'string') kids.set(r.group, [...(kids.get(r.group) ?? []), r])
  const trees = new Map<string, Foot[]>()
  for (const t of C.trees as { id: string; x: number; z: number; r: number }[]) trees.set(t.id, [...(trees.get(t.id) ?? []), { cx: t.x, cz: t.z, hw: t.r, hd: t.r, yaw: 0 }])
  const items = new Map<string, BuiltItem>()
  for (const it of plan.items) items.set(it.id, builtOf(it, C, kids, trees))
  const issues: SetIssue[] = C.issues.map((i) => {
    const x = { ...i } as SetIssue
    const words = fixWords(x)
    return words ? { ...x, fix_words: words } : x
  })
  const listed: { id?: unknown }[] = Array.isArray(C.plan?.items) ? C.plan.items : Object.entries(C.plan?.items ?? {}).map(([id, it]) => ({ ...(it as object), id }))
  const measure = (ids: readonly string[]) => quantities({ plan: { items: listed.filter((it) => ids.includes(it.id as string)) }, items: C.items, paths: C.paths, trees: C.trees })
  return { items, issues, quantities: quantities(C), measure, people: C.spots.length, ms: C.ms }
}
