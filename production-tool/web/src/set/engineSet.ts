// The Set engine behind the room's API (features/set-node.clan; set/engine.ts): production-tool/set-engine compiles
// and checks the plan (every check, with its fix_patch, owner O6) and applies a patch through its pin-checked path
// (applyProposal), and the room draws what it built in the plan view (set/planView.ts). Loaded only by dynamic import
// (loadSetEngine), so three, which the engine's kit builds with, is never in the main bundle.

import { compileAsync } from '../../../set-engine/src/plan/compile'
import { applyProposalAsync } from '../../../set-engine/src/plan/proposal'
import { squareInTent } from '../../../set-engine/src/plan/shelter'
import { SCHEMAS } from '../../../set-engine/src/plan/schema'
import { builtFrom, docForm } from './built'
import type { Built, PlanIn, SetEngine } from './engine'
import { buildItem, defaultItem, KIT, PlanView } from './planView'
import { OrbitView } from './orbitView'
import type { ViewMode } from './engine'
import type { Proposal } from './model'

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
    return builtFrom(plan, C)
  },
  async accept(plan, patch) {
    // The engine's pin-checked path (owner O6): a pinned part never moves, by any route; each refusal says why.
    const version = 0
    // the site, a scale, the phases and the cameras go through the same path (set-engine plan/ops.ts); a scale comes
    // back as the item, camera and site changes it came to, so what the room writes is always plain changes
    const more = { ...(patch.site ? { site: patch.site } : {}), ...(patch.scale ? { scale: patch.scale } : {}), ...(patch.phases ? { phases: patch.phases } : {}), ...(patch.cameras ? { cameras: patch.cameras } : {}) }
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
        ...(r.changes.site ? { site: r.changes.site } : {}), ...(r.changes.phases ? { phases: r.changes.phases } : {}), ...(r.changes.cameras ? { cameras: r.changes.cameras as Proposal['cameras'] } : {}), ...(r.changes.scaled ? { scaled: r.changes.scaled } : {}),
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
