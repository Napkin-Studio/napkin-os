// Deleting things from the document (contract 3: id-keyed maps).
//
// A delete is only a change of data: entities leave their maps, what points at
// them is cleared or moved on (a shot's frame pick, the cut's clips of a take, links,
// notes, out-of-date marks), and the chain gets one decision ("delete frame
// frame_… (shot 2, v1)"). A person's delete is one undo step of LocalUndo's
// (the deleting write itself, through updateDoc): Undo in the top bar puts it
// back. The canvas's deletes are not the person's undo steps (Excalidraw's
// Ctrl+Z brings the element back), so those come back with restoreTo.
// Bytes are never touched: the assets map and the blob stores keep every
// picture and clip until Clean up (doc/gc.ts).

import { newUlidId } from '../../../clan-store/src'
import type { AudioCueKind, AudioOwner, Generation, MapName, ProductionDocument, StaleMark, Target } from '../contracts/types'
import { audioCuesOf, audioTakesOf, cuesOfVoice, framesOf, refsList, shotName, takeNumber, takesOf } from '../model/selectors'
import { repackByShots, shotSlot } from './cutWrites'
import { describeRemoval } from './describe'
import { systemUpdate, updateDoc } from './store'
import type { DocumentStore } from './types'

type Doc = ProductionDocument
type Entity = { id: string } & Record<string, unknown>
export type RemovalKind = 'gen' | 'shot' | 'frame' | 'generation' | 'note' | 'ref' | 'sketch' | 'scene' | 'beat' | 'text' | 'brief' | 'brand_clan' | 'media' | 'radio' | 'cue' | 'audio_take' | 'voice' | NodeRemovalKind
/** The document's nodes on the canvas (features/canvas-edit-tools.clan). */
export type NodeRemovalKind = 'script' | 'storyboard' | 'video'

export interface Removal {
  kind: RemovalKind
  id: string
  /** The chain's words for the thing: "frame frame_… (shot 2, v1)". */
  what: string
  /** More words for the rationale ("with 2 frames and 1 clip"). */
  note?: string
  /** Ids for the rationale, so History finds the decision from the item. */
  ids: string[]
  /** Entities taken out, by map, as they were. */
  removed: { map: MapName; value: Entity }[]
  /** Entities changed on the way (a pick moved, a parent re-pointed), as they were. */
  modified: { map: MapName; before: Entity }[]
}

function blank(kind: RemovalKind, id: string, what: string): Removal {
  return { kind, id, what, ids: [], removed: [], modified: [] }
}

const mapOf = (d: Doc, map: MapName) => d[map] as unknown as Record<string, Entity>

/** Take the entity `id` out of `map`, remembering it. */
function takeOut(d: Doc, r: Removal, map: MapName, id: string) {
  const m = mapOf(d, map)
  if (!m?.[id]) return
  r.removed.push({ map, value: structuredClone(m[id]) })
  delete m[id]
}

/** Change an entity in place, remembering how it was (once). */
function modify<T extends { id: string }>(r: Removal, map: MapName, item: T, fn: (x: T) => void) {
  if (!r.modified.some((m) => m.map === map && m.before.id === item.id) && !r.removed.some((m) => m.map === map && m.value.id === item.id)) {
    r.modified.push({ map, before: structuredClone(item) as unknown as Entity })
  }
  fn(item)
}

const isTarget = (t: { kind: string; id: string } | undefined, kinds: string[], ids: Set<string>) => !!t && kinds.includes(t.kind) && ids.has(t.id)

/** Everything about things that are going: notes on them, out-of-date marks, links, checks, suggestions. */
function takeOutAbout(d: Doc, r: Removal, kind: Target['kind'], ids: Set<string>) {
  if (!ids.size) return
  const kinds = [kind]
  for (const x of Object.values(d.reviews)) if (isTarget(x.target, kinds, ids) || (kind === 'shot' && x.shot_id && ids.has(x.shot_id))) takeOut(d, r, 'reviews', x.id)
  for (const x of Object.values(d.stale)) if (isTarget(x.target, kinds, ids) || isTarget(x.caused_by, kinds, ids)) takeOut(d, r, 'stale', x.id)
  for (const x of Object.values(d.links)) if (isTarget(x.from, kinds, ids) || isTarget(x.to, kinds, ids)) takeOut(d, r, 'links', x.id)
  for (const x of Object.values(d.checks)) if (isTarget(x.target, kinds, ids)) takeOut(d, r, 'checks', x.id)
  for (const x of Object.values(d.suggestions)) if (isTarget(x.target, kinds, ids)) takeOut(d, r, 'suggestions', x.id)
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Whether anything but `exceptFrame` still names the stack: the Art Director's master (format_set.master.stack_id),
 *  a relaid size (Size.placed) or another frame version. */
function stackInUse(d: Doc, stackId: string, exceptFrame: string): boolean {
  return Object.values(d.format_sets).some((f) => f.master.stack_id === stackId)
    || Object.values(d.sizes).some((z) => z.placed?.stack_id === stackId)
    || Object.values(d.frames).some((f) => f.id !== exceptFrame && f.stack_id === stackId)
}

/** A frame's layers go with it (features/delayering.clan): its stack and every layer of it, unless something else still
 *  reads that stack. Pixels stay until Clean up (gc.ts), as every picture's do. */
function takeFrameStackOut(d: Doc, r: Removal, frameId: string) {
  const stackId = d.frames[frameId]?.stack_id
  if (!stackId || !d.layer_stacks?.[stackId] || stackInUse(d, stackId, frameId)) return
  for (const l of Object.values(d.stack_layers ?? {})) if (l.stack_id === stackId) takeOut(d, r, 'stack_layers', l.id)
  takeOut(d, r, 'layer_stacks', stackId)
}

/** A shot, with its frames, clips, beats, its place in the cut, and the notes and marks on them. The
 *  shots after it are numbered by rank, so nothing renumbers. */
export function removeShot(d: Doc, shotId: string): Removal {
  if (!d.shots[shotId]) throw new Error('That shot is already gone.')
  const r = blank('shot', shotId, shotName(d, shotId))
  const { frames, takes } = takeShotOut(d, r, shotId)
  r.note = `with ${plural(frames.length, 'frame')} and ${plural(takes.length, 'clip')}`
  r.ids = [shotId, ...frames, ...takes]
  return r
}

/** Everything removeShot takes, into `r`; the shot's frame and clip ids. */
function takeShotOut(d: Doc, r: Removal, shotId: string): { frames: string[]; takes: string[] } {
  const frameIds = new Set(framesOf(d, shotId).map((f) => f.id))
  // Its own takes go; a take of a box made with other shots stays, without this shot.
  const shared = Object.values(d.generations).filter((g) => g.shot_ids.includes(shotId) && g.shot_ids.length > 1)
  const takeIds = new Set(Object.values(d.generations).filter((g) => g.shot_ids.length === 1 && g.shot_ids[0] === shotId).map((g) => g.id))
  const beatIds = new Set(Object.values(d.beats).filter((b) => b.shot_id === shotId).map((b) => b.id))
  takeOut(d, r, 'shots', shotId)
  for (const id of frameIds) {
    takeFrameStackOut(d, r, id)
    takeOut(d, r, 'frames', id)
  }
  for (const id of takeIds) takeGenerationOut(d, r, id)
  for (const g of shared) {
    modify(r, 'generations', g, (x) => {
      x.shot_ids = x.shot_ids.filter((id) => id !== shotId)
      if (x.segments) x.segments = x.segments.filter((seg) => seg.shot_id !== shotId)
    })
  }
  for (const id of beatIds) takeOut(d, r, 'beats', id)
  for (const v of Object.values(d.videos)) {
    const items = Object.entries(v.timeline).filter(([, item]) => item.follows?.shot_id === shotId || (!!item.source?.generation_id && takeIds.has(item.source.generation_id)))
    if (items.length) modify(r, 'videos', v, (x) => { for (const [itemId] of items) delete x.timeline[itemId] })
  }
  takeOutAbout(d, r, 'shot', new Set([shotId]))
  takeOutAbout(d, r, 'frame', frameIds)
  takeOutAbout(d, r, 'generation', takeIds)
  takeOutAbout(d, r, 'beat', beatIds)
  return { frames: [...frameIds], takes: [...takeIds] }
}

/** A generation out of its map; what was made from it now comes from its parent (a change of nothing left is
 *  a first take). */
function takeGenerationOut(d: Doc, r: Removal, genId: string) {
  const gone = d.generations[genId]
  takeOut(d, r, 'generations', genId)
  for (const x of Object.values(d.generations)) {
    if (x.parent_id !== genId) continue
    modify(r, 'generations', x, (y) => {
      if (gone?.parent_id && d.generations[gone.parent_id]) y.parent_id = gone.parent_id
      else {
        delete y.parent_id
        if (y.kind === 'change' || y.kind === 'patch' || y.kind === 'feel' || y.kind === 'extend') y.kind = 'clip'
      }
    })
  }
}

const BEAT_WORD: Record<string, string> = { moment: 'moment', line: 'line', vo: 'voice-over line', music: 'music cue', sound: 'sound', camera: 'camera beat' }

/** One beat of a shot (a line, a moment, a VO, a cue), with the suggestions and marks on it. A line tied
 *  to a moment that goes stays, untied. */
export function removeBeat(d: Doc, beatId: string): Removal {
  const beat = d.beats[beatId]
  if (!beat) throw new Error('That line is already gone.')
  const r = blank('beat', beatId, `${BEAT_WORD[beat.kind] ?? beat.kind} in ${shotName(d, beat.shot_id)}`)
  takeOut(d, r, 'beats', beatId)
  for (const b of Object.values(d.beats)) if (b.moment_id === beatId) modify(r, 'beats', b, (x) => { delete x.moment_id })
  takeOutAbout(d, r, 'beat', new Set([beatId]))
  const words = (beat.text ?? '').replace(/\s+/g, ' ').trim()
  if (words) r.note = `"${words.length > 120 ? `${words.slice(0, 119)}…` : words}"`
  r.ids = [beat.shot_id, beatId]
  return r
}

/** What deleting a scene takes with it: its shots, and their frames and clips. */
export function sceneContents(d: Doc, sceneId: string): { shots: string[]; frames: number; clips: number } {
  const shots = Object.values(d.shots).filter((s) => s.scene_id === sceneId).map((s) => s.id)
  return { shots, frames: shots.reduce((n, id) => n + framesOf(d, id).length, 0), clips: shots.reduce((n, id) => n + takesOf(d, id).length, 0) }
}

/** A scene: its heading and words, and the shots planned from it with everything removeShot takes. */
export function removeScene(d: Doc, sceneId: string): Removal {
  const scene = d.scenes[sceneId]
  if (!scene) throw new Error('That scene is already gone.')
  const r = blank('scene', sceneId, `scene ${scene.heading.trim() || sceneId}`)
  const { shots } = sceneContents(d, sceneId)
  const frames: string[] = []
  const takes: string[] = []
  takeOut(d, r, 'scenes', sceneId)
  for (const id of shots) {
    const got = takeShotOut(d, r, id)
    frames.push(...got.frames)
    takes.push(...got.takes)
  }
  takeOutAbout(d, r, 'scene', new Set([sceneId]))
  if (shots.length) r.note = `with ${plural(shots.length, 'shot')}, ${plural(frames.length, 'frame')} and ${plural(takes.length, 'clip')}`
  r.ids = [sceneId, ...shots, ...frames, ...takes]
  return r
}

/** The inline confirm when a scene goes with shots in it; null when it can go at once (Undo brings it back). */
export function sceneDeleteText(n: number, c: { shots: string[]; frames: number; clips: number }): string | null {
  if (!c.shots.length) return null
  const made = [c.frames && plural(c.frames, 'frame'), c.clips && plural(c.clips, 'clip')].filter(Boolean)
  return `Delete scene ${n} and its ${plural(c.shots.length, 'shot')}${made.length ? `, with ${made.join(' and ')}` : ''}?`
}

/** Versions made from `goneId` now come from its parent. */
function reparent(d: Doc, r: Removal, map: 'frames', goneId: string, parent: string | undefined) {
  for (const x of Object.values(mapOf(d, map)) as unknown as { id: string; parent_id?: string }[]) {
    if (x.parent_id === goneId) modify(r, map, x, (y) => { if (parent) y.parent_id = parent; else delete y.parent_id })
  }
}

/** One frame version. If it was the shot's frame, the pick moves to the version it came from (or the newest
 *  left); the last one may go too: the shot then has no pick, and "Update what follows" draws it again. */
export function removeFrame(d: Doc, frameId: string): Removal {
  const frame = d.frames[frameId]
  if (!frame) throw new Error('That frame is already gone.')
  const shot = frame.shot_id ? d.shots[frame.shot_id] : undefined
  const r = blank('frame', frameId, `frame ${frameId} (${shotName(d, frame.shot_id)}, v${frame.version})`)
  takeFrameStackOut(d, r, frameId)
  takeOut(d, r, 'frames', frameId)
  reparent(d, r, 'frames', frameId, frame.parent_id)
  const wasCurrent = shot?.pick?.current === frameId
  if (shot?.pick && (wasCurrent || shot.pick.alternates?.includes(frameId))) {
    modify(r, 'shots', shot, (s) => {
      const alternates = (s.pick!.alternates ?? []).filter((x) => x !== frameId)
      if (!wasCurrent) {
        s.pick = { ...s.pick!, alternates }
        return
      }
      const left = framesOf(d, s.id)
      const next = (frame.parent_id && d.frames[frame.parent_id]) || left.at(-1)
      if (next) s.pick = { current: next.id, alternates: alternates.filter((x) => x !== next.id) }
      else delete s.pick
    })
  }
  takeOutAbout(d, r, 'frame', new Set([frameId]))
  r.ids = [frame.shot_id, frameId, frame.job_id].filter((x): x is string => !!x)
  return r
}

/** One take (a generation), with the notes on it. A clip in a cut that played it moves to the take it came from
 *  (or the newest take of its shot left), keeping its place, fades and transition; with none left the clip goes. */
export function removeTake(d: Doc, genId: string): Removal {
  const g = d.generations[genId]
  if (!g) throw new Error('That clip is already gone.')
  const first = g.shot_ids[0]
  const r = blank('generation', genId, `clip ${genId} (${first ? `${shotName(d, first)}, v${takeNumber(d, genId, first)}` : 'not in a box'})`)
  takeGenerationOut(d, r, genId)
  for (const v of Object.values(d.videos)) {
    const items = Object.entries(v.timeline).filter(([, it]) => it.source?.generation_id === genId)
    if (!items.length) continue
    modify(r, 'videos', v, (x) => {
      for (const [itemId, it] of items) {
        const shotId = it.follows?.shot_id
        const next: Generation | undefined = (g.parent_id && d.generations[g.parent_id]) || (shotId ? takesOf(d, shotId).filter((t) => t.id !== genId).at(-1) : undefined)
        const shot = shotId ? d.shots[shotId] : undefined
        if (!next || !shotId || !shot) { delete x.timeline[itemId]; continue }
        const slot = shotSlot(next, shotId, shot.duration_s)
        const item = x.timeline[itemId]
        item.source = { generation_id: next.id, in_s: slot.in_s, out_s: slot.out_s }
        if (slot.hold_s) item.hold_s = slot.hold_s
        else delete item.hold_s
        if (slot.speed) item.speed = slot.speed
        else delete item.speed
      }
      repackByShots(d, x.id)
    })
  }
  takeOutAbout(d, r, 'generation', new Set([genId]))
  r.ids = [...g.shot_ids, genId, ...(g.job_id ? [g.job_id] : [])]
  return r
}

function fmtTime(s: number): string {
  const m = Math.floor(s / 60)
  const sec = s - m * 60
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`
}

/** A note (and with it, its timeline marker). */
export function removeNote(d: Doc, reviewId: string): Removal {
  const note = d.reviews[reviewId]
  if (!note) throw new Error('That note is already gone.')
  const shotId = note.shot_id
    ?? (note.target.kind === 'generation' ? d.generations[note.target.id]?.shot_ids[0] : note.target.kind === 'frame' ? d.frames[note.target.id]?.shot_id : undefined)
  const where = shotId && d.shots[shotId] ? ` (${shotName(d, shotId)})` : ''
  const r = blank('note', reviewId, `note at ${fmtTime(note.at_s ?? 0)}${where}`)
  takeOut(d, r, 'reviews', reviewId)
  const c = (note.text ?? '').replace(/\s+/g, ' ').trim()
  if (c) r.note = `"${c.length > 120 ? `${c.slice(0, 119)}…` : c}"`
  r.ids = [note.target.id, reviewId]
  return r
}

/** A name (key_variant): the picture stays in the project until Clean up finds nothing using it. Its links,
 *  the notes on it and the marks it caused go with it. */
export function removeRef(d: Doc, refId: string): Removal {
  const ref = d.refs[refId]
  if (!ref) throw new Error('That name is already gone.')
  const r = blank('ref', refId, `the name @${ref.key}_${ref.variant}`)
  takeOut(d, r, 'refs', refId)
  takeOutAbout(d, r, 'ref', new Set([refId]))
  r.ids = [refId]
  return r
}

/** The frames made from a sketch area. */
export function framesFromSketch(d: Doc, sketchId: string) {
  return Object.values(d.frames).filter((f) => f.sketch_id === sketchId)
}

/** The inline confirm when a sketch area goes: what it made stays (features/frame-aspect.clan). */
export function sketchDeleteText(frames: number): string {
  if (!frames) return 'Delete this sketch area?'
  return `Delete this sketch area? The ${frames === 1 ? 'frame' : `${frames} frames`} made from it ${frames === 1 ? 'stays' : 'stay'}.`
}

/** A sketch area left the canvas: its sketches[id] row goes, and the frames made from it stay without
 *  their sketch_id (v3 has no deleted sketch). Its links and the notes, marks and asks on it go too. */
export function removeSketch(d: Doc, sketchId: string): Removal {
  const sketch = d.sketches[sketchId]
  const frames = framesFromSketch(d, sketchId)
  const r = blank('sketch', sketchId, `sketch area ${sketchId}`)
  takeOut(d, r, 'sketches', sketchId)
  for (const f of frames) modify(r, 'frames', f, (x) => { delete x.sketch_id })
  takeOutAbout(d, r, 'sketch', new Set([sketchId]))
  for (const a of Object.values(d.asks)) if (a.node.kind === 'sketch' && a.node.id === sketchId) takeOut(d, r, 'asks', a.id)
  if (frames.length) r.note = `the ${plural(frames.length, 'frame')} made from it stay`
  else if (!sketch) r.note = 'it had no row'
  r.ids = [sketchId, ...frames.map((f) => f.id)]
  return r
}

/** A text left the canvas (features/canvas-text.clan): its texts[id] row goes, with its links. */
export function removeText(d: Doc, textId: string): Removal {
  const r = blank('text', textId, `text ${textId}`)
  if (!d.texts?.[textId]) return r
  takeOut(d, r, 'texts', textId)
  for (const x of Object.values(d.links)) if ((x.from.kind === 'text' && x.from.id === textId) || (x.to.kind === 'text' && x.to.id === textId)) takeOut(d, r, 'links', x.id)
  r.ids = [textId]
  return r
}

/** A Brand Clan node left the canvas (Brand Clan phase 2): its brand_clans[id] copy goes, with its links. The Brand Clan
 *  itself, in the client window, is untouched. */
export function removeBrandClan(d: Doc, id: string): Removal {
  const r = blank('brand_clan', id, `Brand Clan ${id}`)
  if (!d.brand_clans?.[id]) return r
  takeOut(d, r, 'brand_clans', id)
  for (const x of Object.values(d.links)) if ((x.from.kind === 'brand_clan' && x.from.id === id) || (x.to.kind === 'brand_clan' && x.to.id === id)) takeOut(d, r, 'links', x.id)
  r.ids = [id]
  return r
}

/** A Brief node left the canvas (features/brief-node.clan): its briefs[id] copy goes, with its links and the
 *  out-of-date marks and Review flags it caused. The brief itself, in Brief Maker, is untouched. */
export function removeBrief(d: Doc, briefId: string): Removal {
  const r = blank('brief', briefId, `brief ${briefId}`)
  if (!d.briefs?.[briefId]) return r
  takeOut(d, r, 'briefs', briefId)
  for (const x of Object.values(d.links)) if ((x.from.kind === 'brief' && x.from.id === briefId) || (x.to.kind === 'brief' && x.to.id === briefId)) takeOut(d, r, 'links', x.id)
  for (const m of Object.values(d.stale)) if (m.caused_by.kind === 'brief' && m.caused_by.id === briefId) takeOut(d, r, 'stale', m.id)
  for (const c of Object.values(d.checks)) if (c.brief_id === briefId) takeOut(d, r, 'checks', c.id)
  r.ids = [briefId]
  return r
}

/** A Video or Audio file node left the canvas (features/pt-media-inputs.clan): its media row goes with its links, and a
 *  cue that played it plays its own take again; its bytes stay until Clean up (undo brings both back). Jobs that read it stay on record. */
export function removeMedia(d: Doc, mediaId: string): Removal {
  const m = d.media?.[mediaId]
  const r = blank('media', mediaId, `media file ${m?.file_name ?? mediaId}`)
  if (!m) return r
  takeOut(d, r, 'media', mediaId)
  for (const x of Object.values(d.links)) if ((x.from.kind === 'media' && x.from.id === mediaId) || (x.to.kind === 'media' && x.to.id === mediaId)) takeOut(d, r, 'links', x.id)
  for (const c of Object.values(d.audio_cues ?? {})) if (c.media_id === mediaId) modify(r, 'audio_cues', c, (x) => { delete x.media_id })
  r.ids = [mediaId]
  return r
}

// ── sound (features/audio-studio.clan) ──────────────────────────────────────

const CUE_WORD: Record<AudioCueKind, string> = { line: 'line', sfx: 'sound effect', ambience: 'ambience', music: 'music', pause: 'pause' }

/** The cues of a film or radio ad that is going, with their takes, into `r`; how many cues. */
function takeCuesOut(d: Doc, r: Removal, owner: AudioOwner): number {
  const cues = audioCuesOf(d, owner)
  for (const c of cues) takeCueOut(d, r, c.id)
  return cues.length
}

/** A cue and every take of it. */
function takeCueOut(d: Doc, r: Removal, cueId: string) {
  for (const t of audioTakesOf(d, cueId)) takeOut(d, r, 'audio_takes', t.id)
  takeOut(d, r, 'audio_cues', cueId)
}

/** One sound of a film or radio ad (a line, an effect, music, a pause), with its takes. */
export function removeCue(d: Doc, cueId: string): Removal {
  const c = d.audio_cues?.[cueId]
  if (!c) throw new Error('That sound is already gone.')
  const r = blank('cue', cueId, `${CUE_WORD[c.kind]} ${cueId}`)
  const words = c.text.replace(/\s+/g, ' ').trim()
  if (words) r.note = `"${words.length > 120 ? `${words.slice(0, 119)}…` : words}"`
  const takes = audioTakesOf(d, cueId).map((t) => t.id)
  takeCueOut(d, r, cueId)
  r.ids = [c.owner.id, cueId, ...takes]
  return r
}

/** One take of a sound. If it was the one picked, the newest left is; with none left the cue has no sound yet. */
export function removeAudioTake(d: Doc, takeId: string): Removal {
  const t = d.audio_takes?.[takeId]
  if (!t) throw new Error('That take is already gone.')
  const r = blank('audio_take', takeId, `take ${takeId}`)
  takeOut(d, r, 'audio_takes', takeId)
  const cue = d.audio_cues?.[t.cue_id]
  if (cue?.pick === takeId) {
    const next = audioTakesOf(d, cue.id).at(-1)
    modify(r, 'audio_cues', cue, (x) => { if (next) x.pick = next.id; else delete x.pick })
  }
  r.ids = [t.cue_id, takeId]
  return r
}

/** A radio ad left the canvas: it goes with its sounds and their takes, its links, and the notes, marks and asks on it. */
export function removeRadio(d: Doc, radioId: string): Removal {
  const radio = d.radios?.[radioId]
  const r = blank('radio', radioId, `radio ad${radio?.title.trim() ? ` "${radio.title.trim()}"` : ''}`)
  if (!radio) return r
  const cues = takeCuesOut(d, r, { kind: 'radio', id: radioId })
  takeOut(d, r, 'radios', radioId)
  takeOutAbout(d, r, 'radio', new Set([radioId]))
  for (const a of Object.values(d.asks)) if (a.node.kind === 'radio' && a.node.id === radioId) takeOut(d, r, 'asks', a.id)
  if (cues) r.note = `with ${plural(cues, 'sound')}`
  r.ids = [radioId]
  return r
}

/** A voice of the cast. The lines it read keep their takes and wait for another voice. */
export function removeVoice(d: Doc, voiceId: string): Removal {
  const v = d.voices?.[voiceId]
  if (!v) throw new Error('That voice is already gone.')
  const r = blank('voice', voiceId, `the voice ${v.name}`)
  const lines = cuesOfVoice(d, voiceId)
  takeOut(d, r, 'voices', voiceId)
  for (const c of lines) modify(r, 'audio_cues', c, (x) => { delete x.voice_id })
  if (lines.length) r.note = `${plural(lines.length, 'line')} ${lines.length === 1 ? 'needs' : 'need'} another voice`
  r.ids = [voiceId, ...lines.map((c) => c.id)]
  return r
}

/** The inline confirm when a voice in use goes; null when no line has it, so it can go at once. */
export function voiceDeleteText(d: Doc, voiceId: string): string | null {
  const n = cuesOfVoice(d, voiceId).length
  return n ? `Delete this voice? ${plural(n, 'line')} will need another.` : null
}

/** Fold a sub-removal (a shot's) into `r`: what it took out, and what it changed the first time only. */
function absorb(r: Removal, sub: Removal) {
  r.removed.push(...sub.removed)
  for (const m of sub.modified) {
    const seen = r.modified.some((x) => x.map === m.map && x.before.id === m.before.id) || r.removed.some((x) => x.map === m.map && x.value.id === m.before.id)
    if (!seen) r.modified.push(m)
  }
}

/**
 * A Script, Storyboard or Film node left the canvas (features/canvas-edit-tools.clan; ui-behaviour
 * 3.3 Delete). The entity goes with what only it holds: a script's scenes (shots planned from them
 * keep their place, without the scene), a storyboard's shots with their frames, clips, beats and
 * place in the cut (as removeShot), a video's renders and its
 * sounds with their takes. Its links, the notes, marks, checks,
 * suggestions and asks on any of them go too. Jobs stay on record (what was made and paid for),
 * and no bytes are touched. Undone by the canvas's Ctrl+Z (restoreTo) or the inline Undo.
 */
/** removeNode for a storyboard: `lineScripts` (lineScriptsOf, read before its links went) go with it, as one step. */
export function removeNode(d: Doc, kind: NodeRemovalKind, nodeId: string, lineScripts: readonly string[] = []): Removal {
  const map = kind === 'script' ? 'scripts' : kind === 'storyboard' ? 'storyboards' : 'videos'
  const ent = mapOf(d, map)[nodeId] as (Entity & { title?: string }) | undefined
  if (!ent) throw new Error(`That ${kind} is already gone.`)
  const title = typeof ent.title === 'string' && ent.title.trim() ? ` "${ent.title.trim()}"` : ''
  const r = blank(kind, nodeId, `${kind}${title}`)
  const ids: string[] = [nodeId]
  const asksOn = (k: string, set: Set<string>) => {
    for (const a of Object.values(d.asks)) if (a.node.kind === k && set.has(a.node.id)) takeOut(d, r, 'asks', a.id)
  }
  takeOut(d, r, map, nodeId)
  if (kind === 'script') {
    const scenes = new Set(Object.values(d.scenes).filter((x) => x.script_id === nodeId).map((x) => x.id))
    for (const sc of scenes) takeOut(d, r, 'scenes', sc)
    // The sounds made from it stay as they are, no longer following it.
    for (const c of Object.values(d.audio_cues ?? {})) if (c.script_id === nodeId) modify(r, 'audio_cues', c, (x) => { delete x.script_id })
    for (const sh of Object.values(d.shots)) if (sh.scene_id && scenes.has(sh.scene_id)) modify(r, 'shots', sh, (x) => { delete x.scene_id })
    takeOutAbout(d, r, 'scene', scenes)
    asksOn('scene', scenes)
    ids.push(...scenes)
    if (scenes.size) r.note = `with ${plural(scenes.size, 'scene')}`
  } else if (kind === 'storyboard') {
    const shots = Object.values(d.shots).filter((x) => x.storyboard_id === nodeId).map((x) => x.id)
    let frames = 0
    let clips = 0
    for (const sh of shots) {
      const sub = removeShot(d, sh)
      frames += sub.removed.filter((m) => m.map === 'frames').length
      clips += sub.removed.filter((m) => m.map === 'generations').length
      absorb(r, sub)
      ids.push(...sub.ids)
    }
    asksOn('shot', new Set(shots))
    if (shots.length) r.note = `with ${plural(shots.length, 'shot')}, ${plural(frames, 'frame')} and ${plural(clips, 'clip')}`
  } else {
    const renders = Object.values(d.renders).filter((x) => x.video_id === nodeId).map((x) => x.id)
    for (const id of renders) takeOut(d, r, 'renders', id)
    const cues = takeCuesOut(d, r, { kind: 'video', id: nodeId })
    for (const x of Object.values(d.reviews)) if (x.video_id === nodeId) takeOut(d, r, 'reviews', x.id)
    takeOutAbout(d, r, 'render', new Set(renders))
    ids.push(...renders)
    // Its own shot list (no node of its own, decided 2026-10-15) goes with it: the shots, frames and clips.
    let shots = 0
    for (const sb of Object.values(d.storyboards).filter((x) => x.implicit && x.video_id === nodeId)) {
      for (const sh of Object.values(d.shots).filter((x) => x.storyboard_id === sb.id)) {
        const sub = removeShot(d, sh.id)
        absorb(r, sub)
        ids.push(...sub.ids)
        shots++
      }
      takeOut(d, r, 'storyboards', sb.id)
      ids.push(sb.id)
    }
    const parts = [renders.length && plural(renders.length, 'render'), shots && plural(shots, 'shot'), cues && plural(cues, 'sound')].filter(Boolean)
    if (parts.length) r.note = `with ${parts.join(' and ').replace(/ and (?=.* and )/, ', ')}`
  }
  takeOutAbout(d, r, kind, new Set([nodeId]))
  asksOn(kind, new Set([nodeId]))
  // The Script made only to hold the line typed on this storyboard goes with it (UAT golden re-test round 2: left
  // behind, the main storyboard took it as its script).
  if (kind === 'storyboard') {
    for (const sid of lineScripts) {
      if (!d.scripts[sid]) continue
      const sub = removeNode(d, 'script', sid)
      absorb(r, sub)
      ids.push(...sub.ids)
    }
  }
  r.ids = ids
  return r
}

/** The frames and clips whose job took this picture in. */
function usersOf(d: Doc, asset: string): Target[] {
  const used = (jobId: string | undefined) => !!jobId && !!d.jobs[jobId]?.input_hashes?.includes(asset)
  return [
    ...Object.values(d.frames).filter((f) => used(f.job_id)).map((f) => ({ kind: 'frame' as const, id: f.id })),
    ...Object.values(d.generations).filter((g) => used(g.job_id)).map((g) => ({ kind: 'generation' as const, id: g.id })),
  ]
}

/**
 * A generated image left the canvas. Nothing about its job changes (the job is
 * the record of what was made and paid for), and a name on it stays: a named
 * image is a solid reference and lives on in References until Clean up finds
 * nothing using it. Excalidraw's Ctrl+Z brings the node back (restoreTo).
 */
export function removeGen(d: Doc, jobId: string): Removal {
  const r = blank('gen', jobId, `generated image ${jobId}`)
  const named = refsList(d).filter((x) => x.node === jobId)
  if (named.length) r.note = `its name ${named.map((x) => `@${x.key}_${x.variant}`).join(', ')} stays in References`
  r.ids = [jobId]
  return r
}

/** Frames and clips made from `asset` are out of date because `cause` changed: a ref now shows another image,
 *  or a canvas picture has a new version (features/edit-canvas-pictures.clan). Once each per cause. */
export function markStale(d: Doc, asset: string, cause: Target, reason: string, now = new Date().toISOString()): StaleMark[] {
  const added: StaleMark[] = []
  for (const target of usersOf(d, asset)) {
    const had = Object.values(d.stale).some((s) => s.target.kind === target.kind && s.target.id === target.id && s.caused_by.kind === cause.kind && s.caused_by.id === cause.id)
    if (had) continue
    const id = newUlidId('stale')
    const mark: StaleMark = { id, v: 1, field_v: {}, target, caused_by: { kind: cause.kind, id: cause.id }, reason, marked_at: now }
    d.stale[id] = mark
    added.push(mark)
  }
  return added
}

/** Put back what a removal took out and changed (the canvas's restore; a person's delete is undone by LocalUndo). */
export function restore(d: Doc, r: Removal) {
  for (const { map, value } of r.removed) {
    // An optional map (texts) the document may have lost meanwhile.
    const m = mapOf(d, map) ?? ((d as unknown as Record<string, Record<string, Entity>>)[map] = {})
    if (!m[value.id]) m[value.id] = structuredClone(value)
  }
  for (const { map, before } of r.modified) {
    const m = mapOf(d, map)
    if (m[before.id]) m[before.id] = structuredClone(before)
  }
}

/** A delete or restore written to the store: one decision (a bare record when no data changes, e.g. an
 *  unnamed image leaving the canvas). A person's is one undo step; `system` (the canvas) is not. */
async function commit(store: DocumentStore, change: (d: Doc) => void, r: Removal, restoring: boolean, system: boolean) {
  const said = describeRemoval(r, restoring)
  const before = store.get()
  const after = await (system ? systemUpdate : updateDoc)(store, change, said.action, said.rationale)
  if (after === before) await store.record?.(said.action, said.rationale)
}

/** Delete with `remove`, write it, and hand back the Removal. A person's delete is an undo step
 *  (LocalUndo); `system` (the canvas, whose Excalidraw undo puts it back) is not. */
export async function deleteFrom(store: DocumentStore, remove: (d: Doc) => Removal, opts: { system?: boolean } = {}): Promise<Removal> {
  // Run once against a copy first, so an error leaves the store untouched.
  let r = remove(structuredClone(store.get()))
  await commit(store, (d) => { r = remove(d) }, r, false, !!opts.system)
  return r
}

/** Put back what the canvas deleted (Excalidraw's Ctrl+Z): one "create again …" decision, not an undo step. */
export async function restoreTo(store: DocumentStore, r: Removal): Promise<void> {
  await commit(store, (d) => restore(d, r), r, true, true)
}

/** A removal that changes no data (an image that filled no slot), for its decision. */
export function bareRemoval(kind: RemovalKind, id: string, what: string): Removal {
  const r = blank(kind, id, what)
  r.ids = [id]
  return r
}

/** Whether deleting a shot needs a confirm first: only when it has frames or clips (made work). Otherwise
 *  it goes at once, and Undo brings it back (ui-behaviour 3.3 Delete). */
export function shotNeedsConfirm(d: Doc, shotId: string): boolean {
  return framesOf(d, shotId).length > 0 || takesOf(d, shotId).length > 0
}

/** The inline confirm on a shot's ×. */
export function shotDeleteText(n: number, frames: number, clips: number): string {
  const parts = [frames && `${frames} frame${frames === 1 ? '' : 's'}`, clips && `${clips} clip${clips === 1 ? '' : 's'}`].filter(Boolean)
  return `Delete shot ${n}${parts.length ? ` and its ${parts.join(' and ')}` : ''}?`
}
