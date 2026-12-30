// The checks, in the prototype's order (prototype/engine/plan.js, compileSteps step 5). Each is its own file and
// reads the build from ctx; the helpers more than one check uses are made here first.
import type { Json } from '../../types'
import type { Ctx } from '../context'
import * as G from '../geom'
import { pinOf } from '../validate'
import { blockedPaths } from './blocked-path'
import { cameraShots } from './camera'
import { cameraPaths } from './camera-path'
import { entrances } from './entrance'
import { fences } from './fence'
import { fireLanes } from './fire-lane'
import { keepOuts } from './keep-out'
import { openings } from './opening'
import { overlaps } from './overlap'
import { siteChecks } from './site'
import { waterChecks } from './water'
import { world } from './world'

/** How many times the ground of a pinned item the other must cover before no one-click fix moves it. */
const OUTSIZED = 10

export function* runChecks(ctx: Ctx): Generator<void, void, void> {
  const { items, allowed, byId, prototype } = ctx
  const structs = [...items.values()].filter((r: Json) => r.foots?.length)
  const unitOf = (r: Json): string => r.group || r.id
  const ok = (a: string, b: string): boolean => allowed.has(a + '|' + b)
  // (an existing building is not a fix's to move, pinned or not)
  const pinnedUnit = (u: string): boolean => !!(pinOf(byId.get(u)) || items.get(u)?.pinned || byId.get(u)?.kind === 'existing')
  // Which of two units a fix moves: never a pinned one; of two free ones the smaller by the ground it covers (a tap,
  // not the marquee it touches), and of two alike the later in the plan. (The prototype moved the first by name.)
  const sizes = new Map<string, number>(), order = new Map<string, number>([...byId.keys()].map((id: string, k: number) => [id, k]))
  const sizeOf = (u: string): number => {
    let v = sizes.get(u); if (v != null) return v
    const fs: G.Foot[] = structs.filter((r: Json) => unitOf(r) === u).flatMap((r: Json) => r.foots), b = fs.map(G.footBounds)
    v = fs.length === 1 ? 4 * fs[0].hw * fs[0].hd : !b.length ? 0 : (Math.max(...b.map((x) => x[2])) - Math.min(...b.map((x) => x[0]))) * (Math.max(...b.map((x) => x[3])) - Math.min(...b.map((x) => x[1])))
    sizes.set(u, v); return v
  }
  const smaller = (a: string, b: string): string => { const d = sizeOf(a) - sizeOf(b); return Math.abs(d) > 0.01 ? (d < 0 ? a : b) : (order.get(a) ?? 0) > (order.get(b) ?? 0) ? a : b }
  const mover = (a: string, b: string): string | null => pinnedUnit(a) && pinnedUnit(b) ? null : pinnedUnit(a) ? b : pinnedUnit(b) || prototype ? a : smaller(a, b)
  // a pinned small thing is not cleared by moving something many times its size: that is said, and left to the person
  const outsized = (m: string, other: string): boolean => !prototype && pinnedUnit(other) && sizeOf(m) > OUTSIZED * sizeOf(other)
  Object.assign(ctx, { structs, fences: [...items.values()].filter((r: Json) => r.kind === 'fence'), unitOf, ok, pinnedUnit, mover, outsized })
  yield* siteChecks(ctx)
  yield* overlaps(ctx)
  yield* fences(ctx)
  yield* blockedPaths(ctx)
  yield* fireLanes(ctx)
  yield* entrances(ctx)
  if (!prototype) { yield* openings(ctx); yield* keepOuts(ctx); yield* waterChecks(ctx) }
  yield* world(ctx)
  yield* cameraShots(ctx)
  yield* cameraPaths(ctx)
}
