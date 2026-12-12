// Jude's per-format checks (features/campaign-formats.clan). They never block: a flag makes the tile
// "Needs a look" until it is fixed or ignored. Pure: a size, its set and the document in, the size's
// checks out (an Ignore recorded on a check is kept while its result stands).
//
//   subject_safe    every protected box inside the safe area of the crop (a layout: of its panel; an
//                   extend keeps the whole master; a regenerate: the relay looked for the product in the new
//                   picture (render.product: kept or restored pass, changed flags); with none marked "unverified")
//   logo_safe       the logo inside the safe area (a logo on the Brand board that is not on the size too)
//   logo_present    the Brand board has a logo, and the relay drew it on the size's picture
//   look_match      an extend or regenerate came back near the master's colour and tone
//   clear_space     no words inside the logo's clear space
//   type_size       every word at least the channel's minimum size
//   ooh_words       an out-of-home line of 7 words or fewer
//   line_present    the brand line is on the size (once the set has one)
//   end_card        a film ends on its end card
//   sound_off       social films carry supers or captions
//   brand_first_3s  social films show the brand in their first 3 s

import type { FormatCheck, FormatCheckCode, FormatSet, ProductionDocument, Region, Size } from '../contracts/types'
import { protectedInside } from './crop'
import { formatById } from './formats'
import { CLEAR, OOH_WORDS, MIN_CAP, layoutInput, layoutType } from './layout'
import { rowFracs } from './rules'
import { spokenOf } from './film'
import { LOOK_FLAG } from './look'
import { lineCapMin, masterStack, sizeSpace, smallOnSize } from './relayout'

type Checks = Partial<Record<FormatCheckCode, FormatCheck>>

const pass = (note: string): FormatCheck => ({ result: 'pass', note })
const flag = (note: string): FormatCheck => ({ result: 'flag', note })
const unverified = (note: string): FormatCheck => ({ result: 'unverified', note })
const overlaps = (a: Region, b: Region) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length
const SOCIAL_SHAPES = [[9, 16], [4, 5], [1, 1]]

/** Every check of a size, from what it shows now. */
export function checksFor(size: Size, set: FormatSet, d: ProductionDocument): Checks {
  const out: Checks = {}
  const f = formatById(size.format.format_id)
  const fr = f ? rowFracs({ format: f.format }) : ([0, 0, 0, 0] as const)
  if (size.media === 'image' && set.protect?.boxes?.length) {
    // An extend keeps the whole master, placed with what must stay in the middle of the safe area (relay
    // formats.pad_plan); a regenerate is a new picture Jude cannot measure, so it makes no claim.
    const product = size.render?.product
    if (size.method === 'regenerate' && product === 'kept') out.subject_safe = pass('The product came back as it was marked.')
    else if (size.method === 'regenerate' && product === 'restored') out.subject_safe = pass('The product was drawn wrong, so its own pixels from the master were put back over it.')
    else if (size.method === 'regenerate' && product === 'changed') out.subject_safe = flag('The product changed in this picture and could not be put back. Redo this size, or start from a picture that fits this shape.')
    else if (size.method === 'regenerate') out.subject_safe = unverified('This picture was drawn again, so I cannot measure what must stay. I told the model where it is: look at it.')
    else if (size.method === 'extend') out.subject_safe = pass('Extended round the whole master: what must stay is kept, in the safe area.')
    else if (size.crop && (size.method === 'crop' || size.method === 'layout')) {
      out.subject_safe = protectedInside(size.crop, set.protect.boxes, size.method === 'layout' ? [0, 0, 0, 0] : fr)
        ? pass('What must stay is inside the safe area.')
        : flag('The crop cuts what must stay, or puts it outside the safe area. Adjust crop, or change the method to Extend.')
    }
  }
  const inp = layoutInput(d, set, size)
  const laid = layoutType(inp)
  const logo = laid.find((l) => l.kind === 'logo')
  const typed = laid.filter((l) => l.kind !== 'logo')
  const inside = (b: Region) => b.x >= fr[0] - 1e-6 && b.y >= fr[1] - 1e-6 && b.x + b.w <= 1 - fr[2] + 1e-6 && b.y + b.h <= 1 - fr[3] + 1e-6
  if (size.media === 'image') {
    // The logo is a layer from the Brand board, never part of the model's picture. Without one on the board, or
    // when the relay could not draw it, the size has none: say so instead of passing quietly.
    // No logo on the Brand board is one fact about the project, said once in the Art Director screen's Booth (ArtDirectorScreen), never
    // a "Needs a look" on every size (QA 2026-11-17: 11 of 11 sizes flagged for it).
    if (!inp.brand.logo) { /* the board says it */ }
    else if (logo && size.asset && size.render?.drawn !== undefined && size.render.drawn - typedDrawnCount(laid) < 1) {
      out.logo_present = flag('The logo is not on this picture: the relay could not read its file. Redo this size.')
    } else if (logo) out.logo_present = pass('The logo is on this size.')
  }
  if (size.method && size.media === 'image' && ['extend', 'regenerate'].includes(size.method) && size.render?.look !== undefined) {
    out.look_match = size.render.look > LOOK_FLAG
      ? flag('This size came back noticeably different from the master in colour or tone. Redo it to match.')
      : pass('It looks like the master.')
  }
  if (inp.brand.logo) {
    if (!logo) out.logo_safe = flag(size.layers?.logo?.hidden ? 'The logo is hidden on this size.' : 'The logo did not fit this size.')
    else {
      out.logo_safe = inside(logo.box) ? pass('The logo is inside the safe area.') : flag('The logo is outside the safe area.')
      const padX = (CLEAR * logo.box.h * size.delivery.height) / size.delivery.width
      const zone = { x: logo.box.x - padX, y: logo.box.y - CLEAR * logo.box.h, w: logo.box.w + 2 * padX, h: logo.box.h * (1 + 2 * CLEAR) }
      out.clear_space = typed.some((l) => overlaps(l.box, zone)) ? flag('Words sit in the logo\'s clear space.') : pass('The logo has its clear space.')
    }
  }
  // The brand line or legal over what must stay (QA 2026-11-17): the subject is not safe, whatever the crop.
  const covering = typed.filter((l) => (inp.keep ?? []).some((k) => overlaps(l.box, k)))
  if (size.media === 'image' && covering.length) {
    out.subject_safe = flag(`The ${covering[0].kind === 'legal' ? 'legal line' : 'brand line'} sits over what must stay. Move it in Edit type.`)
  }
  if (typed.length) {
    const min = MIN_CAP[inp.channel]
    const small = typed.filter((l) => l.kind !== 'legal' && (l.capPx ?? 0) + 0.01 < Math.max(min.frac * inp.h, min.px))
    out.type_size = small.length ? flag(`The ${small[0].kind} is under the smallest size this format reads at.`) : pass('Type is at least this format\'s smallest size.')
  }
  // A relaid size (features/delayering.clan, phase 2c): lettering kept as pixels under the format guide's least cap height
  // where it sits on this size (the planner flags it; the rule finds it again as the person moves or scales it).
  const ms = size.method === 'relayout' && size.media === 'image' ? masterStack(d, set) : undefined
  if (ms) {
    const small = smallOnSize(ms, size.placed?.stack_id === ms.stack.id ? size.placed : undefined, sizeSpace(size), lineCapMin(size.format.format_id, inp.channel))
    if (small.length) out.type_size = flag(`The ${small[0].name.toLowerCase()} is lettering too small to read on this size: set it as type or hide it.`)
    else if (!out.type_size) out.type_size = pass('The lettering reads at this size.')
    if (set.protect?.boxes?.length) out.subject_safe = pass('Re-laid from the layers: what must stay is kept exactly, placed whole.')
  }
  const line = size.layers?.line?.text ?? set.copy?.line
  if (inp.channel === 'ooh' && line && !size.layers?.line?.hidden) {
    const n = words(line)
    out.ooh_words = n > OOH_WORDS
      ? flag(`The line is ${n} words; a poster is read in 3 to 5 seconds, so 7 or fewer. Write a shorter line for this size in Edit type.`)
      : pass(`The line is ${n} words.`)
  }
  if (set.copy?.line && !ms) {
    out.line_present = laid.some((l) => l.kind === 'line') ? pass('The brand line is on this size.') : flag('The brand line is not on this size.')
  }
  if (size.media === 'video') {
    const edl = size.edl ?? []
    // A cutdown made from a Film node (it has Dex's beats) always ends on the end card stitch draws at its size.
    if (edl.length) out.end_card = edl.at(-1)?.end_card || size.beats ? pass('The film ends on its end card.') : flag('This film does not end on its end card.')
    const r = size.delivery.width / size.delivery.height
    if (SOCIAL_SHAPES.some(([a, b]) => Math.abs(r - a / b) < 0.02)) {
      const supers = (set.copy?.supers?.length ?? 0) > 0 && !size.layers?.supers?.hidden
      // Captions of the spoken lines are on by default on the social shapes (CF9), off when hidden on the tile.
      const spoken = edl.some((w) => spokenOf(d, w.shot_id).length > 0)
      const captions = !size.layers?.captions?.hidden && spoken
      const lineOn = laid.some((l) => l.kind === 'line')
      // A version with no spoken line has nothing to caption: the flag read "No supers or captions" on a cut whose
      // words were all on screen already (UAT 2026-11-21, F16).
      out.sound_off = supers || captions ? pass(captions ? 'Its spoken lines are captioned for sound off.' : 'It carries supers for sound off.')
        : spoken ? flag('Its spoken lines have no captions: most social video plays without sound. Turn Captions on.')
          : lineOn ? pass('No spoken lines to caption; the line is on screen for sound off.')
            : flag('No words on screen for sound off (it has no spoken lines to caption): most social video plays without sound. Add a super or the line.')
      if (edl.length) {
        // The brand is on screen from the start when the logo or the line is laid over the film.
        const branded = !!logo || laid.some((l) => l.kind === 'line') || !!edl[0]?.end_card
        out.brand_first_3s = branded ? pass('The brand shows in the first 3 seconds.') : flag('The brand does not show in the first 3 seconds.')
      }
    }
  }
  return keepIgnores(size.checks, out)
}

/** How many of the laid layers are words (the logo is drawn from a file and can fail on its own). */
function typedDrawnCount(laid: readonly { kind: string }[]): number {
  return laid.filter((l) => l.kind !== 'logo').length
}

/** An Ignore stays on a check while its result stands. */
function keepIgnores(before: Checks | undefined, after: Checks): Checks {
  for (const [code, c] of Object.entries(after) as [FormatCheckCode, FormatCheck][]) {
    const was = before?.[code]
    if (was?.ignored && was.result === c.result) c.ignored = was.ignored
  }
  return after
}

/** A flag no one has ignored. */
export function flagged(size: Pick<Size, 'checks'>): boolean {
  return Object.values(size.checks ?? {}).some((c) => c && c.result === 'flag' && !c.ignored)
}

/** Why a size needs a look, in the checks' own words: each flag no one has ignored (UAT round 4 F36: the 9:16 cutdown
 *  said "Needs a look" with no reason anywhere in the overview). None when nothing is flagged now. */
export function lookReasons(size: Pick<Size, 'checks'>): string[] {
  return Object.values(size.checks ?? {}).filter((c): c is FormatCheck => !!c && c.result === 'flag' && !c.ignored).map((c) => c.note).filter(Boolean)
}
