// What a Set view shows, in words (UAT 2026-12-21 R50): a view goes to the Storyboard as a layout picture named
// set_<camera>, and its picture is a blocking render (placeholder figures, flat tents). With no words beside it the
// Director paired view N with beat N. Each view now goes with its shot's name, the shot's note and the set items in
// frame, nearest first (relay-api JobInput.refs[].about), so the Director pairs a view with a beat by what it shows.
// Pure: the camera and the plan's items only, no three.

import type { Id, ProductionDocument } from '../../contracts/types'
import { itemName, itemsInOrder, setsOf, type SetEntity, type SetItem } from '../model'
import { aspectOf, heightWords, shotsOf } from './shots'

type Doc = ProductionDocument
type V3 = [number, number, number]

/** The most items a view's words name. */
export const ITEMS_MAX = 6
/** The longest a view's words are (relay-api refs[].about maxLength). */
export const ABOUT_MAX = 300

/** Where an item stands, [x, y, z]: its `at` on the ground at half its height, else the middle of its points. */
function placeOf(it: SetItem): V3 | undefined {
  const y = typeof it.h === 'number' && it.h > 0 ? it.h / 2 : 1
  if (Array.isArray(it.at) && it.at.length >= 2 && it.at.every((n) => typeof n === 'number')) return [it.at[0], y, it.at[1]]
  const pts = Array.isArray(it.points) ? it.points.filter((p) => Array.isArray(p) && p.length >= 2) : []
  if (!pts.length) return undefined
  const mid = pts[Math.floor((pts.length - 1) / 2)]!
  return [mid[0], 0.5, mid[1]]
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a: V3): V3 => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n] }

/** The names of the set's items a camera sees, nearest first, at most ITEMS_MAX: each item's place projected through the
 *  camera's lens (its vertical fov at its aspect). None for a top view or a camera that rides an item. */
export function itemsInFrame(set: Pick<SetEntity, 'items' | 'cameras'>, camId: string): string[] {
  const cam = set.cameras?.[camId]
  if (!cam || cam.plan || cam.attach || !cam.pos || !cam.look) return []
  const pos = cam.pos as V3
  const fwd = unit(sub(cam.look as V3, pos))
  const right = unit(cross(fwd, [0, 1, 0]))
  const up = cross(right, fwd)
  const fov = typeof cam.fov === 'number' && cam.fov > 0 ? cam.fov : 45
  const tanV = Math.tan((fov * Math.PI) / 360)
  const tanH = tanV * aspectOf(cam)
  const seen: { name: string; depth: number }[] = []
  for (const it of itemsInOrder(set)) {
    const p = placeOf(it)
    if (!p) continue
    const d = sub(p, pos)
    const depth = dot(d, fwd)
    if (depth <= 0.5) continue
    if (Math.abs(dot(d, right) / (depth * tanH)) > 1 || Math.abs(dot(d, up) / (depth * tanV)) > 1) continue
    seen.push({ name: itemName(it.id, it), depth })
  }
  const names = seen.sort((a, b) => a.depth - b.depth).map((s) => s.name)
  return [...new Set(names)].slice(0, ITEMS_MAX)
}

/** The set and camera a view's ref was made from, if it is a Set view. */
export function viewOf(d: Doc, refId: Id): { set: SetEntity; camId: string } | undefined {
  for (const set of Object.values(setsOf(d))) {
    for (const [camId, v] of Object.entries(set.views ?? {})) if (v.ref === refId && set.cameras?.[camId]) return { set, camId }
  }
  return undefined
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`)

/**
 * A Set view's words (relay-api refs[].about): 'Shot "Hall exit", eye level 1.7 m: the booking desk by the door. In frame,
 * nearest first: suite desk, exit door, bar.' Undefined for any other picture. Never what the render looks like: the
 * view is a placeholder blocking render, and only what is where goes to the Director (R55).
 */
export function viewAbout(d: Doc, refId: Id): string | undefined {
  const v = viewOf(d, refId)
  if (!v) return undefined
  const shot = shotsOf(v.set).find((s) => s.id === v.camId)
  if (!shot) return undefined
  const where = shot.kind === 'plan' ? 'top view of the whole site' : shot.kind === 'ride' ? `riding ${shot.cam.attach}` : shot.cam.pos ? heightWords(shot.cam.pos[1]) : ''
  const note = typeof shot.cam.note === 'string' ? shot.cam.note.replace(/\s+/g, ' ').trim() : ''
  const head = `Shot "${shot.name}"${where ? `, ${where}` : ''}${note ? `: ${note.replace(/[.\s]+$/, '')}` : ''}.`
  const items = itemsInFrame(v.set, v.camId)
  const words = items.length ? `${head} In frame, nearest first: ${items.join(', ')}.` : head
  return cut(words, ABOUT_MAX)
}
