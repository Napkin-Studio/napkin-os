// The checks, in the prototype's order (prototype/engine/plan.js, compileSteps step 5). Each is its own file and
// reads the build from ctx; the helpers more than one check uses are made here first.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import { pinOf } from '../validate'
import { blockedPaths } from './blocked-path'
import { cameraShots } from './camera'
import { cameraPaths } from './camera-path'
import { entrances } from './entrance'
import { fences } from './fence'
import { fireLanes } from './fire-lane'
import { overlaps } from './overlap'
import { siteChecks } from './site'
import { world } from './world'

export function* runChecks(ctx: Ctx): Generator<void, void, void> {
  const { items, allowed, byId } = ctx
  const structs = [...items.values()].filter((r: Json) => r.foots?.length)
  const unitOf = (r: Json): string => r.group || r.id
  const ok = (a: string, b: string): boolean => allowed.has(a + '|' + b)
  const pinnedUnit = (u: string): boolean => !!(pinOf(byId.get(u)) || items.get(u)?.pinned)
  const mover = (a: string, b: string): string | null => pinnedUnit(a) && pinnedUnit(b) ? null : pinnedUnit(a) ? b : a
  Object.assign(ctx, { structs, fences: [...items.values()].filter((r: Json) => r.kind === 'fence'), unitOf, ok, pinnedUnit, mover })
  yield* siteChecks(ctx)
  yield* overlaps(ctx)
  yield* fences(ctx)
  yield* blockedPaths(ctx)
  yield* fireLanes(ctx)
  yield* entrances(ctx)
  yield* world(ctx)
  yield* cameraShots(ctx)
  yield* cameraPaths(ctx)
}
