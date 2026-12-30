// What the schema cannot say, checked on every write after ajv (contracts/collab.md §7):
// links against common linkRule (with their limits and loops), ref names and
// payloads, beats inside their shots, note windows, sizes in a set, asks with
// their jobs, one owner per span of text, ranks, and that every key is its
// entity's id. contracts/check.py checks the same subset of the examples.
import common from '../../contracts/common.schema.json'
import { isValidRank } from './rank'
import { windowProblem } from './time'
import { AUDIO_MAPS, LAYER_MAPS, MAP_NAMES, MEDIA_MAPS, SET_MAPS, type Doc, type Entity } from './types'

interface Endpoint { kind: string; id: string }
interface Rule {
  from: string[]
  to: string[]
  roles: string[]
  per_target: 'one' | 'many'
  per_source?: 'one'
  system?: boolean
  board_purpose?: string
  /** The rule holds only for a media file of this kind (features/pt-media-inputs.clan). */
  media_kind?: 'video' | 'audio'
}
export const LINK_RULE = common.$defs.linkRule.const as { generating: string[]; rules: Rule[] }
type RoleLine = { payload: 'image' | 'swatches' | 'font' | 'rule' | 'document' }
const ROLE_TABLE = common.$defs.refRoleTable.const as Record<string, RoleLine>

/** The largest a fragment's prose may be, serialised (collab.md §4). */
export const MAX_PROSE_BYTES = 64 * 1024

/** The map each document-entity endpoint kind lives in. group, note and ink are canvas things; a text is in texts (README item 20). */
export const ENDPOINT_MAP: Record<string, string | null> = {
  board: 'boards', script: 'scripts', storyboard: 'storyboards', video: 'videos', ref: 'refs', key: 'keys', frame: 'frames', render: 'renders',
  sketch: 'sketches', document: 'documents', format_set: 'format_sets', shot: 'shots', text: 'texts', brief: 'briefs', brand_clan: 'brand_clans', media: 'media', radio: 'radios', set: 'sets', group: null, note: null, ink: null,
}

/** The first rule that allows a link from `from` to `to` as `role`, or why none does (in the canvas's words). */
export function linkRuleFor(from: string, to: string, role: string, boardPurpose?: string, mediaKind?: string): { rule: Rule } | { refused: string } {
  for (const rule of LINK_RULE.rules) {
    if (!rule.from.includes(from) || !rule.to.includes(to) || !rule.roles.includes(role)) continue
    if (rule.board_purpose && boardPurpose !== rule.board_purpose) continue
    if (rule.media_kind && mediaKind !== rule.media_kind) continue
    return { rule }
  }
  // A media file (features/pt-media-inputs.clan): nothing feeds one, and each kind has its own uses.
  if (to === 'media') return { refused: 'Nothing feeds a media file: it is an input only.' }
  if (from === 'media' && !mediaKind) return { refused: 'its media file is not in the document' }
  if (from === 'media' && LINK_RULE.rules.some((r) => r.from.includes(from) && r.to.includes(to) && r.media_kind === mediaKind)) {
    return { refused: `A ${mediaKind ?? 'media'} file does not feed a ${to} as ${role}.` }
  }
  if (from === 'media') return { refused: `A ${mediaKind ?? 'media'} file cannot feed a ${to}.` }
  // A Radio (features/audio-studio.clan): nothing is made from it yet.
  if (from === 'radio') return { refused: 'Nothing is made from a radio ad yet: no link leaves it.' }
  // A Film feeds a script, a storyboard, a film, a sketch area or a radio ad as an input (features/pt-link-anything.clan), and a set as its master.
  if (from === 'video' && !['script', 'storyboard', 'video', 'sketch', 'format_set', 'radio'].includes(to)) return { refused: 'A video feeds only a script, a storyboard, a video, a sketch area or a radio ad, or a cut-down set as its master.' }
  if (['ref', 'document', 'brief', 'brand_clan'].includes(to)) return { refused: `Nothing feeds a ${to}: it is an input only.` }
  if (!LINK_RULE.rules.some((r) => r.from.includes(from) && r.to.includes(to))) return { refused: `A ${from} cannot feed a ${to}.` }
  return { refused: `A ${from} does not feed a ${to} as ${role}.` }
}

const key = (e: Endpoint) => `${e.kind}:${e.id}`

/** Whether adding from→to would close a loop among the links (ui-behaviour 3.4: "That would make a loop."). */
export function makesLoop(links: Iterable<{ from: Endpoint; to: Endpoint }>, from: Endpoint, to: Endpoint): boolean {
  const out = new Map<string, string[]>()
  for (const l of links) out.set(key(l.from), [...(out.get(key(l.from)) ?? []), key(l.to)])
  const seen = new Set<string>()
  const stack = [key(to)]
  while (stack.length) {
    const n = stack.pop()!
    if (n === key(from)) return true
    if (seen.has(n)) continue
    seen.add(n)
    stack.push(...(out.get(n) ?? []))
  }
  return false
}

/** The parts of a timeline item the rules read (document.schema.json#/$defs/timelineItem). */
export interface TimelineItemLike {
  track: 'V1' | 'V2' | 'text'
  start_s?: number
  source?: { generation_id?: string; asset?: string; in_s: number; out_s: number }
  speed?: number
  hold_s?: number
  from_s?: number
  to_s?: number
}

/** How long a clip lasts on its track: (out_s - in_s) / speed + hold_s. A text: to_s - from_s. */
export function itemLength(item: TimelineItemLike): number {
  if (item.track === 'text') return Math.max(0, (item.to_s ?? 0) - (item.from_s ?? 0))
  const s = item.source
  if (!s) return 0
  return Math.max(0, s.out_s - s.in_s) / (item.speed ?? 1) + (item.hold_s ?? 0)
}

const entities = (doc: Doc, map: string): [string, Entity][] => Object.entries((doc as unknown as Record<string, Record<string, Entity>>)[map] ?? {})
const get = (doc: Doc, map: string, id: unknown): Entity | undefined =>
  typeof id === 'string' ? (doc as unknown as Record<string, Record<string, Entity>>)[map]?.[id] : undefined

/** Every problem in the document the schema cannot see, one line each; empty when there are none. */
export function integrity(doc: Doc): string[] {
  const p: string[] = []
  const say = (s: string) => p.push(s)

  // Keys are ids; no key holds '.', '[', ']' or '#'; ranks are valid; prose fits. The layer maps (features/delayering.clan)
  // the media map (features/pt-media-inputs.clan), the sound maps (features/audio-studio.clan) and the set map
  // (features/set-contracts.clan) are optional and not made with a new document, so they are not among MAP_NAMES.
  for (const map of [...MAP_NAMES, ...LAYER_MAPS, ...MEDIA_MAPS, ...AUDIO_MAPS, ...SET_MAPS]) {
    for (const [k, e] of entities(doc, map)) {
      if (/[.[\]#]/.test(k)) say(`${map}: the key ${JSON.stringify(k)} holds '.', '[', ']' or '#'`)
      if (e.id !== k) say(`${map}[${k}]: its id is ${JSON.stringify(e.id)}, not its key`)
      if (typeof e.rank === 'string' && !isValidRank(e.rank)) say(`${map}[${k}].rank ${JSON.stringify(e.rank)} is not an order key`)
      if (typeof e.order_key === 'string' && !isValidRank(e.order_key)) say(`${map}[${k}].order_key ${JSON.stringify(e.order_key)} is not an order key`)
      if (e.prose && JSON.stringify(e.prose).length > MAX_PROSE_BYTES) say(`${map}[${k}].prose is over 64 KB`)
    }
  }
  for (const [k, a] of Object.entries(doc.assets ?? {})) if (a.sha256 !== k) say(`assets[${k}]: its sha256 is not its key`)
  // Generations and timelines (features/make-and-edit.clan).
  for (const [id, g] of entities(doc, 'generations')) {
    if (g.parent_id !== undefined && !get(doc, 'generations', g.parent_id)) say(`generations[${id}]: its parent ${String(g.parent_id)} is not in the document`)
    if (g.parent_id === id) say(`generations[${id}] is its own parent`)
    for (const s of (g.segments ?? []) as { shot_id: string; in_s: number; out_s: number }[]) {
      if (s.out_s <= s.in_s) say(`generations[${id}]: the segment of ${s.shot_id} ends before it starts`)
    }
  }
  for (const [, v] of entities(doc, 'videos')) {
    const v1: { id: string; start: number; end: number }[] = []
    for (const [ik, item] of Object.entries((v.timeline ?? {}) as Record<string, TimelineItemLike>)) {
      const at = `videos[${v.id}].timeline[${ik}]`
      if (item.track === 'text') {
        if ((item.to_s ?? 0) <= (item.from_s ?? 0)) say(`${at}: the text ends before it starts`)
        continue
      }
      const src = item.source
      if (!src) continue
      if (src.out_s <= src.in_s) say(`${at}: its source ends before it starts`)
      const g = src.generation_id !== undefined ? get(doc, 'generations', src.generation_id) : undefined
      if (src.generation_id !== undefined && !g) say(`${at}: its generation ${src.generation_id} is not in the document`)
      if (g && typeof g.duration_s === 'number' && src.out_s > (g.duration_s as number) + 1e-3) say(`${at}: its source runs to ${src.out_s} s, past the ${g.duration_s} s it has`)
      if (item.track === 'V1') v1.push({ id: ik, start: item.start_s ?? 0, end: (item.start_s ?? 0) + itemLength(item) })
    }
    v1.sort((a, b) => a.start - b.start)
    for (let i = 1; i < v1.length; i++) {
      if (v1[i].start < v1[i - 1].end - 1e-3) say(`videos[${v.id}].timeline: ${v1[i].id} starts at ${v1[i].start} s, inside ${v1[i - 1].id} (V1 never overlaps)`)
    }
  }

  // Links: allowed, endpoints present, within their limits, no loops.
  const boards = Object.fromEntries(entities(doc, 'boards').map(([id, b]) => [id, b.purpose as string]))
  const mediaKinds = Object.fromEntries(entities(doc, 'media').map(([id, m]) => [id, m.kind as string]))
  const links = entities(doc, 'links').map(([, l]) => l as unknown as Entity & { from: Endpoint; to: Endpoint; role: string })
  const perTarget = new Map<string, number>()
  const perPair = new Map<string, number>()
  for (const l of links) {
    const found = linkRuleFor(l.from.kind, l.to.kind, l.role, boards[l.from.id], mediaKinds[l.from.id])
    if ('refused' in found) {
      say(`links[${l.id}]: ${found.refused}`)
      continue
    }
    for (const end of [l.from, l.to]) {
      const map = ENDPOINT_MAP[end.kind]
      if (map && !get(doc, map, end.id)) say(`links[${l.id}]: its ${end.kind} ${end.id} is not in the document`)
    }
    // A window (features/pt-media-inputs.clan, part 2): only on a media file's link, inside the file, in before out.
    const w = (l as unknown as { window?: { in_s: number; out_s: number } }).window
    if (w) {
      const m = l.from.kind === 'media' ? get(doc, 'media', l.from.id) : undefined
      if (l.from.kind !== 'media') say(`links[${l.id}]: only a media file's link has a window`)
      else if (w.out_s <= w.in_s) say(`links[${l.id}]: its window ends before it starts`)
      else if (m && typeof m.duration_s === 'number' && w.out_s > (m.duration_s as number) + 1e-3) say(`links[${l.id}]: its window runs to ${w.out_s} s, past the file's ${m.duration_s} s`)
    }
    const pair = `${key(l.from)}>${key(l.to)}>${l.role}`
    perPair.set(pair, (perPair.get(pair) ?? 0) + 1)
    if (found.rule.per_target === 'one') {
      const t = `${key(l.to)}>${l.role}`
      perTarget.set(t, (perTarget.get(t) ?? 0) + 1)
    }
  }
  for (const [t, n] of perTarget) if (n > 1) say(`${n} ${t.split('>')[1]} links into ${t.split('>')[0]}; it takes one`)
  for (const [pair, n] of perPair) if (n > 1) say(`${n} links of one role on one port: ${pair}`)
  const graph: { from: Endpoint; to: Endpoint }[] = []
  for (const l of links) {
    if (makesLoop(graph, l.from, l.to)) say(`links[${l.id}] makes a loop`)
    graph.push(l)
  }

  // Refs: names unique; what each role holds.
  const names = new Map<string, string>()
  for (const [id, r] of entities(doc, 'refs')) {
    const name = `${r.key}_${r.variant}`
    if (names.has(name)) say(`refs[${id}]: the name @${name} is also refs[${names.get(name)}]`)
    names.set(name, id)
    const payload = ROLE_TABLE[r.role as string]?.payload
    const needs: Record<string, string> = { image: 'asset', swatches: 'swatches', font: 'font', rule: 'rule', document: 'document_id' }
    if (payload && r[needs[payload]] === undefined) say(`refs[${id}]: a ${r.role} ref holds ${needs[payload]}`)
    if (r.document_id !== undefined && !get(doc, 'documents', r.document_id)) say(`refs[${id}]: its document is not in the document`)
  }

  // Beats inside their shots; a tied line's moment is a moment in the same shot.
  for (const [id, b] of entities(doc, 'beats')) {
    const shot = get(doc, 'shots', b.shot_id)
    if (!shot) {
      say(`beats[${id}]: its shot ${String(b.shot_id)} is not in the document`)
      continue
    }
    if ((b.at_s as number) > (shot.duration_s as number)) say(`beats[${id}] at ${b.at_s} s is past the end of its ${shot.duration_s} s shot`)
    if (b.moment_id !== undefined) {
      const m = get(doc, 'beats', b.moment_id)
      if (!m || m.kind !== 'moment' || m.shot_id !== b.shot_id) say(`beats[${id}]: moment_id is not a moment in the same shot`)
    }
  }

  // Shots in their storyboards; frames and picks that exist.
  for (const [id, s] of entities(doc, 'shots')) {
    if (!get(doc, 'storyboards', s.storyboard_id)) say(`shots[${id}]: its storyboard is not in the document`)
    if (s.scene_id !== undefined && !get(doc, 'scenes', s.scene_id)) say(`shots[${id}]: its scene is not in the document`)
    const pick = s.pick as { current: string; alternates?: string[] } | undefined
    if (pick) for (const f of [pick.current, ...(pick.alternates ?? [])]) if (!get(doc, 'frames', f)) say(`shots[${id}].pick names frame ${f}, which is not in the document`)
  }

  // Note windows: 2 s or more, inside the shot.
  for (const [id, r] of entities(doc, 'reviews')) {
    if (!r.window) continue
    const shot = get(doc, 'shots', r.shot_id)
    const why = windowProblem(r.window as { from_s: number; to_s: number }, shot ? (shot.duration_s as number) : Infinity)
    if (why) say(`reviews[${id}]: ${why}`)
  }

  // A set's references resolve (features/set-contracts.clan; check.py set_rules says the same): every ref_ an item
  // names is in refs, every camera rides an item of the set, and every view is a camera's and its still is in refs.
  for (const [sid, st] of entities(doc, 'sets')) {
    const items = (st.items ?? {}) as Record<string, unknown>
    for (const [iid, item] of Object.entries(items)) {
      for (const v of strings(item)) if (REF_ID.test(v) && !get(doc, 'refs', v)) say(`sets[${sid}].items[${iid}]: its picture ${v} is not in refs`)
    }
    const cameras = (st.cameras ?? {}) as Record<string, { attach?: unknown }>
    for (const [cid, cam] of Object.entries(cameras)) {
      const on = typeof cam?.attach === 'string' ? cam.attach.split('.')[0] : undefined
      if (on !== undefined && !(on in items)) say(`sets[${sid}].cameras[${cid}]: it rides ${String(cam.attach)}, and no item of the set is ${on}`)
    }
    for (const [cid, view] of Object.entries((st.views ?? {}) as Record<string, { ref?: unknown }>)) {
      if (!(cid in cameras)) say(`sets[${sid}].views[${cid}]: no camera of the set is ${cid}`)
      if (!get(doc, 'refs', view?.ref)) say(`sets[${sid}].views[${cid}]: its still ${String(view?.ref)} is not in refs`)
    }
  }

  // Sizes belong to a set.
  for (const [id, s] of entities(doc, 'sizes')) if (!get(doc, 'format_sets', s.set_id)) say(`sizes[${id}]: its format set ${String(s.set_id)} is not in the document (an orphan size)`)

  // Layers belong to a stack, and every stack an owner names is there (features/delayering.clan).
  for (const [id, l] of entities(doc, 'stack_layers')) if (!get(doc, 'layer_stacks', l.stack_id)) say(`stack_layers[${id}]: its stack ${String(l.stack_id)} is not in the document`)
  for (const [id, f] of entities(doc, 'frames')) if (f.stack_id !== undefined && !get(doc, 'layer_stacks', f.stack_id)) say(`frames[${id}]: its stack ${String(f.stack_id)} is not in the document`)
  for (const [id, f] of entities(doc, 'format_sets')) {
    const sid = (f.master as { stack_id?: string } | undefined)?.stack_id
    if (sid !== undefined && !get(doc, 'layer_stacks', sid)) say(`format_sets[${id}].master: its stack ${sid} is not in the document`)
  }
  for (const [id, z] of entities(doc, 'sizes')) {
    const sid = (z.placed as { stack_id?: string } | undefined)?.stack_id
    if (sid !== undefined && !get(doc, 'layer_stacks', sid)) say(`sizes[${id}].placed: its stack ${sid} is not in the document`)
  }

  // Sound (features/audio-studio.clan): a cue plays in a film or radio ad that is there, in a voice that is there, one of its
  // own takes or an Audio file; a film's cue has its time; a take has its cue.
  for (const [id, c] of entities(doc, 'audio_cues')) {
    const owner = c.owner as { kind: string; id: string }
    if (!get(doc, ENDPOINT_MAP[owner.kind] ?? '', owner.id)) say(`audio_cues[${id}]: its ${owner.kind} ${owner.id} is not in the document`)
    if (owner.kind === 'video' && c.at_s === undefined) say(`audio_cues[${id}]: a film's cue has a time (at_s)`)
    if (c.voice_id !== undefined && !get(doc, 'voices', c.voice_id)) say(`audio_cues[${id}]: its voice ${String(c.voice_id)} is not in the document`)
    if (c.script_id !== undefined && !get(doc, 'scripts', c.script_id)) say(`audio_cues[${id}]: its script ${String(c.script_id)} is not in the document`)
    if (c.pick !== undefined && get(doc, 'audio_takes', c.pick)?.cue_id !== id) say(`audio_cues[${id}].pick names ${String(c.pick)}, which is not one of its takes`)
    if (c.media_id !== undefined && get(doc, 'media', c.media_id)?.kind !== 'audio') say(`audio_cues[${id}]: its file ${String(c.media_id)} is not an audio file in the document`)
  }
  for (const [id, t] of entities(doc, 'audio_takes')) if (!get(doc, 'audio_cues', t.cue_id)) say(`audio_takes[${id}]: its cue ${String(t.cue_id)} is not in the document`)

  // Asks: keyed by their question, with their job.
  for (const [id, a] of entities(doc, 'asks')) {
    const q = a.question as { id?: string } | undefined
    if (q?.id !== id) say(`asks[${id}]: its question's id is not its key`)
    if (a.job_id !== undefined && !get(doc, 'jobs', a.job_id)) say(`asks[${id}]: its job ${String(a.job_id)} is not in the document`)
  }

  // One owner per span of text: a planned shot's action is no longer in its scene.
  for (const [id, s] of entities(doc, 'shots')) {
    const action = typeof s.action === 'string' ? s.action.trim() : ''
    const scene = get(doc, 'scenes', s.scene_id)
    if (action.length >= 12 && typeof scene?.text === 'string' && scene.text.includes(action)) {
      say(`shots[${id}]: its action is still in scenes[${scene.id}]: text has one owner`)
    }
  }
  return p
}

const REF_ID = /^ref_[0-9A-HJKMNP-TV-Z]{26}$/

/** Every string inside a value, however deep (a set item's pictures sit in its art slots and tiles). */
function* strings(v: unknown): Generator<string> {
  if (typeof v === 'string') yield v
  else if (Array.isArray(v)) for (const x of v) yield* strings(x)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) yield* strings(x)
}
