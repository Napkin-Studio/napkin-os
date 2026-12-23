// The leaf rules (contracts/collab.md §7) and addresses (§9).
import type { EntityName } from './types'

/** Fields live text owns: only checkpoint() writes them. */
export const TEXT_OWNED: Partial<Record<EntityName, readonly string[]>> = {
  shots: ['prose', 'action', 'direction', 'refs', 'text_problem', 'last_writer'],
  scenes: ['prose', 'text', 'last_writer'],
  beats: ['prose', 'text', 'last_writer'],
  reviews: ['prose', 'text', 'last_writer'],
}

const CAMERA_PARTS = ['size', 'angle', 'movement', 'movement_speed', 'lens_mm', 'macro']
const PICK_PARTS = ['current', 'alternates']
// A film's mix (features/audio-studio.clan), part by part down to one bus's level.
const MIX_PARTS = ['target', 'music_under_db', 'effects_under_db']
const MIX_BUSES = ['native', 'voice', 'effects', 'music']
const MIX_BUS_PARTS = ['gain_db', 'muted']
/** The fields written part by part, for a map: an audio cue's pick is one take id, set whole. */
export function isComposite(entity: string, field: string): boolean {
  if (field === 'camera') return true
  if (field === 'pick') return entity !== 'audio_cues'
  return entity === 'videos' && (field === 'timeline' || field === 'mix')
}
// A timeline item's leaves (features/make-and-edit.clan): source and follows also by part (a trim writes
// source/in_s, a swap source/generation_id); transition_in is set whole, like seam was.
const TIMELINE_ITEM_FIELDS = ['track', 'start_s', 'source', 'follows', 'fade_in_s', 'fade_out_s', 'transition_in', 'speed', 'hold_s', 'opacity',
  'words', 'style', 'from_s', 'to_s']
const SOURCE_PARTS = ['generation_id', 'asset', 'in_s', 'out_s']
const FOLLOWS_PARTS = ['box_id', 'shot_id']
const NEVER = ['id', 'v', 'field_v']
const ID_RE = /^[a-z]+_[0-9A-HJKMNP-TV-Z]{26}$/

/** Why `path` is not a leaf of an entity in `entity`, or null when it is one. */
export function leafProblem(entity: EntityName, path: string): string | null {
  const s = path.split('/')
  if (s.some((x) => !x)) return `${path} has an empty part`
  if (NEVER.includes(s[0])) return `${s[0]} is the bus's, never a patch's`
  if (entity === 'project' || entity === 'assets') return s.length === 1 ? null : `${entity} fields are set whole`
  if (s.length === 1) {
    // A video's timeline is a map of items, set by part; a size's edl (a cutdown's windows, an array) is set whole.
    if (isComposite(entity, s[0])) return `${s[0]} has parts: set ${s[0]}/<part>`
    return null
  }
  if (s[0] === 'camera') return s.length === 2 && CAMERA_PARTS.includes(s[1]) ? null : `camera's parts are ${CAMERA_PARTS.join(', ')}`
  if (s[0] === 'pick' && isComposite(entity, 'pick')) return s.length === 2 && PICK_PARTS.includes(s[1]) ? null : 'pick has current and alternates'
  if (s[0] === 'timeline' && entity === 'videos') {
    if (!ID_RE.test(s[1])) return 'a timeline item is named by its id'
    if (s.length === 2) return null
    if (s.length === 3 && TIMELINE_ITEM_FIELDS.includes(s[2])) return null
    if (s.length === 4 && s[2] === 'source' && SOURCE_PARTS.includes(s[3])) return null
    if (s.length === 4 && s[2] === 'follows' && FOLLOWS_PARTS.includes(s[3])) return null
    return `timeline/<item> has ${TIMELINE_ITEM_FIELDS.join(', ')}, source/${SOURCE_PARTS.join('|')} and follows/${FOLLOWS_PARTS.join('|')}`
  }
  if (s[0] === 'mix' && entity === 'videos') {
    if (s.length === 2 && MIX_PARTS.includes(s[1])) return null
    if (s.length === 4 && s[1] === 'buses' && MIX_BUSES.includes(s[2]) && MIX_BUS_PARTS.includes(s[3])) return null
    return `mix has ${MIX_PARTS.join(', ')} and buses/${MIX_BUSES.join('|')}/${MIX_BUS_PARTS.join('|')}`
  }
  return `${s[0]} is set whole`
}

/** Whether `path` writes a field live text owns. */
export function textOwned(entity: EntityName, path: string): boolean {
  return (TEXT_OWNED[entity] ?? []).includes(path.split('/')[0])
}

/** <doc>#map[id] */
export function entityAddress(docId: string, entity: EntityName, id: string): string {
  return entity === 'project' ? `${docId}#project` : `${docId}#${entity}[${id}]`
}

/** <doc>#map[id].field.part, nested map keys as [key]: shots[shot_X].camera.size, videos[v].timeline[i].source.in_s */
export function leafAddress(docId: string, entity: EntityName, id: string, path: string): string {
  let out = entityAddress(docId, entity, id)
  const s = path.split('/')
  s.forEach((seg, i) => {
    out += ID_RE.test(seg) || (i > 0 && s[i - 1] === 'timeline') ? `[${seg}]` : `.${seg}`
  })
  return out
}

/** Read the value at a '/' path inside an object. */
export function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj
  for (const seg of path.split('/')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

/** Write (or with undefined/null, remove) the value at a '/' path, making objects on the way. */
export function writePath(obj: Record<string, unknown>, path: string, value: unknown) {
  const s = path.split('/')
  const last = s[s.length - 1]
  if (value === null || value === undefined) {
    // Remove the leaf, then any object it leaves empty (pick/current alone leaves no pick).
    const trail: Record<string, unknown>[] = [obj]
    for (const seg of s.slice(0, -1)) {
      const next = trail[trail.length - 1][seg]
      if (next === null || typeof next !== 'object' || Array.isArray(next)) return
      trail.push(next as Record<string, unknown>)
    }
    delete trail[trail.length - 1][last]
    for (let i = trail.length - 1; i > 0; i--) {
      // Only a composite left empty goes (pick/current alone leaves no pick, a mix its last part no mix); a nested map
      // (timeline) stays, even empty.
      if (Object.keys(trail[i]).length || (s[0] !== 'pick' && s[0] !== 'mix')) break
      delete trail[i - 1][s[i - 1]]
    }
    return
  }
  let cur = obj
  for (const seg of s.slice(0, -1)) {
    const next = cur[seg]
    if (next === null || typeof next !== 'object' || Array.isArray(next)) cur[seg] = {}
    cur = cur[seg] as Record<string, unknown>
  }
  cur[last] = structuredClone(value)
}

/** The newest field_v of `path`, counting the leaves above and below it (camera/size
 * conflicts with a newer camera, and timeline/X with a newer timeline/X/source/in_s). */
export function newestFieldV(fieldV: Record<string, number>, path: string): number {
  let n = 0
  for (const [k, v] of Object.entries(fieldV)) {
    if (k === path || k.startsWith(`${path}/`) || path.startsWith(`${k}/`)) n = Math.max(n, v)
  }
  return n
}
