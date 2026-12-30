// Small kit pieces placed by generators and rules: fence panels, tables, trees, poles, flags, pennants, bunting.
// Ported from prototype/engine/prefabs.js.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import type { ArtRef } from '../art/requests'
import type { Parts, V3 } from './parts'

export const C = { truss: 0x9aa1aa, dark: 0x1d1f24, deck: 0x6b5a48, roof: 0x2a2c31, white: 0xf1eee8, red: 0xE41E2B, glass: 0x22262d, grass: 0x5f7f45 }

export function fencePanel(P: Parts, len: number, art: ArtRef | null | undefined, wh = 0.75): void {
  const top = Math.max(1.1, wh + 0.25)
  P.member([-len / 2, 0, 0], [-len / 2, top, 0], 0.03); P.member([-len / 2, top, 0], [len / 2, top, 0], 0.025)
  // with art or without (a build with no atlas), the panel is the wrap's own size: the checks see what the render shows
  if (art) P.plane(len - 0.05, wh, 0, top - 0.1 - wh / 2, 0.02, 'surface', 0xffffff, art)
  else P.box(len, wh, 0.02, 0, top - 0.1 - wh / 2, 0, 'matte', 0xb7bcc2)
}
export function table(P: Parts): void { P.box(2, 0.08, 0.8, 0, 0.75, 0, 'deck', 0x8a6a4a); for (const s of [-1, 1]) P.box(2, 0.06, 0.3, 0, 0.45, s * 0.6, 'deck', 0x8a6a4a) }
export function tree(P: Parts, h: number, tint: number): void { P.prim('cyl', 0.25, h * 0.45, 0.25, 0, h * 0.22, 0, 'matte', 0x5b4632); P.prim('ico', h * 0.36, h * 0.4, h * 0.36, 0, h * 0.68, 0, 'flat', tint) }
export function pole(P: Parts, h = 6, lamp = true): void { P.box(0.15, h, 0.15, 0, h / 2, 0, 'metal', 0x8d939b); if (lamp) P.box(0.6, 0.25, 0.3, 0, h, 0.1, 'matte', C.dark) }

// ── decorations ──
export const Q = (x: number, y: number, z: number): Quaternion => new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ'))
/** A triangle of cloth: the prism primitive pressed flat. dir 'down' hangs point-down (bunting), 'side' flies sideways (pennant). */
function pennantTri(P: Parts, x: number, y: number, z: number, base: number, len: number, yaw: number, color: number, dir: 'down' | 'side' = 'down'): void {
  const q = dir === 'down' ? Q(0, yaw, Math.PI) : Q(0, yaw, -Math.PI / 2)
  const off = dir === 'down' ? [0, -len / 2, 0] : [len / 2, 0, 0]; const [ox, oz] = [off[0] * Math.cos(yaw), -off[0] * Math.sin(yaw)]
  P.add('prism', 'cloth', color, new Matrix4().compose(new Vector3(x + ox, y + off[1], z + oz), q, new Vector3(base, len, 0.015)))
}
/** A flag on top of a pole (the pole's frame): a small cloth panel flying to the side. */
export function flag(P: Parts, h: number, w = 1.2, fh = 0.8, color = C.red): void { P.box(w, fh, 0.02, w / 2 + 0.08, h - fh / 2 - 0.05, 0, 'cloth', color); P.prim('ico', 0.09, 0.09, 0.09, 0, h + 0.05, 0, 'metal', 0xd8c27a) }
/** A tiny pennant on a stick: for roofs and counters. */
export function pennant(P: Parts, x: number, y: number, z: number, color = C.red, size = 0.35): void { P.box(0.02, size * 2.2, 0.02, x, y + size * 1.1, z, 'metal', 0x8d939b); pennantTri(P, x + 0.01, y + size * 2.2 - size * 0.3, z, size * 0.6, size, 0, color, 'side') }
/** A string of bunting from a to b ([x, y, z] in the current frame), sagging in the middle, flags every 0.45 m. */
export function buntingString(P: Parts, a: V3, b: V3, sag = 0.6, colors: number[] = [C.red, C.white], flagLen = 0.35): void {
  const L = Math.hypot(b[0] - a[0], b[2] - a[2]), n = Math.max(2, Math.round(L / 0.45)), yaw = Math.atan2(b[0] - a[0], b[2] - a[2]) - Math.PI / 2
  const at = (t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * sag * t * (1 - t), a[2] + (b[2] - a[2]) * t]
  const seg = 8; for (let k = 0; k < seg; k++) P.member(at(k / seg), at((k + 1) / seg), 0.012, 'matte', 0xf1eee8)
  for (let i = 1; i < n; i++) { const [x, y, z] = at(i / n); pennantTri(P, x, y - 0.01, z, flagLen * 0.85, flagLen, yaw, colors[i % colors.length], 'down') }
}
