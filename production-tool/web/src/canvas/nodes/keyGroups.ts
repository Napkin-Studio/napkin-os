// Key groups on the canvas (owner, Shrey 2026-10-15; features/canvas-nodes.clan): pictures that
// share a key (samurai_front, samurai_side, samurai_back…) are one character or thing, so their
// elements sit together as one canvas group, moved and selected as one, labelled "Samurai · 3 views".
// The group is derived from the document, never kept by hand: every picture named with the key is
// in it, and naming or renaming one joins or leaves it at once. It uses the canvas's own grouping
// (groupIds, as canvas-edit-tools' Group and the ink groups do), with the group id `key:<key>`, the
// same on every screen. Engine-neutral: plain CanvasElements and the document in, fields out.

import type { NamedRef, ProductionDocument } from '../../contracts/types'
import { keyViews } from '../../lib/names'
import type { CanvasElement } from '../core/canvasAdapter'
import { isStacked, spreadPlace, stackFields } from './stack'
import { boardFrame, fitInto, tellFull } from '../boards/fitting'

const KEY_GROUP = 'key:'
export const keyGroupId = (key: string) => `${KEY_GROUP}${key}`
const isKeyGroupId = (g: string | undefined | null): g is string => !!g && g.startsWith(KEY_GROUP)
export const keyOfGroupId = (g: string | undefined | null): string | null => (isKeyGroupId(g) ? g.slice(KEY_GROUP.length) : null)

/** How close (scene px) a newly named view must already be to its key's views to stay where it is. */
const NEAR = 120
/** The gap a placed view keeps from the one before it. */
export const GAP = 40

export interface KeyGroup {
  key: string
  /** The document's key entry. */
  keyId?: string
  groupId: string
  /** "Samurai". */
  title: string
  /** How many views the key has (named refs). */
  count: number
  /** Its views' elements on the canvas, in the key's order: the front first (it tops a stack). */
  members: CanvasElement[]
  stacked: boolean
}

const tagId = (e: CanvasElement) => (e.customData as { id?: unknown } | undefined)?.id

/** The element a named ref sits on, if it is on the canvas. */
export function elementOfRef(els: readonly CanvasElement[], r: Pick<NamedRef, 'node'>): CanvasElement | undefined {
  if (!r.node) return undefined
  return els.find((e) => !e.isDeleted && e.type === 'image' && (e.id === r.node || tagId(e) === r.node))
}

/** "Samurai · 3 views". */
export const groupLabel = (g: Pick<KeyGroup, 'title' | 'count'>) => `${g.title} · ${g.count} ${g.count === 1 ? 'view' : 'views'}`

/** Where a group's label sits: on its topmost view's top-left corner (the leftmost of those level with it), never the
 *  corner of the box around all its views, which may be empty canvas or another picture (UAT round 5: "Ruby · 2 views"
 *  sat on an unrelated sunset because the side view was up and to the right of the front). */
export function labelAnchor(members: readonly Pick<CanvasElement, 'x' | 'y'>[]): { x: number; y: number } {
  const top = [...members].sort((a, b) => (Math.abs(a.y - b.y) < 8 ? a.x - b.x : a.y - b.y))[0]
  return { x: top.x, y: top.y }
}

/** The key groups on the canvas: each key with two or more of its views here. */
export function keyGroupsOn(els: readonly CanvasElement[], doc: ProductionDocument): KeyGroup[] {
  const live = els.filter((e) => !e.isDeleted)
  const keys = [...new Set(Object.values(doc.refs ?? {}).map((r) => r.key))].sort()
  const out: KeyGroup[] = []
  for (const key of keys) {
    const { views } = keyViews(doc, key)
    const members = views.map((r) => elementOfRef(live, r)).filter((e): e is CanvasElement => !!e)
    if (members.length < 2) continue
    const entry = Object.values(doc.keys ?? {}).find((k) => k.key === key)
    out.push({
      key, ...(entry ? { keyId: entry.id } : {}), groupId: keyGroupId(key), title: key.charAt(0).toUpperCase() + key.slice(1),
      count: views.length, members, stacked: isStacked(members),
    })
  }
  return out
}

type Box = { x: number; y: number; w: number; h: number }
const boxOf = (e: CanvasElement, at = spreadPlace(e)): Box => ({ x: at.x, y: at.y, w: e.width, h: e.height })
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const near = (a: Box, b: Box, d: number) => a.x < b.x + b.w + d && b.x < a.x + a.w + d && a.y < b.y + b.h + d && b.y < a.y + a.h + d

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * What the canvas must change so its groups follow the keys (a system write, nobody's undo step):
 * - each picture of a key with two or more views here carries `key:<key>` as a group id, and no other
 *   key group; one that left its key (renamed, unnamed) loses it, and leaves a stack laid back out;
 * - a view newly in its group that is not already beside the others is placed next to them, to the
 *   right, top-aligned, on their board (on the pile, when the group is stacked).
 * Pure: element id → the fields to change.
 */
export function keyGroupFields(els: readonly CanvasElement[], doc: ProductionDocument): Map<string, Partial<CanvasElement>> {
  const groups = keyGroupsOn(els, doc)
  const want = new Map<string, string>()
  for (const g of groups) for (const m of g.members) want.set(m.id, g.groupId)
  const out = new Map<string, Partial<CanvasElement>>()
  const put = (id: string, f: Partial<CanvasElement>) => out.set(id, { ...out.get(id), ...f })
  for (const e of els) {
    if (e.isDeleted) continue
    const ids = e.groupIds ?? []
    const w = want.get(e.id)
    let next = ids.filter((g) => !isKeyGroupId(g) || g === w)
    if (w && !next.includes(w)) next = [...next, w]
    if (!same(next, ids)) put(e.id, { groupIds: next })
    // Out of its group while stacked: laid back where it came from.
    if (!w && (e as CanvasElement & { stack?: unknown }).stack) {
      const p = spreadPlace(e)
      put(e.id, { x: p.x, y: p.y, angle: p.angle, stack: undefined } as Partial<CanvasElement>)
    }
  }
  for (const g of groups) {
    const settled = g.members.filter((m) => (m.groupIds ?? []).includes(g.groupId))
    const fresh = g.members.filter((m) => !settled.includes(m))
    if (!fresh.length) continue
    // A new group starts from the view named first; the others come to it.
    const namedAt = (m: CanvasElement) => Object.values(doc.refs).find((r) => elementOfRef([m], r))?.named_at ?? ''
    const base = settled.length ? settled : [[...fresh].sort((a, b) => (namedAt(a) < namedAt(b) ? -1 : namedAt(a) > namedAt(b) ? 1 : 0))[0]]
    let box = base.map((m) => boxOf(m)).reduce(union)
    const placed = new Map<string, { x: number; y: number }>()
    for (const f of fresh) {
      if (base.includes(f)) continue
      const own = boxOf(f)
      if (!g.stacked && near(own, box, NEAR)) {
        box = union(box, own)
        continue
      }
      // Right of the group, past anything already there: a sibling view still being drawn (views land
      // out of order, so the side view landed on the 3/4's place, owner 2026-10-15) or anything else.
      const at = { x: box.x + box.w + GAP, y: box.y }
      const taken = els.filter((e) => !e.isDeleted && e.id !== f.id && e.type !== 'arrow' && e.type !== 'frame' && !placed.has(e.id))
      for (let hit = taken.find((e) => overlaps({ ...own, ...at }, boxOf(e))); hit; hit = taken.find((e) => overlaps({ ...own, ...at }, boxOf(e)))) {
        at.x = Math.max(at.x, boxOf(hit).x + hit.width + GAP)
      }
      for (const [id, q] of placed) if (overlaps({ ...own, ...at }, { ...boxOf(els.find((e) => e.id === id)!), ...q })) at.x = q.x + els.find((e) => e.id === id)!.width + GAP
      placed.set(f.id, at)
      box = union(box, { ...own, ...at })
    }
    // A placed view joins the board its group sits on (membership is the container: art-boards).
    const frameId = base[0].frameId ?? null
    if (g.stacked) {
      // On the pile: the whole stack laid again, the newcomer's spread place beside the others.
      const members = g.members.map((m) => {
        const at = placed.get(m.id)
        return at ? { ...m, x: at.x, y: at.y, angle: 0, stack: undefined } as CanvasElement : m
      })
      for (const [id, f] of stackFields(members)) put(id, f as Partial<CanvasElement>)
      for (const id of placed.keys()) put(id, { frameId })
    } else if (frameId && boardFrame(els, frameId) && placed.size) {
      // On a board: next to the group when that is clear, the board growing toward it, else the board's
      // next free slot (owner decision 2026-10-15; boards/fitting).
      const view = els.map((e) => (out.has(e.id) ? { ...e, ...out.get(e.id) } as CanvasElement : e))
      const ids = [...placed.keys()]
      // Each new view right after the last of its key's row, wrapping below the row from its start (BA4).
      const boxes = base.map((m) => boxOf(m))
      const last = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x).at(-1)!
      const rowStart = Math.min(...boxes.map((b) => b.x))
      const fit = fitInto(view, frameId, ids.map((id) => [id]), undefined, (i, done) => ({ after: i ? done[i - 1] : last, rowStart }))
      for (const [id, f] of fit.fields) put(id, f)
      tellFull(frameId, fit)
    } else for (const [id, at] of placed) put(id, { ...at, frameId })
  }
  return out
}

/** A row label on a Characters or Locations board (mock producer-v1, features/pt-producer.clan): "Tom · in 1 shot" over
 *  a key that has one picture there. A key with two or more has its group's chip ("Maeve · 4 views") instead. */
export interface RowLabel {
  key: string
  /** "@tom · in 1 shot", "@harbour_wide · in 2 shots". */
  label: string
  /** The picture it sits over. */
  el: CanvasElement
  /** The picture is on its board's top row: the label sits at its right end, clear of the board's title chip. */
  end: boolean
}

const CAST_PURPOSES = new Set(['character', 'location'])

/** How many shots name a key: by its pictures (a shot's refs), its @name, or its label ("Old Tom") in the shot's words. */
export function shotsNaming(doc: ProductionDocument, key: string, label?: string): number {
  const refIds = new Set(Object.values(doc.refs ?? {}).filter((r) => r.key === key).map((r) => r.id))
  const keyId = Object.values(doc.keys ?? {}).find((k) => k.key === key)?.id
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const said = new RegExp(`(^|[^a-z0-9_])@?(${[key, ...(label?.trim() ? [label.trim()] : [])].filter((x) => x.length > 1).map(esc).join('|')})(?![a-z0-9])`, 'i')
  return Object.values(doc.shots ?? {}).filter((s) => (s.refs ?? []).some((id) => refIds.has(id) || id === keyId) || said.test(`${s.action ?? ''} ${s.direction ?? ''}`)).length
}

/** The row labels on the canvas's Characters and Locations boards: one per key with a single picture there. */
export function castRowLabels(els: readonly CanvasElement[], doc: ProductionDocument): RowLabel[] {
  const live = els.filter((e) => !e.isDeleted)
  const grouped = new Set(keyGroupsOn(live, doc).map((g) => g.key))
  const out: RowLabel[] = []
  for (const r of Object.values(doc.refs ?? {})) {
    if (grouped.has(r.key) || out.some((x) => x.key === r.key)) continue
    const el = elementOfRef(live, r)
    const frame = el?.frameId ? boardFrame(live, el.frameId) : undefined
    const boardId = (frame?.customData as { id?: string } | undefined)?.id
    if (!el || !frame || !boardId || !CAST_PURPOSES.has(doc.boards?.[boardId]?.purpose ?? '')) continue
    const n = shotsNaming(doc, r.key, r.label)
    // A person by their name, as their group's chip says it ("Tom · in 1 shot"; canvas v2); a place by its picture's name.
    const name = r.role === 'character' || r.variant === 'front' ? `${r.key.charAt(0).toUpperCase()}${r.key.slice(1)}` : `@${r.key}_${r.variant}`
    // A place's label is no wider than its wide (mock producer-canvas-v2: "@exterior_wide · 1 shot").
    const shots = `${n} ${n === 1 ? 'shot' : 'shots'}`
    out.push({ key: r.key, label: n ? `${name} · ${r.role === 'character' || r.variant === 'front' ? `in ${shots}` : shots}` : name, el, end: el.y - frame.y < 60 })
  }
  return out
}
