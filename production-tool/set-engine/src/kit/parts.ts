// Parts. Prefabs never make meshes: they emit parts (a unit primitive, a material class, a colour, a matrix).
// render/batch.ts groups every part by (primitive, material class, atlas page) into one InstancedMesh, so a
// thousand fence panels or forty stalls cost the same draw calls as one. Moving parts (a wheel's ring, its
// gondolas) belong to a moving group. Pure data on three's math only (no renderer, no DOM): it runs in a worker.
// Ported from prototype/engine/batch.js (the Parts half).
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import type { ArtRef } from '../art/requests'

export type Prim = 'box' | 'cyl' | 'cyl6' | 'prism' | 'ico' | 'disc' | 'plane' | 'cyl32'
export type V3 = [number, number, number]
/** How a moving group moves: spin about an axis, orbit (gondolas that stay upright), or swing (a pendulum). */
export type Motion =
  | { type: 'spin'; axis?: 'x' | 'y' | 'z'; speed: number }
  | { type: 'orbit'; speed: number; cy: number }
  | { type: 'swing'; axis?: 'x' | 'y' | 'z'; amp: number; period: number }
export interface MoveGroup { id: string; motion: Motion; pivot: Matrix4 }
export interface Part {
  prim: Prim
  mat: string
  color: number
  m: Matrix4
  sid: string | null
  move: string | null
  art?: ArtRef | null
  /** What part of its item this is, when a view may hide it alone: 'roof' (a tent's; render/batch.ts poseBatches).
   *  Not part of its sid or its place: the pin check and the stills see the part as they did. */
  tag?: string
}
export interface Mark { n: number; depth: number; moves: Set<string>; sid: string | null }

const Y = new Vector3(0, 1, 0)
const V = (x: number, y: number, z: number) => new Vector3(x, y, z)

/** The part collector. Prefabs call box(), member(), plane()… in their own frame; push() places a frame. */
export class Parts {
  list: Part[] = []
  stack: Matrix4[] = [new Matrix4()]
  sid: string | null = null
  move: string | null = null
  /** The tag parts made from here on carry (Part.tag), until it is set back to null. */
  tag: string | null = null
  moves = new Map<string, MoveGroup>()
  limit = Infinity
  base = 0
  /** Where things stand, to undo one item that failed: its parts, frames and moving groups are taken back out. */
  mark(): Mark { return { n: this.list.length, depth: this.stack.length, moves: new Set(this.moves.keys()), sid: this.sid } }
  undo(k: Mark): void { this.list.length = k.n; this.stack.length = k.depth; for (const id of [...this.moves.keys()]) if (!k.moves.has(id)) this.moves.delete(id); this.move = null; this.sid = k.sid; this.limit = Infinity }
  get top(): Matrix4 { return this.stack[this.stack.length - 1] }
  push(x = 0, y = 0, z = 0, yaw = 0, s = 1): void { const m = new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(Y, yaw), new Vector3(s, s, s)); this.stack.push(this.top.clone().multiply(m)) }
  pushM(m: Matrix4): void { this.stack.push(this.top.clone().multiply(m)) }
  pop(): void { this.stack.pop() }
  /** Parts emitted until endMove() belong to a moving group: { type:'spin', axis, speed } or { type:'orbit', … }. */
  beginMove(id: string, motion: Motion): void { this.moves.set(id, { id, motion, pivot: this.top.clone() }); this.move = id; this.stack.push(new Matrix4()) }
  endMove(): void { this.move = null; this.stack.pop() }
  /** Every part is checked as it's made: a matrix with a NaN or an endless number never reaches the GPU, and one
   *  item can't run away with millions of parts (limit is set per item by the compiler). Either throws PartError. */
  add(prim: Prim, mat: string, color: number, local: Matrix4, extra?: { art?: ArtRef | null }): void {
    const m = this.top.clone().multiply(local), e = m.elements
    for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) throw new PartError('bad', `a ${prim} came out with a position or size that is not a number`)
    if (this.list.length >= this.limit) throw new PartError('many', `it makes more than ${(this.limit - this.base).toLocaleString('en')} parts`)
    this.list.push({ prim, mat, color, m, sid: this.sid, move: this.move, ...extra, ...(this.tag ? { tag: this.tag } : {}) })
  }
  /** An axis-aligned box: size (w, h, d), its centre at (x, y, z) in the current frame, turned by yaw. */
  box(w: number, h: number, d: number, x: number, y: number, z: number, mat = 'matte', color = 0xcccccc, yaw = 0, pitch = 0): void {
    const q = new Quaternion().setFromEuler(new Euler(pitch, yaw, 0, 'YXZ'))
    this.add('box', mat, color, new Matrix4().compose(V(x, y, z), q, V(Math.max(w, 1e-3), Math.max(h, 1e-3), Math.max(d, 1e-3))))
  }
  prim(prim: Prim, sx: number, sy: number, sz: number, x: number, y: number, z: number, mat: string, color: number, yaw = 0): void { this.add(prim, mat, color, new Matrix4().compose(V(x, y, z), new Quaternion().setFromAxisAngle(Y, yaw), V(sx, sy, sz))) }
  /** A round member (tube) from a to b, radius r. Thin members (lattice, spokes, rails) are open 6-sided tubes:
   *  12 triangles, not 32; their ends meet joints, so caps never show. A funfair is ~40 k of them. */
  member(a: V3, b: V3, r: number, mat = 'metal', color = 0x8d939b): void {
    const A = V(...a), B = V(...b), d = B.clone().sub(A), L = d.length(); if (L < 1e-4) return
    const q = new Quaternion().setFromUnitVectors(Y, d.normalize())
    this.add(r < 0.15 ? 'cyl6' : 'cyl', mat, color, new Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, V(r, L, r)))
  }
  /** A flat surface facing local +z: size w × h, its centre at (x, y, z). art: the surface's art (an ArtRef). */
  plane(w: number, h: number, x: number, y: number, z: number, mat: string, color: number | null | undefined, art: ArtRef | null | undefined, yaw = 0): void { this.add('plane', mat, color ?? 0xffffff, new Matrix4().compose(V(x, y, z), new Quaternion().setFromAxisAngle(Y, yaw), V(w, h, 1)), { art }) }
}
export class PartError extends Error {
  kind: 'bad' | 'many'
  constructor(kind: 'bad' | 'many', msg: string) { super(msg); this.kind = kind }
}

// ── moving parts: where a part is at time t (shared by the renderer and the checks) ──
const _R = new Matrix4(), _off = new Vector3(), _q = new Quaternion(), _sc = new Vector3(), _P2 = new Vector3()
const AXIS = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) }
/** Where a moving part is at time t: its group's pivot × the motion at t × the part's own place. Shared by the
 *  renderer and the checks, so what's checked over time is exactly what's drawn. */
export function poseMove(move: MoveGroup, local: Matrix4, t: number, out: Matrix4 = new Matrix4()): Matrix4 {
  const mo = move.motion
  if (mo.type === 'swing') return out.copy(move.pivot).multiply(_R.makeRotationAxis(AXIS[mo.axis || 'z'], mo.period > 0 ? mo.amp * Math.sin(2 * Math.PI * t / mo.period) : 0)).multiply(local)
  if (mo.type === 'spin') return out.copy(move.pivot).multiply(_R.makeRotationAxis(AXIS[mo.axis || 'y'], t * mo.speed)).multiply(local)
  if (mo.type === 'orbit') {
    // each gondola rides a point on the circle and stays upright
    local.decompose(_off, _q, _sc); const r = Math.hypot(_off.y - mo.cy, _off.z), ang = Math.atan2(_off.y - mo.cy, _off.z) + t * mo.speed
    return out.copy(move.pivot).multiply(_R.compose(_P2.set(_off.x, mo.cy + Math.sin(ang) * r, Math.cos(ang) * r), _q, _sc))
  }
  return out.copy(move.pivot).multiply(local)
}
/** How long one motion takes to repeat, in seconds. */
export const motionPeriod = (mo: Motion): number => mo.type === 'swing' ? (mo.period > 0 ? mo.period : Infinity) : Math.abs(2 * Math.PI / (mo.speed || 1e-9))
