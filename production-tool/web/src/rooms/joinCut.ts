// Join or cut (features/join-or-cut-shots.clan, mock join-or-cut-v1): the Make room shows every shot of the
// video in story order, and every gap between two shots is a toggle: joined (one generation) or cut (a new
// video). The toggles write through the one join model (jobs/runView writeJoins: the person's boxes as
// video.runs); the boxes stay derived (rooms/model roomBoxes). What a box says it will make, its limits on its
// model before Make, and the gap's tip are worked out here, pure, so they are tested on their own.

import { clipRefCapacity, modelChoicesFor } from '../capabilities'
import type { Config, Id, ModelChoice, ProductionDocument } from '../contracts/types'
import type { UiState } from '../doc/ui'
import { selectedFrame } from '../jobs/frames'
import { isLayoutGuide } from '../jobs/layoutGuides'
import { CONTINUOUS_MAX_SHOTS, joinBlock } from '../jobs/runs'
import { boxWantsCuts } from '../jobs/joins'
import { drawnFrame } from '../jobs/clips'
import { gapJoins, videoShots, writeJoins } from '../jobs/runView'
import { shotRefSet } from '../jobs/select'
import { beatsOf, shotNumber } from '../model/selectors'
import { boxModel, boxModelWhyNot, entryOf, takeLimits } from './boxModel'
import { roomBoxes, type Box } from './model'
import { startPicture } from './newBox'

type Doc = ProductionDocument

const s1 = (n: number) => `${Math.round(n * 10) / 10}`

/** A gap between two shots of the strip: before shot `shotId` (number `n`), joined or cut, and why it can
 *  never be joined (an end card, a product or type shot, a spoken line; connected video off). */
export interface Gap {
  shotId: Id
  /** The number of the shot after the gap (the gap sits between shots n-1 and n). */
  n: number
  joined: boolean
  blocked?: string
}

/** Every gap of the strip, in story order: joined where both shots are in one box. */
export function stripGaps(doc: Doc, boxes: Box[], videoId: Id, config: Pick<Config, 'flags'>): Gap[] {
  const order = boxes.flatMap((b) => b.shotIds)
  const boxOf = new Map(boxes.flatMap((b) => b.shotIds.map((id) => [id, b.key] as const)))
  const plan = new Map(videoShots(doc, videoId).map((s, i) => [s.id, { s, i }]))
  return order.slice(1).map((id, k) => {
    const prev = order[k]
    const joined = boxOf.get(prev) === boxOf.get(id)
    const a = plan.get(prev)
    const b = plan.get(id)
    const blocked = joined ? undefined : !config.flags.connectedVideo ? 'Making several shots as one video is off in this build'
      // joinBlock takes the number of the shot before the gap (1-based), as selectionBlock passes it (UAT 2026-11-21, F6:
      // the 0-based index named shot 2 for shot 3's line).
      : a && b ? joinBlock(a.s, b.s, a.i + 1, (sid) => spokenLine(doc, sid)) : undefined
    return { shotId: id, n: shotNumber(doc, id), joined, ...(blocked ? { blocked } : {}) }
  })
}

/** A shot's first spoken line (a line or VO beat), for the gap's words. */
function spokenLine(doc: Doc, shotId: Id): string | undefined {
  return beatsOf(doc, shotId).find((b) => (b.kind === 'line' || b.kind === 'vo') && b.text?.trim())?.text?.trim()
}

/** The boxes as they would be once this gap is flipped (the same join model, on a copy of the document). */
function boxesAfterFlip(doc: Doc, ui: Pick<UiState, 'jobs'>, videoId: Id, config: Config, gap: Pick<Gap, 'shotId' | 'joined'>): Box[] {
  const copy = structuredClone(doc)
  const shown = roomBoxes(doc, ui, videoId, config).map((b) => b.shotIds)
  writeJoins(copy, videoId, gapJoins(doc, videoId, gap.shotId, gap.joined ? 'cut' : 'continue', shown))
  return roomBoxes(copy, ui, videoId, config)
}

/** The model picked for a box: kept by shot, so a joined box keeps the earlier box's model (mock
 *  recommendation 2): the first of its shots with a pick. */
export function pickedFor(models: Record<Id, ModelChoice>, box: Pick<Box, 'shotIds'>): ModelChoice | undefined {
  for (const id of box.shotIds) if (models[id]) return models[id]
  return undefined
}

/** The picks of a film (UiState.boxModels), kept with the project in this browser: they were lost when the room closed
 *  (UAT 2026-11-21, F3), then on a reload, and every box not made yet went back to the dearer default (#546). A model the
 *  agency no longer offers is no pick. */
export function savedPicks(ui: Pick<UiState, 'boxModels'>, videoId: Id | undefined, config: Config): Record<Id, ModelChoice> {
  const offered = modelChoicesFor('clip', config)
  return Object.fromEntries(Object.entries((videoId && ui.boxModels?.[videoId]) || {}).filter(([, m]) => offered.some((o) => o.provider === m.provider && o.model === m.model)))
}

/** The picks with none for this box (Auto: the Box tab's first row). */
export function withoutPick(models: Record<Id, ModelChoice>, box: Pick<Box, 'shotIds'>): Record<Id, ModelChoice> {
  const out = { ...models }
  for (const id of box.shotIds) delete out[id]
  return out
}

/** The picks with `m` set for this box (on its first shot; its other shots' picks go). */
export function withPick(models: Record<Id, ModelChoice>, box: Pick<Box, 'shotIds'>, m: ModelChoice): Record<Id, ModelChoice> {
  const out = { ...models }
  for (const id of box.shotIds) delete out[id]
  out[box.shotIds[0]] = m
  return out
}

/** "Use WAN 3 for all boxes" (#546: the pick is per box, and boxes 4 to 6 were still made on a model at twice the price):
 *  the picks with `m` on every box it can make, and the boxes it cannot, each with why. End cards have no model. */
export function withPickAll(doc: Doc, boxes: readonly Box[], models: Record<Id, ModelChoice>, m: ModelChoice): { models: Record<Id, ModelChoice>; left: { box: Box; why: string }[] } {
  let out = models
  const left: { box: Box; why: string }[] = []
  for (const box of boxes) {
    if (box.endCard) continue
    const why = boxModelWhyNot(doc, box, m)
    if (why) left.push({ box, why })
    else out = withPick(out, box, m)
  }
  return { models: out, left }
}

/** The other boxes' models by name, when any is not `box`'s: "Veo 3.1", "Veo 3.1 and Kling 3.0 Pro". */
export function otherModels(doc: Doc, boxes: readonly Box[], box: Box, config: Config, models: Record<Id, ModelChoice>): string | undefined {
  const mine = roomBoxModel(doc, box, config, models)
  const names = [...new Set(boxes.filter((b) => !b.endCard && b.key !== box.key).flatMap((b) => {
    const m = roomBoxModel(doc, b, config, models)
    return m && mine && (m.model !== mine.model || m.provider !== mine.provider) ? [entryOf(m)?.label ?? m.model] : []
  }))]
  return names.length ? names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : undefined
}

/** A picture a box sends: a character's (named), or a shot's frame as its guide. */
export interface BoxPicture { kind: 'character' | 'frame' | 'other'; id: Id; sha?: string; label: string; shotId?: Id; k?: number }

/** What a box made together sends, in the order makeTake sends it (jobs/clips.ts): the characters' pictures,
 *  then each shot's frame in shot order ("Image k → shot n"), then the other named pictures. */
export function boxPictures(doc: Doc, box: Pick<Box, 'shotIds'>, declined: Record<Id, readonly Id[]> = {}): BoxPicture[] {
  const named: BoxPicture[] = []
  for (const id of box.shotIds) {
    const shot = doc.shots[id]
    if (!shot) continue
    let set: ReturnType<typeof shotRefSet> = []
    try { set = shotRefSet(doc, shot, '', declined[id] ?? []) } catch { /* a bare @name with no picture: said elsewhere */ }
    // What the box asks for: the candidates ride beside the pictures (JobInput.offered) and never count against them
    // (features/pt-claude-picks.clan).
    for (const { ref } of set.filter((x) => x.from !== 'offered' && !isLayoutGuide(doc, x.ref.id))) {
      if (named.some((x) => x.id === ref.id)) continue
      named.push({ kind: ref.role === 'character' ? 'character' : 'other', id: ref.id, sha: ref.asset, label: `@${ref.key} · ${ref.variant}` })
    }
  }
  const frames: BoxPicture[] = []
  box.shotIds.forEach((id, i) => {
    const f = selectedFrame(doc, id)
    if (f) frames.push({ kind: 'frame', id: f.id, sha: f.asset, label: `Image ${frames.length + 1}`, shotId: id, k: i + 1 })
  })
  // As makeTake orders them: a character's clean views before one with a swatch strip (paid test P1, finding 9).
  const sheet = (x: BoxPicture) => (doc.refs[x.id]?.swatches?.length ? 1 : 0)
  const chars = named.filter((x) => x.kind === 'character').sort((a, b) => sheet(a) - sheet(b))
  return [...chars, ...frames, ...named.filter((x) => x.kind === 'other')]
}

/** Whether a box is made from its shots' words: none of them has a frame or a start picture. */
export function fromWords(doc: Doc, box: Pick<Box, 'shotIds'>): boolean {
  return !box.shotIds.some((id) => !!selectedFrame(doc, id) || !!startPicture(doc, id))
}

/** The characters a box's pictures are of: "@mira", "@mira and @tom". */
function castWords(pics: BoxPicture[]): string | undefined {
  const keys = [...new Set(pics.filter((p) => p.kind === 'character').map((p) => p.label.split(' · ')[0]))]
  return keys.length ? keys.join(' and ') : undefined
}

/** What Make on a box will make, said on the box (no prices): "One video · 3 shots · 10 s / Every frame used
 *  as a guide", "One video from the words / 3 shots · 9.5 s · with @mira's pictures", "Separate video / 3 s". */
/** A box of joined shots is made as one continuous move (features/make-together-continuous.clan, the default): from frame to
 *  frame, two to six shots each with its drawing, unless the person chose One take with cuts, on a model that lands on a
 *  frame (any model when none is named). The planner decides the same (jobs/runs.ts canContinue). */
export function boxContinuous(doc: Doc, box: Box, m?: ModelChoice): boolean {
  if (!box.together || box.shotIds.length < 2 || box.shotIds.length > CONTINUOUS_MAX_SHOTS || box.endCard) return false
  if (boxWantsCuts(doc, box.shotIds[0])) return false
  if (!box.shotIds.every((id) => !!drawnFrame(doc, id))) return false
  const v = m ? entryOf(m)?.video : undefined
  return !v || (!!v.lastFrame && v.lastFrameFidelity !== 'loose')
}

/** The parts a continuous move is made in, and about how long it takes (owner answer 5: a 3-shot box, about 4-6 minutes). */
export function moveWait(box: Box): { parts: number; minutes: string } {
  const parts = box.shotIds.length - 1
  return { parts, minutes: `${2 * parts}–${3 * parts}` }
}

export function boxWords(doc: Doc, box: Box, pics: BoxPicture[] = boxPictures(doc, box)): { title: string; sub: string } {
  const len = `${s1(box.lengthS)} s`
  if (fromWords(doc, box)) {
    const cast = castWords(pics)
    return box.together
      ? { title: 'One video from the words', sub: `${box.shotIds.length} shots · ${len}${cast ? ` · with ${cast}’s pictures` : ''}` }
      : { title: 'Separate video', sub: `${len} · its words` }
  }
  if (boxContinuous(doc, box)) return { title: `One continuous move · ${box.shotIds.length} shots · ${len}`, sub: 'From frame to frame, no cuts' }
  return box.together ? { title: `One video · ${box.shotIds.length} shots · ${len}`, sub: 'Every frame used as a guide' } : { title: 'Separate video', sub: len }
}

/** The Box tab's line under One video / Separate videos. `frameFirst`: Make draws the shot's frame first (a lone shot
 *  with no frame that names a character), so the clip is made from that frame, not from its words alone (UAT round 3,
 *  R3-F13: "Made on its own from its words" sat beside "Make draws the frame first"). */
export function boxHow(doc: Doc, box: Box, pics: BoxPicture[] = boxPictures(doc, box), frameFirst = false): string {
  const cast = castWords(pics)
  const withCast = cast ? `, with ${cast}’s pictures` : ''
  if (fromWords(doc, box)) {
    if (!box.together && frameFirst) return `Made on its own: its frame is drawn from its words${cast ? ` and ${cast}’s pictures` : ''}, then the clip starts on that frame.`
    return box.together ? `One generation from the shots’ words, in order${withCast}. Cut where the lines are.` : `Made on its own from its words${cast ? ` and ${cast}’s pictures` : ''}.`
  }
  if (boxContinuous(doc, box)) {
    const { parts } = moveWait(box)
    return parts === 1
      ? `One camera move with no cuts${withCast}: it starts on the first shot’s frame and lands on the second’s. The frame it reaches shows in the storyboard, from the film.`
      : `One camera move with no cuts, made in ${parts} parts${withCast}: each starts where the one before really ended and lands on the next shot’s frame. The frames it reaches show in the storyboard, from the film.`
  }
  return box.together ? `One generation. Every shot’s frame goes in as a guide, in shot order${withCast}. No frame is pinned.` : 'Made on its own, starting on its frame.'
}

/** What a box made together is past on its model, and what fixes it (mock state `limit`). */
export interface BoxLimit {
  /** Longer, or more shots, than the model makes in one go: Make waits. Only too many pictures: a warning. */
  hard: boolean
  why: string
  /** The frames left out when the pictures are more than the model takes (characters go first). */
  leftOut: Id[]
  pictures: number
  picturesMax: number
  /** A model that makes it all ("Use WAN 3 · up to 15 s"). */
  alt?: { choice: ModelChoice; label: string; maxS: number }
  /** Where to cut so the first part fits ("Cut before shot 7"). */
  cutBefore?: Id
}

/** The box against its model's limits (boxModelLimit, the pictures clipRefCapacity carries with no frame), or
 *  undefined when it fits. A one-shot box has none here. */
export function boxLimit(doc: Doc, box: Box, m: ModelChoice | undefined, config: Config, pics: BoxPicture[] = boxPictures(doc, box)): BoxLimit | undefined {
  if (!box.together || !m) return undefined
  const lim = takeLimits(m)
  const e = entryOf(m)
  if (!lim || !e) return undefined
  const fitsPics = (c: ModelChoice) => {
    const cap = clipRefCapacity(c, false, config).max
    const chars = pics.filter((p) => p.kind === 'character').length
    const frames = pics.filter((p) => p.kind === 'frame')
    return { cap, count: chars + frames.length, leftOut: frames.slice(Math.max(0, cap - chars)).map((f) => f.shotId!) }
  }
  const p = fitsPics(m)
  const longer = box.lengthS > lim.maxS + 1e-6
  const more = box.shotIds.length > lim.maxShots
  if (!longer && !more && !p.leftOut.length) return undefined
  const options = modelChoicesFor('clip', config)
  const can = options.filter((o) => !boxModelWhyNot(doc, box, o))
  const altChoice = can.find((o) => !fitsPics(o).leftOut.length) ?? (longer || more ? can[0] : undefined)
  const alt = altChoice && !(altChoice.provider === m.provider && altChoice.model === m.model)
    ? { choice: { provider: altChoice.provider, model: altChoice.model }, label: entryOf(altChoice)?.label ?? altChoice.model, maxS: takeLimits(altChoice)?.maxS ?? 0 }
    : undefined
  const n = (id: Id) => shotNumber(doc, id)
  const lastLeft = p.leftOut.at(-1)
  const nums = p.leftOut.map(n)
  const leftWords = nums.length === 1 ? `shot ${nums[0]}’s frame` : `the frames of shots ${nums.slice(0, -1).join(', ')} and ${nums.at(-1)}`
  if (!longer && !more) {
    return { hard: false, why: `${e.label} takes ${p.cap} pictures. This box has ${p.count}: the characters’ first, then the frames in order, so ${leftWords} ${p.leftOut.length === 1 ? 'is' : 'are'} left out.`,
      leftOut: p.leftOut, pictures: p.count, picturesMax: p.cap, ...(alt ? { alt } : {}) }
  }
  // Where to cut: the longest run from the start that the box's model makes in one go.
  let acc = 0
  let k = 0
  for (const id of box.shotIds) {
    const d = doc.shots[id]?.duration_s ?? 0
    if (acc + d > lim.maxS + 1e-6 || k >= lim.maxShots) break
    acc += d
    k++
  }
  const why = longer ? `${s1(box.lengthS)} s is longer than ${e.label} makes in one go (${lim.maxS} s).` : `${box.shotIds.length} shots is more than ${e.label} makes in one go (${lim.maxShots}).`
  const pw = p.leftOut.length && lastLeft ? ` It also takes ${p.cap} pictures, so ${leftWords} would be left out.` : ''
  return { hard: true, why: why + pw, leftOut: p.leftOut, pictures: p.count, picturesMax: p.cap, ...(alt ? { alt } : {}), cutBefore: box.shotIds[Math.max(1, k)] }
}

/** The model a box is made on in the room: its pick (kept past its limits), else boxModel's. */
export function roomBoxModel(doc: Doc, box: Box, config: Config, models: Record<Id, ModelChoice>): ModelChoice | undefined {
  return boxModel(doc, box, config, pickedFor(models, box))
}

/** What flipping a gap does, in words, for its tip: "Join: shots 3 and 4 become one video" with what the new
 *  box will be and a warning when it is past its model's limits; "Cut here: two videos" with both parts. */
export interface FlipWords { head: string; sub: string; warn?: string; verb: 'Join' | 'Cut here' }

export function flipWords(doc: Doc, ui: Pick<UiState, 'jobs'>, videoId: Id, config: Config, gap: Gap, models: Record<Id, ModelChoice>): FlipWords {
  const a = gap.n - 1
  const b = gap.n
  if (gap.blocked) return { head: `Always a cut: shots ${a} and ${b}`, sub: gap.blocked, verb: 'Join' }
  const after = boxesAfterFlip(doc, ui, videoId, config, gap)
  const range = (x: Box) => (x.shotIds.length > 1 ? `shots ${shotNumber(doc, x.shotIds[0])}–${shotNumber(doc, x.shotIds.at(-1)!)}` : `shot ${shotNumber(doc, x.shotIds[0])}`)
  if (gap.joined) {
    const prevId = videoShots(doc, videoId)[b - 2]?.id
    const x = after.find((y) => y.shotIds.includes(prevId ?? ''))
    const y = after.find((z) => z.shotIds.includes(gap.shotId))
    return { verb: 'Cut here', head: 'Cut here: two videos',
      sub: x && y ? `Shots ${a} and ${b} are made apart: ${range(x)} (${s1(x.lengthS)} s), then ${range(y)} (${s1(y.lengthS)} s).` : `Shots ${a} and ${b} are made apart.` }
  }
  const nb = after.find((x) => x.shotIds.includes(gap.shotId))
  if (!nb) return { verb: 'Join', head: `Join: shots ${a} and ${b} become one video`, sub: 'One video.' }
  const words = fromWords(doc, nb) ? ', from the words' : ', every frame a guide'
  const m = roomBoxModel(doc, nb, config, models)
  const lim = boxLimit(doc, nb, m, config)
  const label = m ? entryOf(m)?.label ?? m.model : 'this model'
  const max = m ? takeLimits(m) : undefined
  const warn = lim?.hard
    ? nb.lengthS > (max?.maxS ?? Infinity) + 1e-6
      ? `${s1(nb.lengthS)} s is longer than ${label} makes in one go (${max?.maxS} s)${lim.alt ? `; ${lim.alt.label} can` : ''}. The box will say so before Make.`
      : `${nb.shotIds.length} shots is more than ${label} makes in one go (${max?.maxShots}). The box will say where to cut.`
    : undefined
  return { verb: 'Join', head: `Join: shots ${a} and ${b} become one video`, sub: `One video · ${nb.shotIds.length} shots · ${s1(nb.lengthS)} s${words}.`, ...(warn ? { warn } : {}) }
}

/** The shot a box is named by in the Box tab's guides: "Image 2 → shot 5". */
export function guideLine(doc: Doc, p: BoxPicture): string {
  return p.kind === 'frame' && p.shotId ? `${p.label} → shot ${shotNumber(doc, p.shotId)}` : p.label
}
