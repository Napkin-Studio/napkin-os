// Camera moves (features/set-phases-more.clan): where a move's camera is at a time. One rule, straight lines between
// keys, the same the camera_path_collides check sweeps (plan/checks/camera-path.ts), so what the room plays, what it
// draws and what it checks are the same path. Pure data: no three, no build.

import type { Json } from '../types'

export type V3 = [number, number, number]
export interface Pose { pos: V3; look: V3 | null; fov: number | null }
export interface Key { t: number; pos: V3; look?: V3; fov?: number }

const v3 = (v: Json): v is V3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
const lerp = (a: number, b: number, u: number): number => a + (b - a) * u
const lerp3 = (a: V3, b: V3, u: number): V3 => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)]

/** A move's keys that can be read (a time and a pos), in time order. */
export function keysOf(move: Json): Key[] {
  const keys = Array.isArray(move?.keys) ? move.keys : []
  return keys.filter((k: Json) => k && typeof k.t === 'number' && Number.isFinite(k.t) && v3(k.pos))
    .map((k: Json): Key => ({ t: k.t, pos: k.pos, ...(v3(k.look) ? { look: k.look } : {}), ...(typeof k.fov === 'number' ? { fov: k.fov } : {}) }))
    .sort((a: Key, b: Key) => a.t - b.t)
}

/** How long a move lasts, seconds (its last key's time less its first's). */
export function moveLength(move: Json): number {
  const k = keysOf(move)
  return k.length >= 2 ? k[k.length - 1]!.t - k[0]!.t : 0
}

/** One of pos, look or fov at time t: straight between the two keys either side that say it; before the first such key
 *  its value, after the last its value; null when no key says it. */
function at<T>(keys: readonly Key[], t: number, get: (k: Key) => T | undefined, mix: (a: T, b: T, u: number) => T): T | null {
  let prev: Key | null = null
  for (const k of keys) {
    const v = get(k)
    if (v === undefined) continue
    if (k.t >= t) {
      if (!prev || k.t === t) return v
      const pv = get(prev)!, u = (t - prev.t) / (k.t - prev.t)
      return mix(pv, v, u)
    }
    prev = k
  }
  return prev ? get(prev)! : null
}

/** Where a move's camera is at time t (seconds from the move's own clock, as its keys say): its pos, look and fov,
 *  straight between keys. Before the first key it is at the first; after the last, at the last. A key without a look
 *  or a fov takes it from the keys either side; a move none of whose keys says one gives null (the camera's own). */
export function moveAt(move: Json, t: number): Pose | null {
  const keys = keysOf(move)
  if (!keys.length) return null
  const pos = at(keys, t, (k) => k.pos, lerp3)!
  const look = at(keys, t, (k) => k.look, lerp3)
  const fov = at(keys, t, (k) => k.fov, lerp)
  return { pos, look, fov }
}

/** The moves of a plan (the document's map, or the build list) that are for one camera, by id: [id, move]. */
export function movesOfCamera(moves: Json, camId: string): [string, Json][] {
  const rows: [string, Json][] = Array.isArray(moves)
    ? moves.filter((m: Json) => m && typeof m === 'object').map((m: Json) => [String(m.name ?? ''), m] as [string, Json])
    : moves && typeof moves === 'object' ? Object.entries<Json>(moves) : []
  return rows.filter(([, m]) => m?.camera === camId)
}
