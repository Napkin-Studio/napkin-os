// The whole of a Brief Maker brief in words (features/producer-whole-brief.clan, owner 2026-12-30): every part a person
// did not mark Internal only, each labelled, in Brief Maker's order; Budget & scope and the objectives whole, with their
// figures. One function for both ways the Set reads a brief: the Ask (frozen on the Brief node as `whole`, sent on
// set_plan only, common.schema.json briefWhole) and Build from everything linked (set/needs/sources.ts briefWords).
//
// What is not the brief stays out: how it looks, who may see it, its files (read on their own; its pictures go as
// pictures, brief/pictures.ts) and the machinery's own records. A part made from a part a person marked Confidential
// says so: it goes to the model as today, and never into Napkin's own records.

import type { BriefPicture, BriefWhole, BriefWholePart } from '../contracts/types'
import { OP_READS } from '../contracts/load'
import { withoutInternal } from './spine'

/** The characters of the whole brief the Set's Producer reads (common opReads set_plan brief.entire). */
export const WHOLE_CHARS: number = OP_READS.set_plan?.brief.entire ?? 40_000
/** The most parts one whole brief holds (briefWhole parts maxItems). */
export const WHOLE_PARTS = 60
const PATH_MAX = 200
const LABEL_MAX = 120
/** A part that does not fit is cut at a word only when at least this much room is left (relay brief.MIN_CUT). */
const MIN_CUT = 40

/** What of a brief's data is not the brief: how it looks, who may see it, what it was made from (its files are read on
 *  their own), and the machinery's own records. */
export const NOT_WORDS: ReadonlySet<string> = new Set(['brief_style', 'theme', 'field_styles', 'layout', 'logos', 'locked_fields', 'confidential_fields', 'internal_fields', 'locked', 'materials', 'capture', 'review', 'passages', 'projection', 'upstream', 'reference_assets'])

/** Brief Maker's names for its fields where the data's key says less; any other key is its words with spaces. */
const LABELS: Readonly<Record<string, string>> = {
  single_minded_proposition: 'Proposition', budget_and_scope: 'Budget & scope', tone_and_world: 'Tone and world',
  desired_response: 'What they should', media_roles: 'Format', open_questions: 'Open questions',
  reasons_to_believe: 'Reasons to believe', competitor_context: 'Competitor context',
}
const labelOf = (k: string) => LABELS[k] ?? k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

/** A field's words: a string, a number, a filled-in field ({value} or {text}), each line of a list, and a nested
 *  object's fields as "Name: words". */
function say(v: unknown): string[] {
  if (typeof v === 'string') return v.trim() ? [v.trim()] : []
  if (typeof v === 'number') return [String(v)]
  if (Array.isArray(v)) return v.flatMap(say)
  if (!v || typeof v !== 'object') return []
  const o = v as Record<string, unknown>
  if ('value' in o) return say(o.value)
  if ('text' in o) return say(o.text)
  return Object.entries(o).flatMap(([k, x]) => { const w = say(x); return w.length ? [`${labelOf(k)}: ${w.join('; ')}`] : [] })
}

/** A field with parts of its own (objectives: commercial, behavioural, attitudinal): each is a part of the whole. */
const isGroup = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !('value' in v) && !('text' in v)

/** Every part of the brief in its order, uncut: what wholeOf cuts, and what Build from everything linked reads whole. */
export function wholeParts(data: unknown): BriefWholePart[] {
  const clean = withoutInternal(data)
  if (!clean || typeof clean !== 'object' || Array.isArray(clean)) return []
  const marked = data && typeof data === 'object' ? say((data as Record<string, unknown>).confidential_fields) : []
  const secret = (path: string) => marked.some((m) => path === m || path.startsWith(`${m}.`) || path.startsWith(`${m}[`) || m.startsWith(`${path}.`) || m.startsWith(`${path}[`))
  const out: BriefWholePart[] = []
  const put = (path: string, label: string, v: unknown) => {
    const text = say(v).join('\n')
    if (!text) return
    out.push({ path: path.slice(0, PATH_MAX), label: label.slice(0, LABEL_MAX), text, ...(secret(path) ? { confidential: true as const } : {}) })
  }
  for (const [k, v] of Object.entries(clean as Record<string, unknown>)) {
    if (NOT_WORDS.has(k)) continue
    if (isGroup(v)) for (const [sub, x] of Object.entries(v)) put(`${k}.${sub}`, `${labelOf(k)}: ${sub.replace(/_/g, ' ')}`, x)
    else put(k, labelOf(k), v)
  }
  return out
}

/** Cut at a word to `room` characters, with an ellipsis (relay brief._cut). */
function cutAt(text: string, room: number): string {
  if (text.length <= room) return text
  const head = text.slice(0, room - 1)
  const at = head.lastIndexOf(' ')
  return `${(at > room * 0.6 ? head.slice(0, at) : head).replace(/[\s,;:.]+$/, '')}…`
}

/** The whole brief as the Brief node keeps it: its parts in order within WHOLE_CHARS characters and WHOLE_PARTS parts,
 *  cut only at its end (the part that does not fit is cut at a word and marked cut; any after it are left out, and the
 *  whole is marked cut). Undefined: the brief has no words. */
export function wholeOf(data: unknown, max = WHOLE_CHARS): BriefWhole | undefined {
  const all = wholeParts(data)
  const parts: BriefWholePart[] = []
  let room = max
  let cut = false
  for (const p of all) {
    if (parts.length >= WHOLE_PARTS) { cut = true; break }
    if (p.text.length <= room) { parts.push(p); room -= p.text.length; continue }
    if (room >= MIN_CUT) parts.push({ ...p, text: cutAt(p.text, room), cut: true })
    cut = true
    break
  }
  if (!parts.length) return undefined
  return { parts, ...(cut ? { cut: true as const } : {}) }
}

/** The whole brief as words to read: "Label: words", a list's lines under its label. */
export function wholeText(parts: readonly BriefWholePart[]): string {
  return parts.map((p) => (p.text.includes('\n') ? `${p.label}:\n${p.text.split('\n').map((l) => `- ${l}`).join('\n')}` : `${p.label}: ${p.text}`)).join('\n')
}

/** Its size in a few words, for the Booth: "12 parts, 9,400 characters". */
export function wholeSummary(w: BriefWhole | undefined): string {
  if (!w?.parts.length) return ''
  const chars = w.parts.reduce((n, p) => n + p.text.length, 0)
  return `${w.parts.length} ${w.parts.length === 1 ? 'part' : 'parts'}, ${chars.toLocaleString('en')} characters${w.cut ? ' (cut at its end)' : ''}`
}

// ── the brief's own pictures ─────────────────────────────────────────────────────────────────────────
/** The most pictures a Brief node keeps (document.schema.json brief.pictures maxItems). */
export const BRIEF_PICTURES_MAX = 24
const IMAGE_EXT: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

/** The brief's own pictures (Brief Maker reference_assets of type image, not Internal only) as links by hash, in its
 *  order: each with its file label, and the caption and role a person gave it in Your pictures. One with no usable hash
 *  cannot be matched in Napkin, so it is left out (its words still go in the spine's pictures part). */
export function picturesOfBrief(data: unknown): BriefPicture[] {
  const clean = withoutInternal(data)
  const list = clean && typeof clean === 'object' ? (clean as Record<string, unknown>).reference_assets : undefined
  if (!Array.isArray(list)) return []
  const out: BriefPicture[] = []
  const seen = new Set<string>()
  for (const a of list) {
    if (!a || typeof a !== 'object') continue
    const r = a as Record<string, unknown>
    const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string).trim() : '')
    const hex = str('sha256').replace(/^sha256:/, '')
    const name = str('label') || str('name')
    const ext = /\.([a-z0-9]+)$/i.exec(str('name') || str('path'))?.[1]?.toLowerCase()
    const media = /^image\/[a-z0-9.+-]+$/.test(str('media_type')) ? str('media_type') : ext ? IMAGE_EXT[ext] : undefined
    if ((r.type !== undefined && r.type !== 'image') || !/^[0-9a-f]{64}$/.test(hex) || !media || !name) continue
    const sha256 = `sha256:${hex}`
    if (seen.has(sha256)) continue
    seen.add(sha256)
    const caption = str('caption').slice(0, 160), role = str('role').slice(0, 40)
    out.push({ sha256, label: name.slice(0, 200), ...(caption ? { caption } : {}), ...(role ? { role } : {}), media_type: media })
    if (out.length >= BRIEF_PICTURES_MAX) break
  }
  return out
}
