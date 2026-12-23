// A script as a radio ad's cues (features/audio-studio.clan), and the same again after an edit: a line whose words did not
// change keeps its cue, so its takes, its voice and everything a person set on it stay.
//
// The lines come from the same places the Script editor shows them: each scene in order, first its words no shot owns yet
// (screenplay blocks, or typed lines such as "NARRATOR: …", "SFX: …", "MUSIC: …"), then its shots' lines, voice-over,
// sounds and music.
import type { Patch } from './bus/types'
import { rankBetween } from './rank'
import { cuesOf, sameWords, spokenWords, type CueLike, type SoundDoc } from './sound'
import { newUlidId } from './store'

type Ranked = { id: string; rank: string }
export interface ScriptDoc extends SoundDoc {
  scenes?: Record<string, Ranked & { script_id: string; text?: string; prose?: unknown }>
  shots?: Record<string, Ranked & { storyboard_id: string; scene_id?: string }>
  beats?: Record<string, Ranked & { shot_id: string; at_s: number; kind: string; speaker?: string; parenthetical?: string; text?: string }>
  refs?: Record<string, { id: string; key: string }>
  keys?: Record<string, { id: string; key: string }>
}

/** One thing a script has heard, in order. */
export interface ScriptSound { kind: 'line' | 'sfx' | 'ambience' | 'music'; text: string; who?: string; note?: string }

const values = <T>(m: Record<string, T> | undefined): T[] => Object.values(m ?? {})
const by = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0)
const byRank = (a: Ranked, b: Ranked) => by(a.rank, b.rank) || by(a.id, b.id)

const VOICE_OVER = /^(?:v\.?\s*\/?\s*o\.?|voice[\s-]?over)$/i
const SOUND_LABEL: [RegExp, ScriptSound['kind']][] = [
  [/^(?:sfx|fx|sound|sounds|sound effects?)$/i, 'sfx'],
  [/^(?:ambience|ambient|atmos|atmosphere|background|bed)$/i, 'ambience'],
  [/^(?:music|mus|song|jingle)$/i, 'music'],
]
/** Labels that are about the page or the picture: nothing after them is heard. */
const NOT_HEARD = /^(?:int|ext|int\/ext|scene|shot|cut to|fade (?:in|out)|dissolve to|super|supers|title|titles|text|on[\s-]?screen|visual|video|picture|logo|end card|note|notes|client|product|length|duration|format|legal text)$/i
/** A cue that only says a sound stops: nothing to make. */
const STOPS = /^(?:out|ends?|stops?|cuts?(?: out)?|fades?(?: (?:out|down|away|under))?)[.!]*$/i
const LABELLED = /^\s*([\p{L}][\p{L}\p{N} .'’/&#-]{0,40}?)\s*(?:\(([^)]*)\))?\s*:\s+(\S.*)$/su

/** "MARA (V.O.)" is MARA; a bare "V.O." is no one's name. */
function whoOf(name: string | undefined): string | undefined {
  const w = (name ?? '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
  return !w || VOICE_OVER.test(w) ? undefined : w
}
const isExtension = (s: string) => /^(?:v\.?\s*\/?\s*o\.?|o\.?\s*\/?\s*s\.?|o\.?\s*c\.?|cont(?:'|’)?d\.?|voice[\s-]?over)$/i.test(s.trim())
const noteOf = (s: string | undefined) => {
  const n = (s ?? '').trim().replace(/^\(|\)$/g, '').trim().slice(0, 500)
  return n && !isExtension(n) ? n : undefined
}

function sound(kind: ScriptSound['kind'], text: string, who?: string, note?: string): ScriptSound[] {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 2000)
  if (!t || (kind !== 'line' && STOPS.test(t))) return []
  return [{ kind, text: t, ...(kind === 'line' && who ? { who } : {}), ...(kind === 'line' && note ? { note } : {}) }]
}

/** A typed line with a label ("SFX: a kettle", "MARA (dry): Not again."), or null when it has none that is heard. `sure`:
 *  a label that is not a known one is a speaker only when it is in capitals. */
function labelled(line: string): ScriptSound[] | null {
  const m = LABELLED.exec(line.trim().replace(/^[([]\s*((?:sfx|fx|music|atmos|ambience)\b.*?)\s*[)\]]$/is, '$1'))
  if (!m) return null
  const [, label, aside, words] = m
  const name = label.trim()
  if (NOT_HEARD.test(name)) return []
  for (const [re, kind] of SOUND_LABEL) if (re.test(name)) return sound(kind, words)
  if (!VOICE_OVER.test(name) && name !== name.toUpperCase()) return null
  return sound('line', words, whoOf(name), noteOf(aside))
}

interface Block { type: string; text: string }

/** A scene's own words as screenplay blocks: from its prose, else from its flat text (a name in capitals on its own line
 *  opens what it says, up to an empty line). */
function blocksOf(scene: { text?: string; prose?: unknown }, words: (n: unknown) => string): Block[] {
  const content = (scene.prose as { content?: { type: string; content?: unknown[] }[] } | undefined)?.content
  if (content) return content.map((b) => ({ type: b.type, text: (b.content ?? []).map(words).join('') }))
  const out: Block[] = []
  let speaking = false
  for (const raw of (scene.text ?? '').split('\n')) {
    const text = raw.trim()
    if (!text) { speaking = false; continue }
    if (speaking) out.push({ type: /^\(.*\)$/.test(text) ? 'parenthetical' : 'dialogue', text })
    else if (/^[\p{Lu}][\p{Lu}\p{N} .'’&-]{0,40}(?:\s*\([^)]*\))?$/u.test(text) && !NOT_HEARD.test(text)) {
      speaking = true
      out.push({ type: 'character', text })
    } else out.push({ type: 'action', text })
  }
  return out
}

function soundsOfBlocks(blocks: Block[]): ScriptSound[] {
  const out: ScriptSound[] = []
  let who: string | undefined
  let note: string | undefined
  for (const b of blocks) {
    if (b.type === 'character') { who = whoOf(b.text); note = undefined; continue }
    if (b.type === 'parenthetical') { note = noteOf(b.text); continue }
    if (b.type === 'dialogue') { out.push(...sound('line', b.text, who, note)); note = undefined; continue }
    who = undefined
    note = undefined
    // Action and the rest are not heard, but for a line with a label.
    if (b.type === 'action') for (const line of b.text.split('\n')) out.push(...(labelled(line) ?? []))
  }
  return out
}

/** Everything a script has heard, in the order it is written. */
export function soundsOfScript(doc: ScriptDoc, scriptId: string): ScriptSound[] {
  const scenes = values(doc.scenes).filter((s) => s.script_id === scriptId).sort(byRank)
  const inScene = new Set(scenes.map((s) => s.id))
  // One storyboard's shots, so a line planned twice is heard once: the first one this script drives, else its scenes' own.
  const planned = new Set(values(doc.shots).filter((s) => s.scene_id && inScene.has(s.scene_id)).map((s) => s.storyboard_id))
  const drives = values(doc.links).filter((l) => l.role === 'drives' && l.from.id === scriptId && l.to.kind === 'storyboard').sort((a, b) => by(a.id, b.id)).map((l) => l.to.id)
  const board = drives.find((id) => planned.has(id)) ?? [...planned].sort(by)[0] ?? drives[0]
  const shots = values(doc.shots).filter((s) => s.storyboard_id === board).sort(byRank)
  const key = (id: unknown) => (typeof id === 'string' ? doc.refs?.[id]?.key ?? doc.keys?.[id]?.key : undefined)
  const said = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)
  const named = new Set([...values(doc.refs), ...values(doc.keys)].map((r) => r.key))
  // A mention is said as the name: @mara_front is "Mara".
  const plain = (text: string) => text.replace(/@([a-z][a-z0-9]{1,23})(?:_[a-z0-9][a-z0-9-]{0,31})?/g, (all, k: string) => (named.has(k) ? said(k) : all))
  const words = (n: unknown): string => {
    const node = n as { type?: string; text?: string; attrs?: { id?: unknown; label?: unknown } }
    if (node.type === 'mention') return said(key(node.attrs?.id) ?? String(node.attrs?.label ?? '').split('_')[0])
    return node.type === 'hardBreak' ? '\n' : plain(node.text ?? '')
  }
  const ofShot = (shotId: string): ScriptSound[] => values(doc.beats).filter((b) => b.shot_id === shotId)
    .sort((a, b) => a.at_s - b.at_s || byRank(a, b))
    .flatMap((b): ScriptSound[] => {
      const text = plain(b.text ?? '')
      if (b.kind === 'line' || b.kind === 'vo') return sound('line', text, whoOf(b.speaker), noteOf(b.parenthetical))
      if (b.kind !== 'music' && b.kind !== 'sound') return []
      const own = labelled(text)
      if (own && own[0]?.kind !== 'line') return own
      return sound(b.kind === 'music' ? 'music' : 'sfx', text)
    })
  return [
    ...scenes.flatMap((s) => [...soundsOfBlocks(blocksOf(s, words)), ...shots.filter((x) => x.scene_id === s.id).flatMap((x) => ofShot(x.id))]),
    ...shots.filter((x) => !x.scene_id || !doc.scenes?.[x.scene_id]).flatMap((x) => ofShot(x.id)),
  ]
}

const same = (c: CueLike, s: ScriptSound) => c.kind === s.kind && sameWords(c.text, s.text)
const sameWho = (c: CueLike, s: ScriptSound) => (c.who ?? '').toLowerCase() === (s.who ?? '').toLowerCase()

/** How alike two lines are: the share of words they have in common, 0 to 1. */
function alike(a: string, b: string): number {
  const x = spokenWords(a)
  const left = spokenWords(b)
  const n = x.length + left.length
  let common = 0
  for (const w of x) {
    const at = left.indexOf(w)
    if (at >= 0) { common++; left.splice(at, 1) }
  }
  return n ? (2 * common) / n : 1
}

/** Which of `old` each sound of the script is now (its index, or -1 for a new one). */
function match(old: CueLike[], now: ScriptSound[]): number[] {
  const to = now.map(() => -1)
  const free = new Set(old.keys())
  const take = (i: number, j: number) => { to[i] = j; free.delete(j) }
  // 1. The longest run of lines, in order, that nobody touched.
  const eq = (i: number, j: number) => same(old[j], now[i]) && sameWho(old[j], now[i])
  const len = Array.from({ length: now.length + 1 }, () => new Array<number>(old.length + 1).fill(0))
  for (let i = now.length - 1; i >= 0; i--) for (let j = old.length - 1; j >= 0; j--) len[i][j] = eq(i, j) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1])
  for (let i = 0, j = 0; i < now.length && j < old.length;) {
    if (eq(i, j)) take(i++, j++)
    else if (len[i + 1][j] >= len[i][j + 1]) i++
    else j++
  }
  // 2. The same words somewhere else (a line that moved), then the same words by another name (a speaker renamed).
  for (const test of [eq, (i: number, j: number) => same(old[j], now[i])]) {
    now.forEach((_, i) => {
      const j = to[i] < 0 ? [...free].find((x) => test(i, x)) : undefined
      if (j !== undefined) take(i, j)
    })
  }
  // 3. An edited line: the most alike of the same kind and speaker, at least half its words kept.
  const pairs: { i: number; j: number; a: number }[] = []
  now.forEach((s, i) => { if (to[i] < 0) for (const j of free) if (old[j].kind === s.kind && sameWho(old[j], s)) pairs.push({ i, j, a: alike(old[j].text, s.text) }) })
  for (const p of pairs.sort((x, y) => y.a - x.a || x.i - y.i || x.j - y.j)) if (p.a >= 0.5 && to[p.i] < 0 && free.has(p.j)) take(p.i, p.j)
  // 4. A line written again between the same two neighbours.
  now.forEach((s, i) => {
    if (to[i] >= 0) return
    const before = to[i - 1] ?? -1
    const j = i === 0 || before >= 0 ? before + 1 : -1
    if (j >= 0 && free.has(j) && old[j].kind === s.kind && sameWho(old[j], s)) take(i, j)
  })
  return to
}

/** The places in `xs` (indices, -1 to skip) that already rise: the longest such run keeps its order keys. */
function rising(xs: number[]): Set<number> {
  const best = xs.map(() => 1)
  const from = xs.map(() => -1)
  let end = -1
  xs.forEach((x, i) => {
    if (x < 0) return
    for (let k = 0; k < i; k++) if (xs[k] >= 0 && xs[k] < x && best[k] + 1 > best[i]) { best[i] = best[k] + 1; from[i] = k }
    if (end < 0 || best[i] > best[end]) end = i
  })
  const keep = new Set<number>()
  for (let i = end; i >= 0; i = from[i]) keep.add(i)
  return keep
}

/**
 * The patches that make a radio ad say its script: one cue for each line, voice-over, sound and piece of music, in the
 * order they are written; music and ambience play under what follows. Run again after an edit, it changes only what the
 * edit did: an untouched line is not written at all; an edited one gets its new words and keeps its takes, now out of date
 * (staleCue), and loses its performed words, which said the old ones; a line taken out goes with its takes. Cues a person
 * added (no `script_id`) stay where they are, and a locked cue is never written or taken out. A new line gets the voice its
 * speaker already has, here or in a film linked into the ad. Empty when there is nothing to do; one batch (one undo step).
 */
export function radioFromScript(doc: ScriptDoc, scriptId: string, radioId: string, opts: { newId?: (prefix: string) => string } = {}): Patch[] {
  const newId = opts.newId ?? newUlidId
  const owner = { kind: 'radio' as const, id: radioId }
  const all = cuesOf(doc, owner)
  const old = all.filter((c) => c.script_id === scriptId)
  const now = soundsOfScript(doc, scriptId)
  const to = match(old, now)

  const voices = new Map<string, string>()
  const films = values(doc.links).filter((l) => l.role === 'input' && l.from.kind === 'video' && l.to.kind === 'radio' && l.to.id === radioId).sort((a, b) => by(a.id, b.id))
  for (const c of [...all, ...films.flatMap((l) => cuesOf(doc, { kind: 'video', id: l.from.id }))]) {
    const name = (c.who ?? '').toLowerCase()
    if (c.kind === 'line' && c.voice_id && !voices.has(name)) voices.set(name, c.voice_id)
  }

  const patches: Patch[] = []
  const kept = new Set(to)
  const gone = new Set(old.filter((c, j) => !kept.has(j) && !c.locked).map((c) => c.id))
  for (const t of values(doc.audio_takes)) if (gone.has(t.cue_id)) patches.push({ op: 'delete', entity: 'audio_takes', id: t.id, base_version: t.v })
  for (const c of old) if (gone.has(c.id)) patches.push({ op: 'delete', entity: 'audio_cues', id: c.id, base_version: c.v })

  // Order: cues already in order keep their key; the others go just after the one before them, among all the ad's cues.
  const stays = rising(to)
  to.forEach((j, i) => { if (j >= 0 && old[j].locked) stays.add(i) })
  const keys = new Set(all.filter((c) => !gone.has(c.id) && !to.some((j, i) => j >= 0 && old[j].id === c.id && !stays.has(i))).map((c) => c.order_key))
  let last: string | null = null
  now.forEach((s, i) => {
    const cue = to[i] >= 0 ? old[to[i]] : undefined
    let order = cue && stays.has(i) ? cue.order_key : undefined
    if (order === undefined) {
      let next: string | null = null
      for (const k of keys) if ((last === null || k > last) && (next === null || k < next)) next = k
      order = rankBetween(last, next)
      keys.add(order)
    }
    last = order
    if (!cue) {
      const voice = s.kind === 'line' ? voices.get((s.who ?? '').toLowerCase()) : undefined
      patches.push({
        op: 'create', entity: 'audio_cues', id: newId('cue'), base_version: 0,
        value: { owner, kind: s.kind, text: s.text, ...(s.who ? { who: s.who } : {}), ...(voice ? { voice_id: voice } : {}), ...(s.note ? { note: s.note } : {}),
          order_key: order, ...(s.kind === 'music' || s.kind === 'ambience' ? { under: true } : {}), script_id: scriptId },
      })
      return
    }
    if (cue.locked) return
    const set = (path: string, value: unknown) => patches.push({ op: 'set', entity: 'audio_cues', id: cue.id, path, value, base_version: cue.v })
    if (cue.text !== s.text) set('text', s.text)
    if (cue.performed !== undefined && !sameWords(s.text, cue.performed)) set('performed', null)
    if ((cue.who ?? '') !== (s.who ?? '')) {
      set('who', s.who ?? null)
      // Said by someone who already has another voice here: that voice, and not the take made in this one.
      const voice = sameWho(cue, s) ? undefined : voices.get((s.who ?? '').toLowerCase())
      if (voice && voice !== cue.voice_id) {
        set('voice_id', voice)
        if (cue.pick) set('pick', null)
      }
    }
    if (cue.order_key !== order) set('order_key', order)
  })
  return patches
}
