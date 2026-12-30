// The Shots workspace's model (features/set-views.clan; ui-spec §8.1-8.2): one shot is one camera of the set, in rank
// order (the order its views go to the Storyboard). The lens is shown in mm on one 36 mm-wide filmback while the plan
// stores the vertical field of view (`fov`, three's); the height is said in words and metres; the aspect is one of the
// four a still is made at. Every person's change is one document write (one LocalUndo step), as field patches to
// sets[id].cameras/<camera>/<field>. Pure apart from the writes: no three, no engine.

import { rankBetween } from '../../../../clan-store/src/rank'
import type { SetCamera } from '../../contracts/types'
import { updateDoc } from '../../doc/store'
import type { DocumentStore } from '../../doc/types'
import { fmt, setOf, setsOf, type SetEntity, type Vec2 } from '../model'

export type Vec3 = [number, number, number]

/** The aspects a shot is made at (ui-spec §8.2) and the still's pixel size for each (decision: the long side is 1600 px,
 *  the size the engine's shots were measured at; set-views open question 3). */
export const ASPECTS = [
  { id: '16:9', w: 16, h: 9, still: { w: 1600, h: 900 } },
  { id: '9:16', w: 9, h: 16, still: { w: 900, h: 1600 } },
  { id: '4:5', w: 4, h: 5, still: { w: 1280, h: 1600 } },
  { id: '1:1', w: 1, h: 1, still: { w: 1600, h: 1600 } },
] as const
export type AspectId = (typeof ASPECTS)[number]['id']
/** The longest side of a still, in pixels. The studio's square canvas is this size. */
export const STILL_LONG = 1600

/** A camera's aspect as a number: "16:9", 16/9 or absent (16:9, the checks' own assumption). A plan camera is square. */
export function aspectOf(c: { aspect?: unknown; plan?: boolean }): number {
  if (c.plan) return 1
  const a = c.aspect
  if (typeof a === 'number' && Number.isFinite(a) && a >= 0.2 && a <= 5) return a
  if (typeof a === 'string') {
    const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*[:/x×]\s*([0-9]+(?:\.[0-9]+)?)\s*$/.exec(a)
    if (m && +m[2]! > 0) {
      const v = +m[1]! / +m[2]!
      if (v >= 0.2 && v <= 5) return v
    }
  }
  return 16 / 9
}

/** The named aspect nearest a number ("16:9"), for the picker. */
export function aspectId(a: number): AspectId {
  let best: AspectId = '16:9'
  let d = Infinity
  for (const x of ASPECTS) {
    const e = Math.abs(Math.log(a / (x.w / x.h)))
    if (e < d) { d = e; best = x.id }
  }
  return best
}

/** The still's size at an aspect: the long side STILL_LONG, the short side to the aspect (even pixels). */
export function stillSize(aspect: number): { w: number; h: number } {
  const named = ASPECTS.find((x) => Math.abs(x.w / x.h - aspect) < 1e-3)
  if (named) return { ...named.still }
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
  return aspect >= 1 ? { w: STILL_LONG, h: even(STILL_LONG / aspect) } : { w: even(STILL_LONG * aspect), h: STILL_LONG }
}

// ── the lens: mm on one 36 mm-wide filmback, the plan's vertical fov ────────────────────────────────────────────

export const LENSES = [14, 24, 35, 50, 85] as const
const FILMBACK_HALF = 18
const DEG = Math.PI / 180

/** The lens in mm for a vertical field of view (degrees) at an aspect. */
export function mmOf(fov: number, aspect: number): number {
  const h = Math.atan(Math.tan((fov * DEG) / 2) * aspect)
  return FILMBACK_HALF / Math.tan(h)
}

/** The vertical field of view (degrees) a lens in mm gives at an aspect. */
export function fovOf(mm: number, aspect: number): number {
  const h = Math.atan(FILMBACK_HALF / mm)
  return Math.round(((2 * Math.atan(Math.tan(h) / aspect)) / DEG) * 100) / 100
}

/** The lens for the screen: "24 mm". */
export const lensWords = (fov: number, aspect: number): string => `${Math.round(mmOf(fov, aspect))} mm`

/** A height in words and metres (ui-spec §8.2): "eye level 1.7 m", "raised 4 m", "crane 12 m", "drone 60 m". */
export function heightWords(y: number): string {
  const word = y <= 2.4 ? 'eye level' : y <= 6 ? 'raised' : y <= 30 ? 'crane' : 'drone'
  return `${word} ${fmt(y)} m`
}

// ── reading ───────────────────────────────────────────────────────────────────────────────────────────────

export interface Shot {
  id: string
  name: string
  cam: SetCamera
  kind: 'eye' | 'plan' | 'ride'
  aspect: number
  /** The view this camera last made (sets[id].views). */
  view?: { ref: string; at: string }
}

/** The set's shots: its cameras in rank order (then id), one shot per camera (ui-spec §8.1). */
export function shotsOf(set: Pick<SetEntity, 'cameras' | 'views'>): Shot[] {
  return Object.entries(set.cameras ?? {})
    .sort(([a, x], [b, y]) => ((x.rank ?? '') < (y.rank ?? '') ? -1 : (x.rank ?? '') > (y.rank ?? '') ? 1 : a < b ? -1 : a > b ? 1 : 0))
    .map(([id, cam]) => ({
      id,
      name: (typeof cam.name === 'string' && cam.name.trim()) || id.replace(/_/g, ' '),
      cam,
      kind: cam.plan ? 'plan' : cam.attach ? 'ride' : 'eye',
      aspect: aspectOf(cam),
      ...(set.views?.[id] ? { view: set.views[id] } : {}),
    }))
}

/** How many of the set's shots have been sent (their view was made and sent on at least once). */
export const sentCount = (set: Pick<SetEntity, 'cameras' | 'views'>): number => shotsOf(set).filter((s) => s.view).length

/** What a row says under the name: "24 mm · 16:9 · eye level 1.7 m", "Top · 1:1", "rides wheel.gondola[3]". */
export function shotFacts(s: Shot): string {
  if (s.kind === 'plan') return 'Top view · 1:1'
  const parts = [typeof s.cam.fov === 'number' ? lensWords(s.cam.fov, s.aspect) : lensWords(45, s.aspect), aspectId(s.aspect)]
  if (s.kind === 'ride') parts.push(`rides ${s.cam.attach}`)
  else if (s.cam.pos) parts.push(heightWords(s.cam.pos[1]))
  return parts.join(' · ')
}

// ── a camera from the view ────────────────────────────────────────────────────────────────────────────────

/** A camera that shows what the plan view shows (+ Shot from this view, C, in Plan): the same centre and width, seen
 *  from the south (the plan's bottom edge) at 35° down through a 35 mm lens at 16:9. A straight-down still is the plan
 *  itself, which the card already shows; a storyboard wants a view into the set (set-views decision). */
export function cameraFromPlan(centre: Vec2, halfWidth: number): NewCamera {
  const aspect = 16 / 9
  const fov = fovOf(35, aspect)
  const hHalf = Math.atan(Math.tan((fov * DEG) / 2) * aspect)
  const d = Math.max(8, halfWidth / Math.tan(hHalf))
  const down = 35 * DEG
  const r = (n: number) => Math.round(n * 100) / 100
  return { pos: [r(centre[0]), r(Math.max(1.7, d * Math.sin(down))), r(centre[1] + d * Math.cos(down))], look: [r(centre[0]), AIM_Y, r(centre[1])], fov, aspect: '16:9' }
}

// ── look-through navigation (pure): the camera moves, what it looks at moves with it ─────────────────────────

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2])
const round3 = (a: Vec3): Vec3 => [Math.round(a[0] * 100) / 100, Math.round(a[1] * 100) / 100, Math.round(a[2] * 100) / 100]
/** Keep the camera above the ground (0.3 m) and on the site's map (100 km, the schema's bound). */
const ground = (p: Vec3): Vec3 => [Math.max(-1e5, Math.min(1e5, p[0])), Math.max(0.3, Math.min(1e5, p[1])), Math.max(-1e5, Math.min(1e5, p[2]))]

export interface CamPose { pos: Vec3; look: Vec3 }

// ── where a shot aims: a point on the site, never under it ─────────────────────────────────────────────────

/** The height a new shot aims at (metres): about a person's eye, so an eye-level shot looks out level and shows the
 *  horizon, and a drone looks down at the point. A camera lower than this aims at its own height. */
export const AIM_Y = 1.5

/** The height a camera standing `y` metres up aims at when its aim height is no use (under the ground). */
export const aimHeight = (y: number): number => Math.max(0, Math.min(y, AIM_Y))

/** A camera moved to height `y`, still aimed at the same point: the Camera height field and its presets. The aim has a
 *  height of its own (the Aim height field, #561), which this never writes over; only one under the ground is put right.
 *  UAT 2026-12-21: the height used to move the look point up or down with the camera, so a shot made from the plan
 *  hundreds of metres up and set to eye level 1.7 m looked at a point hundreds of metres under the ground, and every
 *  eye-level view was the ground's colour from edge to edge. */
export function atHeight(c: CamPose, y: number): CamPose {
  return aimed({ pos: [c.pos[0], y, c.pos[2]], look: c.look })
}

/** A shot's camera as it is drawn (look-through, the stills a send makes): the "Looks at" point is on the site, so a
 *  look point under the ground (written before atHeight, or by hand) is put back at aimHeight of the camera. One that
 *  is on or above the ground is drawn as it is. */
export function aimed(c: CamPose): CamPose {
  const y = c.look[1] < 0 ? aimHeight(c.pos[1]) : c.look[1]
  // aimed at the very point it stands on (straight down, then lowered to it): aim at the ground under it
  const same = Math.hypot(c.look[0] - c.pos[0], y - c.pos[1], c.look[2] - c.pos[2]) < 1e-3
  if (y === c.look[1] && !same) return c
  return { pos: c.pos, look: [c.look[0], same ? 0 : y, c.look[2]] }
}

/** A move's pose with its look point kept on or above the ground: a look under it is brought up along the same line of
 *  sight to where that line meets the ground, so the view is the same and aimed() never has to change it. */
function onGround(c: CamPose): CamPose {
  const [px, py, pz] = c.pos, [lx, ly, lz] = c.look
  if (!(ly < 0) || !(py > 0)) return c
  const t = py / (py - ly)
  return { pos: c.pos, look: round3([px + (lx - px) * t, 0, pz + (lz - pz) * t]) }
}

/** A stored camera's pos and look drawn as aimed(), the rest of it as it is; a ride or the plan's top view unchanged. */
export function drawnCamera<C extends { pos?: unknown; look?: unknown; plan?: unknown; attach?: unknown }>(cam: C): C {
  if (cam.plan || cam.attach || !isVec3(cam.pos) || !isVec3(cam.look)) return cam
  const a = aimed({ pos: cam.pos, look: cam.look })
  return a.look === cam.look ? cam : { ...cam, look: a.look }
}

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))

/** A camera before it has a rank (Omit over SetCamera's index signature would lose its named fields). */
export type NewCamera = Partial<Pick<SetCamera, 'name' | 'pos' | 'look' | 'fov' | 'plan' | 'attach'>> & { aspect?: string | number; note?: string; [field: string]: unknown }

/** Turn the camera where it stands (drag): pan by dx, tilt by dy (radians), the distance to what it looks at kept;
 *  the tilt stops short of straight up or down. */
export function turn(c: CamPose, yaw: number, pitch: number): CamPose {
  const d = sub(c.look, c.pos)
  const r = len(d) || 1
  const az = Math.atan2(d[0], -d[2]) + yaw
  const el = Math.max(-1.5, Math.min(1.5, Math.asin(Math.max(-1, Math.min(1, d[1] / r))) + pitch))
  const look: Vec3 = [c.pos[0] + r * Math.cos(el) * Math.sin(az), c.pos[1] + r * Math.sin(el), c.pos[2] - r * Math.cos(el) * Math.cos(az)]
  return onGround({ pos: round3(c.pos), look: round3(look) })
}

/** Orbit round what the camera looks at (Alt-drag): the camera moves on a sphere about `look`. */
export function orbit(c: CamPose, yaw: number, pitch: number): CamPose {
  const d = sub(c.pos, c.look)
  const r = len(d) || 1
  const az = Math.atan2(d[0], d[2]) + yaw
  const el = Math.max(-0.05, Math.min(1.55, Math.asin(Math.max(-1, Math.min(1, d[1] / r))) + pitch))
  const pos = ground([c.look[0] + r * Math.cos(el) * Math.sin(az), c.look[1] + r * Math.sin(el), c.look[2] + r * Math.cos(el) * Math.cos(az)])
  return { pos: round3(pos), look: round3(c.look) }
}

/** Move sideways and up (right-drag or Shift-drag): `right` and `up` in metres on the screen's axes. */
export function truck(c: CamPose, right: number, up: number): CamPose {
  const f = sub(c.look, c.pos)
  const side: Vec3 = [-f[2], 0, f[0]]
  const sl = len(side) || 1
  const move = add(scale(side, right / sl), [0, up, 0])
  const pos = ground(add(c.pos, move))
  const by = sub(pos, c.pos)
  return onGround({ pos: round3(pos), look: round3(add(c.look, by)) })
}

/** Move along the view (wheel): forward by `m` metres; what it looks at moves with it. */
export function dolly(c: CamPose, m: number): CamPose {
  const f = sub(c.look, c.pos)
  const step = scale(f, m / (len(f) || 1))
  const pos = ground(add(c.pos, step))
  const by = sub(pos, c.pos)
  return onGround({ pos: round3(pos), look: round3(add(c.look, by)) })
}

/** Walking pace in look-through, and with Shift (metres a second). */
export const WALK_MPS = 3
export const RUN_MPS = 10

/** A walk's step (W A S D): metres to the right and forward of where the camera faces, over the ground. A camera looking
 *  straight down walks north. */
export function stride(c: CamPose, right: number, forward: number): Vec3 {
  const x = c.look[0] - c.pos[0], z = c.look[2] - c.pos[2], l = Math.hypot(x, z)
  const [fx, fz] = l > 1e-6 ? [x / l, z / l] : [0, -1]
  return [fx * forward - fz * right, 0, fz * forward + fx * right]
}
/** The camera and what it looks at moved together: its height, and the look point's, stay. Not rounded: a walk is many
 *  small steps, rounded once when it is saved (settled). */
export const moveBy = (c: CamPose, by: Vec3): CamPose => ({ pos: ground(add(c.pos, by)), look: add(c.look, by) })
/** A pose as it is stored: to the centimetre. */
export const settled = (c: CamPose): CamPose => ({ pos: round3(c.pos), look: round3(c.look) })

// ── writing: each is one person's step ────────────────────────────────────────────────────────────────────

/** A free id and name for a new shot: shot_1 / "Shot 1", the next number free. */
export function freeShot(set: Pick<SetEntity, 'cameras'>): { id: string; name: string } {
  const cams = set.cameras ?? {}
  const names = new Set(Object.values(cams).map((c) => (typeof c.name === 'string' ? c.name : '')))
  for (let n = 1; ; n++) {
    const id = `shot_${n}`
    if (!cams[id] && !names.has(`Shot ${n}`)) return { id, name: `Shot ${n}` }
  }
}

/** A rank after `last` (a fractional key); a rank the keys can't extend (a plan's own "c0000") gets a letter on the end,
 *  which still sorts after it and fits the schema's pattern. */
function rankAfter(last: string | null): string {
  try { return rankBetween(last, null) } catch { return `${last}V`.slice(0, 64) }
}

/** + Shot from this view (C): a new camera at the end of the shot order. One step. Resolves the camera's id. */
export async function addShot(store: DocumentStore, setId: string, cam: NewCamera): Promise<string | null> {
  const set = setOf(store.get(), setId)
  if (!set) return null
  if (Object.keys(set.cameras ?? {}).length >= 100) return null
  const { id, name } = freeShot(set)
  const last = shotsOf(set).at(-1)?.cam.rank ?? null
  const rank = rankAfter(last)
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (!s) return
    s.cameras ??= {}
    s.cameras[id] = { ...structuredClone(cam), name: (cam.name as string | undefined) ?? name, rank } as SetCamera
  }, `add shot "${(cam.name as string | undefined) ?? name}"`)
  return id
}

/** Change a shot's camera (the inspector, a look-through move): one step. `undefined` takes a field out. */
export async function changeShot(store: DocumentStore, setId: string, camId: string, fields: Partial<Record<keyof SetCamera, unknown>>, words: string): Promise<boolean> {
  const cam = setOf(store.get(), setId)?.cameras?.[camId]
  if (!cam) return false
  await updateDoc(store, (d) => {
    const c = setsOf(d)[setId]?.cameras?.[camId]
    if (!c) return
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'rank') continue
      if (v === undefined) delete (c as Record<string, unknown>)[k]
      else (c as Record<string, unknown>)[k] = structuredClone(v)
    }
  }, words)
  return true
}

/** Take a shot out: its camera, its entry in `views` (the still stays a picture in the project) and its camera moves
 *  (features/set-phases-more.clan). One step. */
export async function deleteShot(store: DocumentStore, setId: string, camId: string): Promise<boolean> {
  const set = setOf(store.get(), setId)
  const cam = set?.cameras?.[camId]
  if (!set || !cam) return false
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (!s) return
    delete s.cameras?.[camId]
    if (s.views) delete s.views[camId]
    for (const [id, m] of Object.entries(s.camera_paths ?? {})) if (m.camera === camId) delete s.camera_paths![id]
    if (s.camera_paths && !Object.keys(s.camera_paths).length) delete s.camera_paths
  }, `delete shot "${(cam.name as string | undefined) ?? camId}"`)
  return true
}

/** Move a shot one place earlier (-1) or later (+1) in the order its views go out. One step. */
export async function moveShot(store: DocumentStore, setId: string, camId: string, by: -1 | 1): Promise<boolean> {
  const set = setOf(store.get(), setId)
  if (!set) return false
  const list = shotsOf(set)
  const i = list.findIndex((s) => s.id === camId)
  const j = i + by
  if (i < 0 || j < 0 || j >= list.length) return false
  // the new rank sits between the neighbours on the far side of the one it passes
  const lo = by < 0 ? list[j - 1]?.cam.rank ?? null : list[j]!.cam.rank
  const hi = by < 0 ? list[j]!.cam.rank : list[j + 1]?.cam.rank ?? null
  let rank: string
  try { rank = rankBetween(lo, hi) } catch { return false }
  await updateDoc(store, (d) => {
    const c = setsOf(d)[setId]?.cameras?.[camId]
    if (c) c.rank = rank
  }, `move shot "${list[i]!.name}" ${by < 0 ? 'earlier' : 'later'}`)
  return true
}
