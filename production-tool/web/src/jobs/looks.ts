// A person's look from the script, on every frame they are in (UAT round 5, S2-A; features/pt-canvas-r5.clan).
//
// Since round 4 a frame reads only its own shot (R3-12/S2-1: the whole note reached every frame and frame 3 came back a
// 2x2 collage), and Dex's shot list leaves a person's look out of the actions on purpose ("Leo's look is in the
// script"). So frame 1 of "Leo, a man in his forties with a short grey beard and a red knitted beanie, cycles to work.
// 1: Leo unlocks his bike…" was an older man in an olive beanie, and Keep a person carried that look on.
//
// The look is read from the words the storyboard was planned from (its own script, and the texts linked into it or
// into that script): the person's introduction only (an apposition, a Fountain parenthetical, "X is a …", "X wears …"),
// never a beat. It goes in the frame's shot direction as one "Look:" line per person seen, as the Cast line does
// (jobs/cast.ts), so no prompt changes and no whole note comes back.
//
// The shot list's continuity sheet (features/claude-layer.clan item 12: storyboards[id].continuity, from the same call)
// comes first: each person the shot names gets "Look: Leo, <look>; wears <wardrobe>; carries <props>." and the shot's
// place gets "Light: <light>." The script-read looks are the fallback for a person the sheet has no entry for.

import type { Continuity, Id, JobShot, ProductionDocument, Shot } from '../contracts/types'
import { linkedWords, scopeOf } from '../model/scope'
import { scriptOfStoryboard, scriptText } from '../model/selectors'
import { namesPerson, roleWords, unnamedPerson } from './cast'

type Doc = ProductionDocument

/** At most this long, a look (the line is one sentence of the person's introduction). */
const LOOK_MAX = 200
/** At most this many people's looks on one frame. */
const LOOKS_MAX = 2

/** Words that make a description a person's look, not a place's ("Paris, a city of light"). */
const LOOK_WORDS = /\b(?:m[ae]n|wom[ae]n|girl|boy|guy|lady|kid|child|teen(?:ager)?|person|beard(?:ed)?|moustache|mustache|stubble|hair(?:ed)?|bald|curls?|curly|braids?|ponytail|eyes|freckles|skin|wears?|wearing|dressed|coat|jacket|shirt|jumper|sweater|hoodie|dress|skirt|trousers|jeans|uniform|hat|beanie|cap|scarf|glasses|tall|short|slim|stocky|young|old|older|elderly|aged|twenties|thirties|forties|fifties|sixties|seventies|\d0s|years?)\b/i
/** Capitalised words that are never a person's name. */
const NOT_NAMES = new Set(['A', 'An', 'The', 'In', 'On', 'At', 'And', 'But', 'Then', 'When', 'Later', 'Close', 'Wide', 'Shot', 'Int', 'Ext', 'We', 'She', 'He', 'They', 'It', 'His', 'Her', 'Their', 'Four', 'Three', 'Two', 'One', 'No'])
const NAME = String.raw`([A-Z][a-z]{1,23}|[A-Z]{2,24})`

/** The sentences of a text, each beat ("1: …", "2. …") its own, scene headings left out. */
function sentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+|\s(?=\d{1,2}[:.)]\s)/)
    .map((s) => s.replace(/^\d{1,2}[:.)]\s*/, '').trim())
    .filter((s) => s && !/^(?:INT|EXT|INT\.?\/EXT)[.\s]/i.test(s))
}

const clean = (look: string) => look.replace(/\s+/g, ' ').replace(/[\s,;:]+$/, '').trim()

/** The looks a text gives, by lower-case name: each person's introduction, the first one that reads as a look. */
export function looksIn(text: string): Map<string, string> {
  const out = new Map<string, string>()
  const put = (name: string, look: string) => {
    const key = name.toLowerCase()
    const said = clean(look)
    if (NOT_NAMES.has(name[0] + name.slice(1).toLowerCase()) || out.has(key) || !LOOK_WORDS.test(said) || said.length < 6) return
    out.set(key, said.length > LOOK_MAX ? `${said.slice(0, LOOK_MAX - 1).replace(/\s+\S*$/, '')}…` : said)
  }
  for (const s of sentences(text)) {
    // "Leo, a man in his forties with a short grey beard, cycles…" / "Leo, 45, in a red beanie, …"
    for (const m of s.matchAll(new RegExp(String.raw`\b${NAME}\s*,\s*((?:a|an|aged|in (?:his|her|their)|now|still|\d{1,2}\b)[^,.;]{2,${LOOK_MAX}}?(?:,\s*(?:in|with|wearing|dressed)\b[^,.;]{2,80}?)?)\s*(?:,|\.|;|$)`, 'g'))) put(m[1], m[2])
    // Fountain: "LEO (40s, short grey beard, red beanie) unlocks…"
    for (const m of s.matchAll(new RegExp(String.raw`\b${NAME}\s*\(([^)]{3,${LOOK_MAX}})\)`, 'g'))) put(m[1], m[2])
    // "Leo is a man in his forties…" / "Leo wears a red beanie…"
    for (const m of s.matchAll(new RegExp(String.raw`\b${NAME}\s+(?:is|was)\s+((?:a|an)\s[^.;]{3,${LOOK_MAX}})`, 'g'))) put(m[1], m[2])
    for (const m of s.matchAll(new RegExp(String.raw`\b${NAME}\s+((?:wears|is wearing|has|with)\s[^.;]{3,${LOOK_MAX}})`, 'g'))) put(m[1], m[2])
  }
  return out
}

/** The words a storyboard was planned from: its own script (planning moves a scene's words into the shots, so this
 *  holds what is left), the texts linked into the storyboard or that script (the live repro's note), and the words its
 *  plans were sent with (a shot_list job keeps its text in the document). */
function plannedWords(d: Doc, storyboardId: Id | undefined): string {
  if (!storyboardId) return ''
  const script = scriptOfStoryboard(d, storyboardId)
  const parts = [script ? scriptText(d, script.id) : '']
  for (const n of [storyboardId, ...(script ? [script.id] : [])]) for (const t of linkedWords(scopeOf(d, n))) parts.push(t.words)
  for (const j of Object.values(d.jobs ?? {})) if (j.op === 'shot_list' && j.node?.kind === 'storyboard' && j.node.id === storyboardId && j.text) parts.push(j.text)
  return [...new Set(parts.filter(Boolean))].join('\n')
}

/** Whether a name is said in the shot's words. */
const says = (shot: Pick<Shot, 'action' | 'direction'>, name: string) => new RegExp(`(^|[^a-z0-9_])@?${name}(?![a-z0-9])`, 'i').test(`${shot.action ?? ''} ${shot.direction ?? ''}`)

/** The looks of the people this shot shows: each one it names; with none named but a person implied ("He rides…")
 *  and only one person described, that one. A shot that brings in someone else ("a flatmate") gets none. */
function looksFor(d: Doc, storyboardId: Id | undefined, shot: Shot): { name: string; look: string }[] {
  const looks = looksIn(plannedWords(d, storyboardId))
  if (!looks.size) return []
  const named = [...looks].filter(([name]) => says(shot, name))
  const seen = named.length ? named : looks.size === 1 && namesPerson(d, shot) && !unnamedPerson(d, shot) ? [...looks] : []
  return seen.slice(0, LOOKS_MAX).map(([name, look]) => ({ name: name.charAt(0).toUpperCase() + name.slice(1), look }))
}

/** The line a frame's direction carries for one person: plain name (no @: no picture is looked for), then the look as
 *  the script says it ("Look: Leo, a man in his forties with a short grey beard and a red knitted beanie."). */
export const lookLine = (name: string, look: string) => `Look: ${name}, ${look}${/[.!?…]$/.test(look) ? '' : '.'}`

const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Words before a name that are not its first name ("Old Tom" is Tom: the Producer's live test, 2026-12-11, read "an old
 *  kettle" as Tom being in the shot). */
const TITLES = new Set(['the', 'a', 'an', 'old', 'young', 'little', 'big', 'mr', 'mrs', 'ms', 'miss', 'dr', 'sir', 'auntie', 'uncle'])
/** A name's first name: its first word that is not a title ("Old Tom" → Tom, "Dr. Ana Ruiz" → Ana). */
export const firstName = (name: string) => name.trim().split(/\s+/).find((w) => !TITLES.has(w.toLowerCase().replace(/[^a-z]/g, ''))) ?? name.trim().split(/\s+/)[0]
/** Whether the shot's words name this person: their whole name, their first name, or its @key ("@leo"). The fallback for
 *  a person with no picture (inShot): a person with one is in a shot when the shot @-names them. */
export const names = (shot: Pick<Shot, 'action' | 'direction'>, name: string) => {
  const first = firstName(name)
  return [name.trim(), first].some((n) => n.length > 1 && says(shot, escape(n)))
}

/** The keys a shot @-names: its references (shot.refs, a key or a picture) and any @key or @key_variant in its words. */
export function atNamed(d: Doc, shot: Pick<Shot, 'action' | 'direction' | 'refs'>): Set<string> {
  const out = new Set<string>()
  for (const id of shot.refs ?? []) {
    const k = d.keys?.[id]?.key ?? d.refs?.[id]?.key
    if (k) out.add(k)
  }
  for (const m of `${shot.action ?? ''} ${shot.direction ?? ''}`.matchAll(/(?<![\w@])@([a-z][a-z0-9]{1,23})(?:_[a-z0-9-]+)?/g)) out.add(m[1])
  return out
}

/** The keys that may be this sheet person's pictures: their name's own key words ("Old Tom": tom, oldtom), and the key of
 *  any picture labelled with their name (the Producer labels its pictures so). */
function keysFor(d: Doc, name: string): Set<string> {
  const k = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '')
  const label = name.trim().toLowerCase()
  const out = new Set([k(name), k(firstName(name))].filter((x) => x.length > 1))
  for (const r of Object.values(d.refs ?? {})) if (r.label?.trim().toLowerCase() === label) out.add(r.key)
  return out
}

/** Whether a key is a person's (or an animal's): a key or a picture of it with role character. */
const characterKey = (d: Doc, k: string) =>
  Object.values(d.keys ?? {}).some((x) => x.key === k && x.role === 'character') || Object.values(d.refs ?? {}).some((r) => r.key === k && r.role === 'character')

/**
 * Whether a sheet person is in this shot (features/pt-producer.clan; live test 2026-12-11: Tom's look and pictures went
 * with a shot of Maeve alone, because its words said "an old kettle"). A person with a picture in the project is in a shot
 * when the shot @-names them; a shot that @-names no person, or a person with no picture, falls back to the shot's words.
 * Only a person's @name counts (UAT 2026-12-21: "The CMO walks in…, laid out as @set_shot-2" @-named the Set view and
 * no person, so the CMO read as not in the shot and every frame was told "No people or animals in the picture").
 */
export function inShot(d: Doc, shot: Pick<Shot, 'action' | 'direction' | 'refs'>, name: string): boolean {
  const keys = keysFor(d, name)
  const pictured = [...keys].some((k) => Object.values(d.keys ?? {}).some((x) => x.key === k) || Object.values(d.refs ?? {}).some((r) => r.key === k))
  const people = [...atNamed(d, shot)].filter((k) => keys.has(k) || characterKey(d, k))
  if (pictured && people.length) return [...keys].some((k) => people.includes(k))
  return names(shot, name)
}

const DECADES: Record<string, number> = { teens: 13, twenties: 20, thirties: 30, forties: 40, fifties: 50, sixties: 60, seventies: 70, eighties: 80, nineties: 90 }

/**
 * A look's age, said so an image model cannot miss it (live round 4: "Maeve: sixties" came back 35 to 45 in every
 * picture): "in their sixties, 60 to 69 years old". Read from a decade word ("sixties", "60s") or an age ("aged 64", "a
 * 70-year-old"). Undefined: the look gives no age.
 */
export function ageOf(look: string | undefined, name?: string): { words: string; from: number; to: number } | undefined {
  const t = (look ?? '').toLowerCase()
  const dec = t.match(/\b(teens|twenties|thirties|forties|fifties|sixties|seventies|eighties|nineties)\b/)?.[1]
  const tens = t.match(/\b([1-9]0)'?s\b/)?.[1]
  const exact = t.match(/\b(?:aged?|age)\s+(\d{1,2})\b|\b(\d{1,2})[- ]?(?:years?[- ]old|yo)\b/)
  if (dec || tens) {
    const from = dec ? DECADES[dec] : Number(tens)
    const to = from === 13 ? 19 : from + 9
    return { words: `in their ${dec ?? `${tens}s`}, ${from} to ${to} years old`, from, to }
  }
  const n = exact ? Number(exact[1] ?? exact[2]) : NaN
  if (Number.isFinite(n) && n > 0) return { words: `about ${n} years old`, from: Math.max(0, n - 4), to: n + 4 }
  // "Old Tom", "an old fisherman", "elderly": old, with no number, is in their seventies (live round 5: Old Tom looked
  // about 50). A number in the look wins, above.
  if (/^\s*old\b/i.test(name ?? '') || /\belderly\b/.test(t) || /\bold (?:man|woman|lady|gentleman|fisherman|sailor|keeper|farmer|person|couple|friend|neighbour)\b/.test(t)) {
    return { words: 'in their seventies, 70 to 79 years old', from: 70, to: 79 }
  }
  return undefined
}

/** A sheet person's line: "Look: Leo, a man in his forties; wears a red beanie; carries a bike lock." Undefined: nothing said.
 *  A look with an age carries the age in years too ("sixties (60 to 69 years old)"). */
function sheetLine(p: NonNullable<Continuity['people']>[number]): string | undefined {
  const age = ageOf(p.look, p.name)
  const look = p.look?.trim() ? `${p.look.trim()}${age ? ` (${age.from} to ${age.to} years old)` : ''}` : age ? `${age.words}` : ''
  const parts = [look, p.wardrobe?.trim() ? `wears ${p.wardrobe.trim()}` : '', p.props?.trim() ? `carries ${p.props.trim()}` : ''].filter(Boolean)
  return parts.length ? lookLine(p.name.trim(), parts.join('; ')) : undefined
}

/** The sheet's place for this shot: its scene heading names it ("EXT. HARBOUR - DAWN" and "Harbour"), else its words do, else
 *  the last word of its name does ("the shop" for "Corner shop"), else the sheet's only place (a film in one place: UAT
 *  2026-12-12, #85, the shop's look never reached a shot). A place counts when it gives a look or a light. */
function placeOf(d: Doc, sheet: Continuity, shot: Shot) {
  const heading = (shot.scene_id ? d.scenes?.[shot.scene_id]?.heading : undefined)?.toLowerCase() ?? ''
  const words = `${shot.action ?? ''} ${shot.direction ?? ''}`.toLowerCase()
  const places = (sheet.places ?? []).filter((p) => (p.light?.trim() || p.look?.trim()) && p.name.trim().length > 1)
  const said = (w: string) => new RegExp(`\\b${escape(w)}\\b`).test(words)
  const head = (p: (typeof places)[number]) => p.name.trim().toLowerCase().split(/\s+/).at(-1) ?? ''
  return places.find((p) => heading.includes(p.name.trim().toLowerCase()))
    ?? places.find((p) => said(p.name.trim().toLowerCase()))
    ?? places.find((p) => head(p).length > 3 && said(head(p)) && places.filter((q) => head(q) === head(p)).length === 1)
    ?? (places.length === 1 && (sheet.places ?? []).length === 1 ? places[0] : undefined)
}

/** A sheet person the shot names by their role ("The shopkeeper", #85: the sheet's entry was "Mr Patel, the shopkeeper…"): a
 *  people word in the shot that this person's name or look has, and no other sheet person has. Only when the shot @-names no one. */
function byRole(d: Doc, sheet: Continuity, shot: Shot, p: NonNullable<Continuity['people']>[number]): boolean {
  if (atNamed(d, shot).size) return false
  const said = new Set(roleWords(`${shot.action ?? ''} ${shot.direction ?? ''}`))
  if (!said.size) return false
  const own = (q: typeof p) => roleWords(`${q.name} ${q.look ?? ''}`)
  return own(p).some((w) => said.has(w) && (sheet.people ?? []).filter((q) => own(q).includes(w)).length === 1)
}

const stop = (x: string) => `${x}${/[.!?…]$/.test(x) ? '' : '.'}`

/** The lines the continuity sheet gives this shot, and the people it covered (by lower-case name). */
function sheetLines(d: Doc, storyboardId: Id | undefined, shot: Shot): { lines: string[]; covered: Set<string>; people: number } {
  const sheet = storyboardId ? d.storyboards?.[storyboardId]?.continuity : undefined
  const covered = new Set<string>()
  if (!sheet) return { lines: [], covered, people: 0 }
  const lines: string[] = []
  for (const p of sheet.people ?? []) {
    if (lines.length >= LOOKS_MAX || !(inShot(d, shot, p.name) || byRole(d, sheet, shot, p))) continue
    const line = sheetLine(p)
    if (!line) continue
    lines.push(line)
    covered.add(p.name.trim().toLowerCase())
    covered.add(p.name.trim().split(/\s+/)[0].toLowerCase())
  }
  const people = lines.length
  const place = placeOf(d, sheet, shot)
  // The place's look as the sheet says it (#85: only its light went, never what the shop looks like).
  if (place?.look?.trim()) lines.push(`Place: ${place.name.trim()}, ${stop(place.look.trim())}`)
  if (place?.light?.trim()) lines.push(`Light: ${stop(place.light.trim())}`)
  return { lines, covered, people }
}

/** The lines a frame or clip of this shot adds to its direction: a Look line for each person it shows (from the continuity
 *  sheet, else the look the script gives), and its place's look and light (from the sheet). What the send list shows (#85). */
export function lookLines(d: Doc, storyboardId: Id | undefined, shot: Shot): string[] {
  const sheet = sheetLines(d, storyboardId, shot)
  const fromScript = looksFor(d, storyboardId, shot).filter((l) => !sheet.covered.has(l.name.toLowerCase())).slice(0, LOOKS_MAX - sheet.people)
  return [...sheet.lines, ...fromScript.map((l) => lookLine(l.name, l.look))]
}

/** The shot as a frame or clip sends it, with its lookLines in its direction. */
export function lookShot(d: Doc, storyboardId: Id | undefined, shot: Shot, js: JobShot): JobShot {
  const lines = lookLines(d, storyboardId, shot)
  if (!lines.length) return js
  return { ...js, direction: [js.direction, ...lines].filter(Boolean).join('\n').slice(0, 4000) }
}
