// Truss: a square section of four chords with zig-zag lacing, straight or along a curve. Truss keeps its real
// section (0.4–0.6 m) whatever the size asked for. Ported from prototype/engine/prefabs.js.
import { Vector3 } from 'three'
import type { Parts, V3 } from './parts'

/** A square truss from a to b (section s): four chords and zig-zag lacing on each face. */
export function truss(P: Parts, a: V3, b: V3, s = 0.5): void {
  const A = new Vector3(...a), B = new Vector3(...b), d = B.clone().sub(A), L = d.length(); if (L < 1e-3) return
  const t = d.clone().normalize(), ref = Math.abs(t.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)
  const u = new Vector3().crossVectors(t, ref).normalize(), v = new Vector3().crossVectors(t, u).normalize()
  const off = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => u.clone().multiplyScalar(i * s / 2).add(v.clone().multiplyScalar(j * s / 2)))
  s = s > 0.05 ? s : 0.05; const rc = s * 0.07, rl = s * 0.035, n = Math.max(1, Math.min(20000, Math.round(L / s)))
  for (const o of off) P.member(A.clone().add(o).toArray(), B.clone().add(o).toArray(), rc)
  for (let k = 0; k < n; k++) for (let f = 0; f < 4; f++) {
    const o1 = off[f], o2 = off[(f + 1) % 4], z0 = (k / n) * L, z1 = ((k + 1) / n) * L
    const p = (o: Vector3, z: number): V3 => A.clone().add(t.clone().multiplyScalar(z)).add(o).toArray()
    P.member(k % 2 ? p(o1, z0) : p(o2, z0), k % 2 ? p(o2, z1) : p(o1, z1), rl)
  }
}
/** Truss along a curve of 3D points, its section held square to the curve and to `normal` (the curve's plane).
 *  Neighbouring segments share their chord points, so joints meet instead of overlapping. */
export function trussCurve(P: Parts, pts: V3[], s = 0.5, normal: V3 = [0, 0, 1], closed = false): void {
  const N = new Vector3(...normal).normalize(), V = pts.map((p) => new Vector3(...p)), n = V.length
  const node = (i: number) => {
    const a = V[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = V[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]
    const t = b.clone().sub(a).normalize(), bi = new Vector3().crossVectors(t, N).normalize()
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i2, j]) => V[i].clone().add(N.clone().multiplyScalar(i2 * s / 2)).add(bi.clone().multiplyScalar(j * s / 2)))
  }
  const nodes = V.map((_, i) => node(i)), rc = s * 0.07, rl = s * 0.035
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = nodes[i], b = nodes[(i + 1) % n]
    for (let f = 0; f < 4; f++) { P.member(a[f].toArray(), b[f].toArray(), rc); P.member((i % 2 ? a[f] : a[(f + 1) % 4]).toArray(), (i % 2 ? b[(f + 1) % 4] : b[f]).toArray(), rl) }
  }
}

/** A solid in a structure's own frame: a footprint centred at (x, z) with a height band. */
export interface LocalSolid { x: number; z: number; hw: number; hd: number; y0: number; y1: number }
/** What a slanted truss leg blocks, as a few short boxes along it (a leg is open lattice: a slab across the
 *  whole frame would block a camera that sees straight through it). */
export function legSolids(a: V3, b: V3, thick = 0.45, n = 4): LocalSolid[] {
  const out: LocalSolid[] = []
  for (let i = 0; i < n; i++) {
    const p = (t: number) => a.map((v, k) => v + (b[k] - v) * t), p0 = p(i / n), p1 = p((i + 1) / n)
    out.push({ x: (p0[0] + p1[0]) / 2, z: (p0[2] + p1[2]) / 2, hw: Math.abs(p1[0] - p0[0]) / 2 + thick / 2, hd: Math.abs(p1[2] - p0[2]) / 2 + thick / 2, y0: Math.min(p0[1], p1[1]), y1: Math.max(p0[1], p1[1]) })
  }
  return out
}
