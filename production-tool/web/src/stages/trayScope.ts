// What a sketch area's links add to "What Dex will send" (ui-behaviour 3.16, item 1): the send tray
// lists the selection, and, from scopeOf, everything linked into the sketch area. A linked reference
// whose picture is on the canvas is sent with the sketch (its element joins the Generate); a linked text
// goes as a note to follow (jobs/context.ts, a Linked note) and a document with an excerpt as background (jobs/context.ts), and
// they say so (UAT round 1 IMG-5: the tray said a note was "not sent" while it was); the rest says why not.
// Names typed in the words that match no reference are a row too ("1 name isn't a reference").
// A linked key is one row naming the views that go ("@samurai · 3 views · character (linked) · sends
// front, side, back").

import type { DirectorAddition, LinkEndpoint, ProductionDocument } from '../contracts/types'
import { withBrief } from '../brief/model'
import { offeredFrames } from '../jobs/select'
import { jobCandidates, type Candidate } from '../jobs/candidates'
import { byOwnId, cd } from '../canvas/sceneRead'
import type { ElementLike } from '../canvas/core/canvasAdapter'
import { refName } from '../model/selectors'
import { scopeOf, type ScopeItem } from '../model/scope'

export interface LinkedRow {
  /** The row's key for its tick. */
  key: string
  item: ScopeItem
  /** "@ref_golden-hour · lighting (linked)". */
  label: string
  /** The canvas elements a tick adds to the Generate; none when it cannot be sent from here. */
  elIds: string[]
  /** Why it is not sent, when it is not. */
  off?: string
  /** How it goes when it goes without a canvas element: "goes as a note to follow", "goes as background". */
  goes?: string
}

/** The sketch area a selection generates from, if one. */
export function sketchOf(els: readonly ElementLike[], ids: readonly string[]): string | undefined {
  for (const id of ids) {
    const c = cd(els.find((e) => e.id === id))
    if (c?.kind === 'sketch') return c.id
  }
  return undefined
}

/** The rows a sketch area's links add, leaving out what the selection already sends. `offer`: the sketch area's Claude
 *  decides (features/pt-step-controls.clan; a linked Film's frames go only while it is on). */
export function linkedRows(doc: ProductionDocument, sketchId: string | undefined, els: readonly ElementLike[], selected: readonly string[], offer = true): LinkedRow[] {
  if (!sketchId) return []
  const chosen = new Set(selected.flatMap((id) => {
    const c = cd(els.find((e) => e.id === id))
    return c && 'id' in c ? [c.id] : []
  }))
  const rows: LinkedRow[] = []
  for (const it of scopeOf(doc, sketchId)) {
    if (it.via === 'mention' || it.kind === 'unknown' || it.kind === 'board' || it.kind === 'group') continue
    const key = `${it.kind}:${it.id}`
    // A linked key (owner 2026-10-15) is one row that says which of its views go: at most 4, the front first.
    if (it.kind === 'key' && it.sends) {
      const sends = it.sends.map((id) => doc.refs[id]).filter((r) => !!r)
      const on = sends.flatMap((r) => (r.node && !chosen.has(r.node) ? [byOwnId(els, r.node)?.id] : [])).filter((x): x is string => !!x)
      const held = (it.count ?? 0) - sends.length
      const which = `sends ${sends.map((r) => r.variant).join(', ') || 'no picture'}${held > 0 ? ` (${held} more ${held === 1 ? 'stays' : 'stay'} out: 4 views at most)` : ''}`
      rows.push({ key, item: it, label: `${it.label} · ${it.role} (linked) · ${which}`, elIds: on, ...(on.length ? {} : { off: 'its pictures are not on the canvas' }) })
      continue
    }
    if (it.kind === 'ref' && it.through && doc.keys?.[it.through]) continue // in its key's row
    if (it.kind === 'ref') {
      const r = doc.refs[it.id]
      const el = r?.node ? byOwnId(els, r.node) : undefined
      if (r?.node && chosen.has(r.node)) continue // selected: it is a row already
      const how = it.via === 'board' ? `on ${doc.boards[it.through ?? '']?.title ?? 'a linked board'}` : 'linked'
      rows.push({ key, item: it, label: `@${r ? refName(r) : it.name} · ${it.role} (${how})`, elIds: el ? [el.id] : [], ...(el ? {} : { off: 'its picture is not on the canvas' }) })
      continue
    }
    if (it.kind === 'text' && it.words?.trim()) {
      rows.push({ key, item: it, label: `${it.label} · ${it.role} (linked)`, elIds: [], goes: 'goes as a note to follow' })
      continue
    }
    // A linked Film (or ad render) offers its chosen frames to Claude, which adds those it has a reason for
    // (features/pt-link-anything.clan); never the video itself.
    if (it.kind === 'video' || it.kind === 'render') {
      const n = offeredFrames(doc, [it]).length
      const label = `${it.label} · ${it.role} (linked)`
      if (!n) rows.push({ key, item: it, label, elIds: [], off: 'no chosen frames yet' })
      else if (!offer) rows.push({ key, item: it, label, elIds: [], off: 'Producer decides is off' })
      else rows.push({ key, item: it, label, elIds: [], goes: `offers ${n} ${n === 1 ? 'frame' : 'frames'}: The Producer adds the ones it needs` })
      continue
    }
    if (it.kind === 'document') {
      const read = !!doc.documents?.[it.id]?.excerpt?.trim()
      rows.push({ key, item: it, label: `${it.label} · ${it.role} (linked)`, elIds: [], ...(read ? { goes: 'goes as background' } : { off: 'nothing in it to read yet' }) })
      continue
    }
    rows.push({ key, item: it, label: `${it.label} · ${it.role} (linked)`, elIds: [], off: 'not sent with a sketch yet' })
  }
  return rows
}

/** The brief row of a canvas Generate's "What Dex will send" (features/claude-layer.clan item 1), from the same rule the job
 *  runs by (brief/model.ts withBrief, with the selection's scope): "Brief · First Light v2 · linked to the selection", or
 *  "No brief · the selection links 2 briefs" (not sent). Undefined: no brief goes and none was passed over. */
export function briefTrayRow(doc: ProductionDocument, node: LinkEndpoint | undefined, from: readonly LinkEndpoint[]): { key: string; label: string; detail: string; on: boolean } | undefined {
  const row = withBrief(doc, 'generate', node ?? { kind: 'group', id: 'canvas' }, {}, from).rows[0]
  if (!row) return undefined
  if (!row.included) return { key: 'brief:none', label: 'No brief', detail: row.used_as.replace(/^no brief:\s*/, ''), on: false }
  const from_ = row.used_as === 'brief (linked to the selection)' ? 'linked to the selection' : row.used_as === "brief (the project's)" ? "the project's only brief" : 'linked'
  return { key: `brief:${row.ref ?? ''}`, label: 'Brief', detail: `${row.text ?? ''} · ${from_}`, on: true }
}

const TYPED = /(?<![\w@])@([a-z][a-z0-9]{1,23}(?:_[a-z0-9][a-z0-9-]{0,31})?)/g

/** The @names typed in the words that name no reference or key ("1 name isn't a reference: @jogger"). */
export function unknownTyped(doc: ProductionDocument, text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(TYPED)) {
    const n = m[1]
    const known = Object.values(doc.refs ?? {}).some((r) => refName(r) === n) || (!n.includes('_') && Object.values(doc.keys ?? {}).some((k) => k.key === n))
    if (!known && !out.includes(n)) out.push(n)
  }
  return out
}

// ── a shot's references (owner 2026-10-15, features/canvas-nodes.clan; features/pt-claude-picks.clan) ─────────────────

/** One picture row of a shot's send: what the shot asks for (its words, its links, what Claude added to the take being
 *  made again), or a candidate Claude may add, with where it came from and, when Claude added it last time, why. */
export interface ShotRefRow {
  key: string
  kind: 'asked' | 'kept' | 'offered'
  /** "@maeve" (a key asked for by its front), "@maeve_back", or a Film frame's "Film · Kilbeg · shot 2". */
  label: string
  /** "from its words", "linked to the shot", "kept from last time", "view of @maeve", "on the linked Cast board". */
  detail: string
  /** Claude's why, when it added this picture to the shot's newest frame or clip. */
  added?: string
  /** The candidate ids the row stands for (a ref id, or a frame id). */
  refIds: string[]
  /** It goes (asked), or is on offer (offered, kept); false when the person unticked it. */
  on: boolean
  /** A named reference that "Always send" can link into the shot (a Film frame cannot). */
  canAlways?: true
}

/** What Claude added to this shot's newest frame or clip, by picture: sha256 → why. */
function lastAdditions(doc: ProductionDocument, shotId: string): Map<string, string> {
  const jobs = Object.values(doc.jobs ?? {})
    .filter((j) => (j.op === 'frame' || j.op === 'clip') && j.node?.id === shotId)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  for (const j of jobs) {
    const out = (j.director?.output ?? {}) as { added?: DirectorAddition[]; providerJob?: { refs?: { name: string; sha256: string }[] } }
    if (!out.added?.length) continue
    return new Map(out.added.flatMap((a) => {
      const sha = out.providerJob?.refs?.find((r) => r.name === a.name)?.sha256
      return sha ? [[sha, a.why] as const] : []
    }))
  }
  return new Map()
}

/**
 * A shot's picture rows, from jobs/candidates.ts jobCandidates (the rule its frames and clips are sent by): first what it
 * asks for (a bare @maeve is her front, "from its words"; linked to the shot; kept from last time), then every candidate
 * Claude may add, with where it came from and, when Claude added it last time, why. Unticking a candidate keeps it out
 * (ui declinedAdds); "Always send" links a named one into the shot, so it is asked for from then on (candidates.alwaysSend).
 * `on`: the step's Claude decides (absent: the storyboard's own); off, only a named key's own views are offered.
 */
export function shotRefRows(doc: ProductionDocument, shotId: string, declined: readonly string[] = [], on?: boolean): ShotRefRow[] {
  const shot = doc.shots[shotId]
  if (!shot) return []
  let c: ReturnType<typeof jobCandidates>
  // Declined candidates are listed too, unticked: the person can tick one back.
  try { c = jobCandidates(doc, { kind: 'shot', shot }, 'frame', '', { ...(on === undefined ? {} : { offer: on }) }) } catch { return [] }
  const added = lastAdditions(doc, shotId)
  const label = (x: Candidate) => (x.name ? `@${x.from === 'from its words' && x.name.endsWith('_front') ? x.name.slice(0, -6) : x.name}` : x.label ?? 'A picture')
  const rows: ShotRefRow[] = c.required.map((x) => ({
    key: `${x.kept ? 'kept' : 'asked'}:${x.id}`, kind: x.kept ? 'kept' as const : 'asked' as const, label: label(x), detail: x.from,
    refIds: [x.id], on: !x.kept || !declined.includes(x.id), ...(added.has(x.asset) ? { added: added.get(x.asset) } : {}),
  }))
  for (const x of c.offered) {
    rows.push({
      key: `offered:${x.id}`, kind: 'offered', label: label(x), detail: x.from, refIds: [x.id], on: !declined.includes(x.id),
      ...(added.has(x.asset) ? { added: added.get(x.asset) } : {}), ...(doc.refs[x.id] ? { canAlways: true as const } : {}),
    })
  }
  return rows
}
