// A brief's spine (features/brief-node.clan, owner 2026-11-17): the few parts of a Brief Maker brief
// the agents read — insight, proposition, audience, tone, what they should feel, mandatories,
// don'ts, format; and for the set planner its budget and scope, open questions and named pictures. BRIEF_SPINE is the one declaration of where each part comes from in the brief's
// data and how long it may be (common.schema.json#/$defs/briefSpine says the same lengths). A part
// the brief does not have is left out, never guessed; an unknown field is skipped.
//
// Brief Maker has no don'ts field: the don'ts are the brief's mandatories worded as a prohibition
// ("Don't…", "Do not…", "Never…", "Avoid…", "No …"), and they are not repeated as mandatories.

import type { BriefSpine, BriefSpinePart } from '../contracts/types'
import { BRIEF_SPINE_PARTS } from '../contracts/types'

export const BRIEF_APP_ID = 'ie.napkin.brief-maker' as const

interface PartRule {
  /** The brief's data paths it is made from, in order (dotted). */
  from: readonly string[]
  /** Characters per text, cut at a word. */
  max: number
  /** For a list: how many lines at most. */
  items?: number
  label: string
}

/** The declaration: spine part ← Brief Maker data path(s), with its length. */
export const BRIEF_SPINE: Readonly<Record<BriefSpinePart, PartRule>> = {
  insight: { from: ['insight'], max: 400, label: 'Insight' },
  proposition: { from: ['single_minded_proposition'], max: 200, label: 'Proposition' },
  audience: { from: ['audience'], max: 400, label: 'Audience' },
  tone: { from: ['tone_and_world'], max: 300, label: 'Tone' },
  feel: { from: ['desired_response.feel'], max: 200, label: 'What they should feel' },
  // Hard constraints: every line whole (UAT 2026-12-21 R25: 6 lines of 120 characters dropped 10 of 16 mandatories and cut
  // the rest mid-sentence, so the build constraints never reached the Director or the Set's Producer).
  mandatories: { from: ['mandatories'], max: 400, items: 20, label: 'Mandatories' },
  donts: { from: ['mandatories'], max: 400, items: 20, label: 'Don’ts' },
  format: { from: ['media_roles'], max: 160, label: 'Format' },
  // What the set planner reads besides (UAT 2026-12-21 R13, R15): the brief's budget and scope, its open questions (unknowns
  // it must flag, never facts), and its reference pictures as words (a person's caption and role for each).
  scope: { from: ['budget_and_scope'], max: 600, label: 'Budget & scope' },
  open_questions: { from: ['open_questions'], max: 300, items: 12, label: 'Open questions' },
  pictures: { from: ['reference_assets'], max: 200, items: 8, label: 'Pictures' },
}

const PROHIBITION = /^(?:don['’]?t|do not|never|avoid|no)\b/i

/** Is this line a prohibition (a don't)? */
export const isDont = (line: string): boolean => PROHIBITION.test(line.trim())

/** Cut at a word to `max` characters, with an ellipsis when cut. */
export function cutAtWord(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const room = t.slice(0, max)
  const at = room.lastIndexOf(' ')
  return `${(at > max * 0.6 ? room.slice(0, at) : room.slice(0, max - 1)).replace(/[\s,;:.]+$/, '')}…`
}

/** A value at a dotted path, or undefined. */
function at(data: unknown, path: string): unknown {
  let v: unknown = data
  for (const k of path.split('.')) {
    if (!v || typeof v !== 'object') return undefined
    v = (v as Record<string, unknown>)[k]
  }
  return v
}

/** A field's words: a string, or a filled-in field ({value}), each line of a list. */
function lines(v: unknown): string[] {
  if (typeof v === 'string') return v.trim() ? [v.trim()] : []
  if (Array.isArray(v)) return v.flatMap(lines)
  if (v && typeof v === 'object' && 'value' in v) return lines((v as { value: unknown }).value)
  if (v && typeof v === 'object' && 'text' in v) return lines((v as { text: unknown }).text)
  return []
}

const textOf = (data: unknown, rule: PartRule): string | undefined => {
  const all = rule.from.flatMap((p) => lines(at(data, p)))
  if (!all.length) return undefined
  return cutAtWord(all.join('; '), rule.max)
}

const listOf = (data: unknown, rule: PartRule, keep: (line: string) => boolean): string[] | undefined => {
  const all = rule.from.flatMap((p) => lines(at(data, p))).filter(keep)
  if (!all.length) return undefined
  return all.slice(0, rule.items ?? 6).map((l) => cutAtWord(l, rule.max))
}

/** The brief's reference pictures as words (UAT 2026-12-21 R15): each one a person named or gave a role in Brief Maker
 *  ("Your pictures": its `caption` and `role`), as "<role>: <caption>". A picture with neither says nothing but its file
 *  name, so it is left out. The pictures themselves stay in Brief Maker. */
function picturesOf(data: unknown, rule: PartRule): string[] | undefined {
  const list = at(data, rule.from[0])
  if (!Array.isArray(list)) return undefined
  const out: string[] = []
  for (const a of list) {
    if (!a || typeof a !== 'object') continue
    const r = a as Record<string, unknown>
    if (r.type !== undefined && r.type !== 'image') continue
    const caption = typeof r.caption === 'string' ? r.caption.trim() : ''
    const role = typeof r.role === 'string' ? r.role.trim() : ''
    if (!caption && !role) continue
    const name = caption || (typeof r.label === 'string' && r.label.trim()) || (typeof r.name === 'string' && r.name.trim()) || 'picture'
    out.push(cutAtWord(role ? `${role}: ${name}` : name, rule.max))
  }
  return out.length ? out.slice(0, rule.items ?? 8) : undefined
}

/** Is a spine part made from a brief part a person marked Confidential? A marked parent covers its children. */
function confidentialPart(rule: PartRule, marked: readonly string[]): boolean {
  return rule.from.some((p) => marked.some((m) => p === m || p.startsWith(`${m}.`) || m.startsWith(`${p}.`)))
}

/** A brief's data without the parts marked Internal only (`internal_fields`, data paths like `insight`, `objectives.commercial`, `mandatories[0]`):
 *  they never reach the Production tool. A copy; data without `internal_fields` is returned as it is. Confidential is a different mark. */
export function withoutInternal(data: unknown): unknown {
  const marked = data && typeof data === 'object' ? (data as Record<string, unknown>).internal_fields : undefined
  if (!Array.isArray(marked) || !marked.length) return data
  const out = structuredClone(data) as Record<string, unknown>
  for (const path of marked) {
    if (typeof path !== 'string') continue
    const steps = path.split('.').map((seg) => /^([^[\]]+)(?:\[(\d+)\])?$/.exec(seg))
    if (steps.some((m) => !m)) continue
    let node: unknown = out
    steps.forEach((m, i) => {
      if (!node || typeof node !== 'object') return
      const key = m![1]
      const idx = m![2] === undefined ? undefined : Number(m![2])
      const rec = node as Record<string, unknown>
      if (i === steps.length - 1) {
        if (idx === undefined) delete rec[key]
        else if (Array.isArray(rec[key])) (rec[key] as unknown[]).splice(idx, 1)
        node = undefined
      } else node = idx === undefined ? rec[key] : Array.isArray(rec[key]) ? (rec[key] as unknown[])[idx] : undefined
    })
  }
  return out
}

/** The spine of a Brief Maker brief's data, and which spine parts carry Confidential brief parts. */
export function projectSpine(brief: unknown): { spine: BriefSpine; confidential: BriefSpinePart[] } {
  const data = withoutInternal(brief)
  const spine: BriefSpine = {}
  for (const part of BRIEF_SPINE_PARTS) {
    const rule = BRIEF_SPINE[part]
    if (part === 'mandatories') {
      const v = listOf(data, rule, (l) => !isDont(l))
      if (v) spine.mandatories = v
    } else if (part === 'donts') {
      const v = listOf(data, rule, isDont)
      if (v) spine.donts = v
    } else if (part === 'open_questions') {
      const v = listOf(data, rule, () => true)
      if (v) spine.open_questions = v
    } else if (part === 'pictures') {
      const v = picturesOf(data, rule)
      if (v) spine.pictures = v
    } else {
      const v = textOf(data, rule)
      if (v) spine[part] = v
    }
  }
  const marked = lines(at(data, 'confidential_fields'))
  const confidential = BRIEF_SPINE_PARTS.filter((p) => spine[p] !== undefined && confidentialPart(BRIEF_SPINE[p], marked))
  return { spine, confidential }
}

/** One line of the spine as the Booth lists it: its label and its words (a list's lines for mandatories and don'ts). */
export interface SpineLine {
  part: BriefSpinePart
  label: string
  text?: string
  items?: string[]
  confidential: boolean
}

/** The spine's parts in order, for the Booth's full view; parts the brief does not have are left out. */
export function spineLines(spine: BriefSpine, confidential: readonly BriefSpinePart[] = []): SpineLine[] {
  return BRIEF_SPINE_PARTS.flatMap((part) => {
    const v = spine[part]
    if (v === undefined || (Array.isArray(v) && !v.length)) return []
    const base = { part, label: BRIEF_SPINE[part].label, confidential: confidential.includes(part) }
    return [Array.isArray(v) ? { ...base, items: v } : { ...base, text: v }]
  })
}

/** What a spine holds, in a few words: "proposition, audience, tone, feel, 2 mandatories, 1 don't". */
export function spineSummary(spine: BriefSpine): string {
  const out: string[] = []
  for (const part of BRIEF_SPINE_PARTS) {
    const v = spine[part]
    if (v === undefined) continue
    if (part === 'mandatories' && Array.isArray(v)) out.push(`${v.length} ${v.length === 1 ? 'mandatory' : 'mandatories'}`)
    else if (part === 'donts' && Array.isArray(v)) out.push(`${v.length} don’t${v.length === 1 ? '' : 's'}`)
    else if (part === 'open_questions' && Array.isArray(v)) out.push(`${v.length} open question${v.length === 1 ? '' : 's'}`)
    else if (part === 'pictures' && Array.isArray(v)) out.push(`${v.length} named picture${v.length === 1 ? '' : 's'}`)
    else out.push(part)
  }
  return out.join(', ')
}
