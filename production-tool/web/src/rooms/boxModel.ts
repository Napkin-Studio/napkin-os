// The Box tab's model choice (features/make-and-edit.clan): which models can make a box as it stands, why
// the others cannot, and the one it is made on. Kept apart from MakeRoom.tsx so it is tested on its own.

import { modelChoicesFor } from '../capabilities'
import type { Config, ModelChoice, ProductionDocument } from '../contracts/types'
import { beatsOf } from '../model/selectors'
import { selectedFrame } from '../jobs/frames'
import { CONTINUOUS_MAX_SHOTS, modelEntry, TAKE_MAX_S, TAKE_MAX_SHOTS } from '../jobs/runs'
import { boxWantsCuts } from '../jobs/joins'
import { drawnFrame } from '../jobs/clips'
import type { Box } from './model'
import { isLayoutGuide, namesVideoPicture } from '../jobs/layoutGuides'
import { shotRefLinks, startPicture } from './newBox'

export const entryOf = (m: ModelChoice) => modelEntry(m.provider as Parameters<typeof modelEntry>[0], m.model)

/** Whether a box's shots bring pictures of their own to the video: linked references and @names, never a layout (#547). */
const sendsPictures = (doc: ProductionDocument, box: Box) => box.shotIds.some((id) =>
  shotRefLinks(doc, id).some((l) => l.from.kind !== 'ref' || !isLayoutGuide(doc, l.from.id)) || namesVideoPicture(doc, doc.shots[id]?.action))

/** A box of joined shots that is made as one continuous move by its shape: two to six shots, each with its drawing,
 *  no end card, and not One take with cuts (features/make-together-continuous.clan). */
export function movesAsOne(doc: ProductionDocument, box: Box): boolean {
  return box.together && !box.endCard && box.shotIds.length >= 2 && box.shotIds.length <= CONTINUOUS_MAX_SHOTS
    && !boxWantsCuts(doc, box.shotIds[0]) && box.shotIds.every((id) => !!drawnFrame(doc, id))
}

/** The model eases into a set last frame and lands on it (Kling O3, video.lastFrameLanding): it makes a continuous
 *  move one clip a join, each landing on its storyboard frame, with no takes (owner 2026-12-25). */
export const easesIn = (m: ModelChoice) => entryOf(m)?.video.lastFrameLanding === 'eases'

/** What the box sends decides which models can make it: from words alone, references with no frame, a
 *  first frame, several shots as one video. Why this model cannot, or undefined when it can. */
export function boxModelWhyNot(doc: ProductionDocument, box: Box, m: ModelChoice): string | undefined {
  return boxModelCant(doc, box, m) ?? boxModelLimit(box, m)
}

/** Why a model cannot make this box at all (not one of its limits): several shots on a model with no takes,
 *  no frame on a model that needs one, references with no frame on a model that drops them. */
export function boxModelCant(doc: ProductionDocument, box: Box, m: ModelChoice): string | undefined {
  const e = entryOf(m)
  const noFrame = !selectedFrame(doc, box.shotIds[0]) && !startPicture(doc, box.shotIds[0])
  const hasRefs = sendsPictures(doc, box)
  if (box.together && easesIn(m) && movesAsOne(doc, box)) return undefined
  if (box.together && !e?.video.take?.ok) return "Can't make several shots as one video"
  if (box.together) {
    // A box made together pins no frame (take_refs): its frames and named pictures all go as references.
    const guides = hasRefs || box.shotIds.some((id) => !!selectedFrame(doc, id) || !!startPicture(doc, id))
    if (guides && e && !e.video.refsWithoutFrame) return "Can't use references without a start frame"
    if (!guides && e && !e.words) return 'Needs a start frame'
    return undefined
  }
  if (noFrame && e && !e.words) return 'Needs a start frame'
  if (noFrame && hasRefs && e && !e.video.refsWithoutFrame) return "Can't use references without a start frame"
  return undefined
}

/** How long and how many shots a model makes as one video (the limits planRuns uses, jobs/runs.ts). */
export function takeLimits(m: ModelChoice): { maxS: number; maxShots: number } | undefined {
  const take = entryOf(m)?.video.take
  return take?.ok ? { maxS: take.maxS ?? TAKE_MAX_S, maxShots: take.maxShots ?? TAKE_MAX_SHOTS } : undefined
}

/** Why a box made together is past what the model makes in one go, or undefined. Past them planRuns would
 *  once quietly make the box on another model (live test 2026-11-16: Omni Flash picked for a 15 s box, then
 *  made on WAN 3); now the box says so and Make waits (features/join-or-cut-shots.clan). */
export function boxModelLimit(box: Box, m: ModelChoice): string | undefined {
  const lim = box.together ? takeLimits(m) : undefined
  const e = entryOf(m)
  if (!lim || !e) return undefined
  if (box.lengthS > lim.maxS + 1e-6) return `Longer than ${e.label} makes in one go (${lim.maxS} s)`
  if (box.shotIds.length > lim.maxShots) return `More shots than ${e.label} makes in one go (${lim.maxShots})`
  return undefined
}

/** With a start frame on a model that takes no references beside it, the frame carries the character: the
 *  relay keeps the frame and says the refs in words (relay/director/director.py _clip_frame_only). That is
 *  how every Veo clip from a storyboard is made, so it is a note, not a refusal. Refusing it left a box made
 *  together with no model at all (full test, 2026-11-04). */
export function boxModelNote(doc: ProductionDocument, box: Box, m: ModelChoice): string | undefined {
  if (box.together) return undefined // no frame is pinned: the pictures go as references
  const e = entryOf(m)
  const hasFrame = !!selectedFrame(doc, box.shotIds[0]) || !!startPicture(doc, box.shotIds[0])
  const hasRefs = sendsPictures(doc, box)
  return hasFrame && hasRefs && e && !e.video.firstFrameWithRefs ? 'The character comes from the start frame' : undefined
}

/** The model a box is made on: the one picked for it, kept even past its limits (the box then says so and
 *  Make waits: a joined box keeps the earlier box's model, features/join-or-cut-shots.clan); else the last
 *  that worked, unless that one cannot make this box (Veo for shots made together); then the first that can. */
/** When the box is made on another model than the one the film makes clips with (the person's pick, else the
 *  last that worked, else the first), which one and why, for the box to say (UAT 2026-11-21: a joined box went to
 *  Gemini Omni Flash 1.1 with Veo greyed and nothing said why). */
export function boxModelSwitch(doc: ProductionDocument, box: Box, config: Config, picked?: ModelChoice): { to: string; from: string; why: string } | undefined {
  if (picked) return undefined
  const wanted = boxOwnModel(doc, box, config) ?? boxDefault(doc, box, config, false) ?? modelChoicesFor('clip', config)[0]
  const why = wanted ? boxModelWhyNot(doc, box, wanted) : undefined
  const got = boxModel(doc, box, config)
  if (!wanted || !why || !got || (got.model === wanted.model && got.provider === wanted.provider)) return undefined
  const label = (m: ModelChoice) => entryOf(m)?.label ?? m.model
  return { to: label(got), from: label(wanted), why: why.replace(/^Can't/, "can't").replace(/^Needs/, 'needs') }
}

/** The model this box's newest take was made on, when it is still offered: a box keeps its own model after a Make
 *  of another box (UAT 2026-11-21, F3: every box flipped to the last model that worked anywhere). */
export function boxOwnModel(doc: ProductionDocument, box: Pick<Box, 'shotIds'>, config: Config): ModelChoice | undefined {
  const offered = modelChoicesFor('clip', config)
  const mine = Object.values(doc.generations ?? {})
    .filter((g) => g.kind !== 'render' && g.kind !== 'upload' && g.kind !== 'combine' && !!g.inputs?.model && g.shot_ids.length === box.shotIds.length
      && box.shotIds.every((id) => g.shot_ids.includes(id)))
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
  for (const g of mine) {
    const o = offered.find((x) => x.model === g.inputs!.model && (!g.provider || x.provider === g.provider))
    if (o) return { provider: o.provider, model: o.model }
  }
  return undefined
}

export function boxModel(doc: ProductionDocument, box: Box, config: Config, picked?: ModelChoice): ModelChoice | undefined {
  if (picked && !boxModelCant(doc, box, picked)) return picked
  const options = modelChoicesFor('clip', config)
  const own = picked ? undefined : boxOwnModel(doc, box, config)
  if (own && !boxModelWhyNot(doc, box, own)) return own
  const wanted = picked ?? boxDefault(doc, box, config)
  if (wanted && !boxModelWhyNot(doc, box, wanted)) return wanted
  return options.find((o) => !boxModelWhyNot(doc, box, o)) ?? wanted
}

/** Whether a box's shots have a spoken line (a line beat with words): it wants a model that makes sound. */
const spoken = (doc: ProductionDocument, box: Pick<Box, 'shotIds'>) => box.shotIds.some((id) => beatsOf(doc, id).some((b) => b.kind === 'line' && !!b.text?.trim()))

/**
 * A box's own default model, by what its shots need, never the last model used on another box (UAT round 3, F3
 * leftover: the spoken-line box went Veo 3.1 -> WAN 3 after a WAN 3 join elsewhere). A spoken line: the first offered
 * model with a sound switch that can make the box; else the first offered that can (a real provider before the mock
 * when one is offered, as lastWorkedModel did).
 */
export function boxDefault(doc: ProductionDocument, box: Box, config: Config, canMake = true): ModelChoice | undefined {
  const options = modelChoicesFor('clip', config)
  const real = options.some((o) => o.provider !== 'mock')
  const offered = options.filter((o) => !real || o.provider !== 'mock')
  // canMake false: the one it would be by need alone (Make room's switch note says why the box is on another).
  const can = canMake ? offered.filter((o) => !boxModelWhyNot(doc, box, o)) : offered
  // A continuous move: a model that lands on every storyboard frame first (owner 2026-12-25: Kling O3).
  const pick = (spoken(doc, box) ? can.find((o) => entryOf(o)?.video.audioControl) : undefined)
    ?? (movesAsOne(doc, box) ? can.find(easesIn) : undefined) ?? can[0] ?? offered[0]
  return pick && { provider: pick.provider, model: pick.model }
}

/** What a box's sound will be, when one of its shots has a spoken line, a VO or a sound beat (relay/sound.py, the
 *  one rule; UAT 2026-11-21 B6: every clip came out silent). `on`: the model makes it; else the box says the model
 *  cannot. Undefined when the box has nothing to hear. */
/** A sound beat that asks for no sound ("Silence: the kettle boils with no noise at all"): no sound at all, never a
 *  reason for sound on (UAT round 3, F22/R3-F6). The relay reads the same words (relay/sound.py SILENCE). */
const SILENCE = /\b(?:silence|silent|silently|soundless|noiseless|muted?|no (?:sound|noise)s?|without (?:a |any )?(?:sound|noise)s?|nothing (?:is )?heard|not a sound|hushed? quiet)\b/i
export const isSilence = (b: { kind: string; text?: string }) => b.kind === 'sound' && SILENCE.test(b.text ?? '')

export function boxSound(doc: ProductionDocument, box: Pick<Box, 'shotIds'>, m: ModelChoice | undefined): { on: boolean; words: string } | undefined {
  const beats = box.shotIds.flatMap((id) => beatsOf(doc, id)).filter((b) => (b.kind === 'line' || b.kind === 'vo' || b.kind === 'sound') && b.text?.trim() && !isSilence(b))
  if (!beats.length || !m) return undefined
  const parts = [beats.some((b) => b.kind === 'line') && 'the spoken line', beats.some((b) => b.kind === 'vo') && 'the voice-over', beats.some((b) => b.kind === 'sound') && 'the sounds asked for']
    .filter((x): x is string => !!x)
  // "the spoken line, the voice-over and the sounds asked for" (UAT round 4, R4-F8: "so the voice-over, the sound will not
  // be voiced").
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]
  const e = entryOf(m)
  const label = e?.label ?? m.model
  // Said plainly that sound is on, never what it costs (owner 2026-10-13: no prices in the UI; UAT 2026-11-21, F22).
  if (e?.video.audioControl) return { on: true, words: `Sound on: ${label} makes ${what} in the clip.` }
  // No switch (Omni Flash 1.1, Hailuo 3): the relay asks for no music and no dialogue (decided 2026-10-06). Those
  // that make sound on their own still put a background track on the clip (UAT 2026-11-21, F10: Omni's takes carried
  // sound at -12 dB while the box said it made none).
  if (e?.video.audioDefault) return { on: false, words: `${label} makes its own background sound and has no sound switch, so it will not make ${what}. Veo 3.1, Kling or WAN 3 can.` }
  return { on: false, words: `No sound made: ${label} has no sound switch, so ${what} will not be heard. Veo 3.1, Kling or WAN 3 can.` }
}

