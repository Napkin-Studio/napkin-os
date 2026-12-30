// The Set engine behind the room's API (features/set-node.clan; set/engine.ts): production-tool/set-engine compiles
// and checks the plan (every check, with its fix_patch, owner O6) and applies a patch through its pin-checked path
// (applyProposal), and the room draws what it built in the plan view (set/planView.ts). Loaded only by dynamic import
// (loadSetEngine), so three, which the engine's kit builds with, is never in the main bundle.

import { compileAsync, type Compiled } from '../../../set-engine/src/plan/compile'
import { applyProposalAsync } from '../../../set-engine/src/plan/proposal'
import { quantities } from '../../../set-engine/src/plan/quantities'
import { squareInTent } from '../../../set-engine/src/plan/shelter'
import { SCHEMAS } from '../../../set-engine/src/plan/schema'
import type { Built, BuiltItem, Foot, PlanIn, SetEngine, SetIssue } from './engine'
import { buildItem, defaultItem, KIT, PlanView } from './planView'
import { OrbitView } from './orbitView'
import type { ViewMode } from './engine'
import type { Proposal, SetItem, Vec2 } from './model'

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
function docForm(plan: PlanIn, version?: number): Record<string, unknown> {
  const items = Object.fromEntries(plan.items.map(({ id, ...it }) => [id, structuredClone(it)]))
  const cameras = Object.fromEntries(plan.cameras.map(({ id, ...c }, i) => [id, { ...structuredClone(c), rank: (c.rank as string | undefined) ?? `c${String(i).padStart(4, '0')}` }]))
  // the camera moves (features/set-phases-more.clan), each with a rank, as the document keeps them
  const paths = plan.camera_paths && Object.keys(plan.camera_paths).length
    ? Object.fromEntries(Object.entries(plan.camera_paths).map(([id, m], i) => [id, { ...structuredClone(m), rank: m.rank ?? `m${String(i).padStart(4, '0')}` }])) : null
  return { name: plan.name, site: { ...plan.site }, items, ...(plan.cameras.length ? { cameras } : {}), ...(paths ? { camera_paths: paths } : {}), ...(plan.phases ? { phases: structuredClone(plan.phases) } : {}), ...(version !== undefined ? { version } : {}) }
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A plan's items by id, whichever form the engine gave back. */
function itemsById(plan: { items?: unknown }): Map<string, Record<string, unknown>> {
  const items = plan.items
  if (Array.isArray(items)) return new Map(items.filter((x) => x && typeof x.id === 'string').map((x) => [x.id as string, x]))
  return new Map(Object.entries((items ?? {}) as Record<string, Record<string, unknown>>))
}

export const setEngine: SetEngine = {
  name: 'set-engine',
  kinds: () => KIT,
  schemaOf: (kind) => SCHEMAS[kind] ?? null,
  defaults: defaultItem,
  outline: (item) => buildItem(item),
  async compile(plan: PlanIn): Promise<Built> {
    // Boxes, no art: the Layout view (ui-spec §1.2). Every check runs; the engine yields every few ms (no long task).
    const C = (await compileAsync(docForm(plan), { mode: 'boxes', art: false }))!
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
  },
  async accept(plan, patch) {
    // The engine's pin-checked path (owner O6): a pinned part never moves, by any route; each refusal says why.
    const version = 0
    // the site, a scale, the phases and the cameras go through the same path (set-engine plan/ops.ts); a scale comes
    // back as the item, camera and site changes it came to, so what the room writes is always plain changes
    const more = { ...(patch.site ? { site: patch.site } : {}), ...(patch.scale ? { scale: patch.scale } : {}), ...(patch.phases ? { phases: patch.phases } : {}), ...(patch.cameras ? { cameras: patch.cameras } : {}), ...(patch.moves ? { moves: patch.moves } : {}) }
    const r = await applyProposalAsync(docForm(plan, version), { base_version: version, set: patch.set ?? {}, add: patch.add ?? [], remove: patch.remove ?? [], ...more })
    const before = itemsById(plan), after = itemsById(r.plan)
    const set: NonNullable<Proposal['set']> = {}
    // (the engine's kept changes: the proposal's own, and a scale's)
    for (const [id, fields] of Object.entries((patch.scale ? r.changes.set : patch.set ?? {}) as NonNullable<Proposal['set']>)) {
      const now = after.get(id)
      if (!now) continue
      // a field set to null is taken out (set-engine setFields): kept when the item no longer has it (UAT R35)
      const keep = Object.fromEntries(Object.entries(fields).filter(([k, v]) => (v === null ? !(k in now) : sameValue(now[k], v))))
      if (Object.keys(keep).length) set[id] = keep
    }
    // (a row added inside a tent is square to its own line unless it says otherwise: issue #580. Rows the set
    // already has are never touched.)
    const add = (patch.add ?? []).filter((a) => !before.has(a.id) && after.has(a.id)).map((a) => (squareInTent(a, plan.items) ? { ...a, square: true } : a))
    const remove = (patch.remove ?? []).filter((id) => before.has(id) && !after.has(id))
    const refused = (r.issues as { id: string; msg: string; level: string }[]).filter((i) => i.level === 'error').map((i) => ({ id: i.id, why: i.msg }))
    const why = Object.fromEntries(Object.entries(patch.why ?? {}).filter(([id]) => set[id] || add.some((a) => a.id === id) || remove.includes(id)))
    return {
      accepted: {
        ...(Object.keys(set).length ? { set } : {}), ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}), ...(Object.keys(why).length ? { why } : {}),
        ...(r.changes.site ? { site: r.changes.site } : {}), ...(r.changes.phases ? { phases: r.changes.phases } : {}), ...(r.changes.cameras ? { cameras: r.changes.cameras as Proposal['cameras'] } : {}), ...(r.changes.moves ? { moves: r.changes.moves as Proposal['moves'] } : {}), ...(r.changes.scaled ? { scaled: r.changes.scaled } : {}),
      },
      refused,
    }
  },
  view(canvas, mode = 'plan') {
    const modes: readonly ViewMode[] = can3d() ? ['plan', 'orbit'] : ['plan']
    if (mode === 'orbit' && modes.includes('orbit')) {
      try { return new OrbitView(canvas, (plan) => docForm(plan)) } catch (e) { console.error('the 3D view could not start', e); return new PlanView(canvas, ['plan']) }
    }
    return new PlanView(canvas, modes)
  },
}

let webgl: boolean | null = null
/** Whether this page can draw the set in 3D (WebGL 2, which the engine's renderer needs), asked once. */
function can3d(): boolean {
  if (webgl !== null) return webgl
  try {
    const gl = typeof document !== 'undefined' ? document.createElement('canvas').getContext('webgl2') : null
    webgl = !!gl
    gl?.getExtension('WEBGL_lose_context')?.loseContext()   // the probe gives its context back at once
  } catch { webgl = false }
  return webgl
}
