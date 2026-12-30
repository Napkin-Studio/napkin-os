// Resolving the art requests compile made (art/requests.ts) against an Atlas, on the main thread: each request is
// drawn in the order compile made it (so every cell, page and frame is what the prototype drew while compiling),
// and its ArtRef is filled with the cell. Run again with a new Atlas (a smaller scale for the texture budget, a
// close-up boost), it re-draws the art without compiling the plan again.
//
// The art's issues are said as the prototype said them (plan.js, end of compile): once per (check, surface), never
// one a check already said; the same finding on more than 50 surfaces (one missing font across a pole row) is said
// once, naming how many and which.
import type { Issue, Json } from '../types'
import type { ArtRequest } from './requests'
import type { Atlas } from './atlas'
import type { Src } from './images'
import { ISSUE_LEVEL as LEVEL } from '../plan/schema'
import { QL } from '../plan/words'
import { cleanText } from '../text/clean'

const REF_FIELDS = ['id', 'page', 'rect', 'px', 'srcPx', 'want', 'ppm', 'text', 'fit', 'image'] as const

/** Draw every request into the atlas and fill the handles; returns the art's issues (not yet in `issues`). */
export function resolveArt(list: readonly ArtRequest[], atlas: Atlas, images: Record<string, Src>, issues: readonly Issue[]): Issue[] {
  const g = resolveArtSteps(list, atlas, images, issues)
  for (;;) { const r = g.next(); if (r.done) return r.value }
}

export function* resolveArtSteps(list: readonly ArtRequest[], atlas: Atlas, images: Record<string, Src>, issues: readonly Issue[]): Generator<void, Issue[], void> {
  // the glyph check for every sign's characters, in short steps before anything is drawn
  const texts: string[] = []
  for (const r of list) if (r.kind === 'text') { if (typeof r.spec.text === 'string') texts.push(r.spec.text); if (typeof r.spec.sub === 'string') texts.push(r.spec.sub) }
  yield* atlas.warmGlyphs(texts)
  // a task per picture (the first draw of a big picture is milliseconds on its own) and per 8 signs, as the
  // prototype yielded (plan.js: after every panel that draws a picture)
  let k = 0
  for (const r of list) {
    if (r.kind !== 'text' || (++k & 7) === 0) yield
    const cell: Json = r.kind === 'text' ? atlas.text(r.id, r.w, r.h, r.spec) : atlas.image(r.id, images[r.key], r.w, r.h, r.opts)
    if (!r.ref) continue
    // a handle filled by an earlier pass is emptied first: this atlas's cell is the whole truth
    const ref = r.ref as Json
    for (const f of REF_FIELDS) delete ref[f]
    if (cell) for (const f of REF_FIELDS) if (cell[f] !== undefined) ref[f] = cell[f]
  }
  yield
  const out: Issue[] = []
  const issue = (check: string, id: Json, msg: string, extra: Json = {}): void => { out.push({ check, id, msg, level: LEVEL[check] || 'warn', ...extra }) }
  const have = new Set(issues.map((i) => i.check + '|' + i.id)), groups = new Map<string, Json[]>(); k = 0
  for (const a of atlas.issues) {
    if ((++k & 1023) === 0) yield
    const key = a.check + '|' + a.id; if (have.has(key)) continue; have.add(key)
    const gk = a.check + '|' + a.msg; if (!groups.has(gk)) groups.set(gk, []); groups.get(gk)!.push(a)
  }
  for (const list2 of groups.values()) {
    const a = list2[0], lvl = a.level || a.extra?.level
    if (list2.length <= 50) { for (const b2 of list2) issue(b2.check, b2.id, b2.msg, { fix: b2.fix, ...(b2.extra || {}), ...(lvl ? { level: lvl } : {}) }); continue }
    const ids = list2.map((b2) => b2.id)
    issue(a.check, a.id, `${a.msg} (on ${ids.length.toLocaleString('en')} surfaces: ${QL(ids, 3)})`, { fix: a.fix, ...(a.extra || {}), ids: ids.slice(0, 200), count: ids.length, ...(lvl ? { level: lvl } : {}) })
  }
  for (const i of out) { i.msg = cleanText(i.msg); if (i.fix) i.fix = cleanText(i.fix); i.id = String(i.id); if (i.ids) i.ids = i.ids.map((x: Json) => String(x)) }
  return out
}
