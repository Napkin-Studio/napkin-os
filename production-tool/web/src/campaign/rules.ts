// The rule table (features/campaign-formats.clan, approach D): a method per format, from the master,
// the protected boxes, the format's shape and safe area, and the methods the capability sheet offers.
// Pure. The paid tests (docs/production-tool/campaign-formats-tests-2026-10-16.md) set the defaults:
// crop when the protected boxes fit the safe area; else extend (Ideogram 4.5 at high reached every
// shape tested, up to 4:1 and 9:16), or regenerate on Gemini 3 Pro when an extend would leave the
// subject small (the master would fill under 35% of the size); layout for banner strips.
//
// What runs (phase 4): crop and layout (free, on the relay), extend (Ideogram 4.5 at high) and
// regenerate (Gemini 3 Pro), each paid method on the model the agency allows (an agency with Ideogram
// off regenerates instead of extending). A film's lengths (reedit) and shapes (reframe) are made from a
// Film node through its own sheet (phases 5 and 6: film.ts, filmJobs.ts, FilmSizesSheet.tsx).

import type { Aspect, Config, Provider, ProtectBox, SizeMethod } from '../contracts/types'
import { SHEETS } from '../contracts/load'
import { modelOn, type Sheets } from '../capabilities'
import { cropBox, safeFracs, type Fracs } from './crop'
import type { PlanRow } from './formats'

/** Methods built now, and the build each other one waits for. */
const RUNNABLE: ReadonlySet<SizeMethod> = new Set(['crop', 'layout', 'extend', 'regenerate'])
const WAITS_FOR: Partial<Record<SizeMethod, string>> = {
  nearest: 'a later build', reedit: 'the Film node\'s Make all sizes', reframe: 'the Film node\'s Make all sizes',
  relayout: 'the Art Director\'s layers (a later build)',
}
/** The methods a still can be changed to on its tile. */
export const STILL_METHODS = ['crop', 'extend', 'regenerate', 'layout'] as const
/** The methods that spend (a job on a provider, recorded with its cost in History). */
export const PAID: ReadonlySet<SizeMethod> = new Set(['extend', 'regenerate'])

export const METHOD_WORD: Record<SizeMethod, string> = {
  crop: 'Crop', extend: 'Extend', regenerate: 'Regenerate', layout: 'Layout', nearest: 'Nearest ratio', reedit: 'Re-edit', reframe: 'Reframe',
  relayout: 'Re-lay layers',
}

/** Below this share of the size filled by the master, an extend leaves the subject small: regenerate (Resize on canvas pictures). */
const REGENERATE_BELOW = 0.35
/**
 * The same, for Make all sizes (2026-11-03, art-director): lower, because a regenerate draws a new picture that rarely
 * matches the master, so it is the last resort; an extend keeps the master's own pixels.
 */
export const SET_REGENERATE_BELOW = 0.25
/**
 * An extend grows the picture in steps of at most EXTEND_STEP_GROWTH, at most EXTEND_STEPS_MAX of them (relay/formats.py
 * steps_needed and extend_fits: the same numbers). Past that (16:9 to 9:16 is 3.2 times) the bands were seeded with
 * mirrored shapes the model kept, four suns stacked (UAT round 4 S1-1): it is not an extend, it is a Redraw at that shape.
 */
const EXTEND_STEP_GROWTH = 0.35
export const EXTEND_STEPS_MAX = 3

/** How many extend steps of at most 35 % reach `target` from `master` (uncapped; 1 for the same shape). */
export function extendSteps(master: Aspect, target: Aspect): number {
  const grow = 1 / filled(master, target)
  if (grow <= 1.0001) return 1
  return Math.max(1, Math.ceil(Math.log(grow) / Math.log(1 + EXTEND_STEP_GROWTH) - 1e-9))
}

/** Whether an extend reaches `target` in at most three steps of 35 % (16:9 to 21:9, 1:1 or 4:5 does; to 9:16 does not). */
export const extendFits = (master: Aspect, target: Aspect): boolean => extendSteps(master, target) <= EXTEND_STEPS_MAX

/** A display banner this long or this tall is laid out on a brand colour field. */
const STRIP = 3

export interface Master { w: number; h: number; media: 'image' | 'video' }

export interface MethodChoice {
  /** The method the rule table picks. */
  method: SizeMethod
  /** What is made now: the method itself when built, else crop for a still, else nothing. */
  now: SizeMethod | null
  /** Why it is not made as itself now ("Extend needs phase 4"), or why the row cannot be made. */
  waits?: string
  /** The row cannot be made from this master at all (a film from a still). */
  unavailable?: string
  /** The crop keeps every protected box in the safe area. */
  fits: boolean
}

type ResizeSpec = { model: string; label?: string; method?: SizeMethod; alternates?: { model: string; label?: string; method?: SizeMethod }[] }

/** The model a paid method runs on, in the tray's and the tile's words ("Ideogram 4.5"). */
export interface MethodModel { provider: Provider; model: string; label: string }

/**
 * The model each paid method runs on for this agency: on the first provider the config routes resize
 * to, the op's own model or its alternate whose method it is, when the agency allows its maker (the
 * relay picks the same: service._run_model). No config: Runway's sheet, every maker on.
 */
export function methodModels(config?: Pick<Config, 'routing' | 'allow'>, sheets: Sheets = SHEETS): Partial<Record<SizeMethod, MethodModel>> {
  const out: Partial<Record<SizeMethod, MethodModel>> = {}
  for (const provider of config ? config.routing.resize ?? [] : ['runway' as Provider]) {
    const spec = (sheets[provider]?.ops as Record<string, ResizeSpec | undefined> | undefined)?.resize
    for (const s of spec ? [spec, ...(spec.alternates ?? [])] : []) {
      if (!s.method || out[s.method] || !modelOn(sheets, provider, s.model, config?.allow)) continue
      out[s.method] = { provider, model: s.model, label: s.label ?? s.model }
    }
  }
  return out
}

/** Every model each paid method may run on for this agency, the default first (methodModels' choice), then the
 *  alternates for the same method in the sheet's order (features/art-director.clan, slice D: Gemini 3.1 Flash beside
 *  Gemini 3 Pro for regenerate, the planner picking per shape). */
export function methodModelChoices(config?: Pick<Config, 'routing' | 'allow'>, sheets: Sheets = SHEETS): Partial<Record<SizeMethod, MethodModel[]>> {
  const out: Partial<Record<SizeMethod, MethodModel[]>> = {}
  for (const provider of config ? config.routing.resize ?? [] : ['runway' as Provider]) {
    const spec = (sheets[provider]?.ops as Record<string, ResizeSpec | undefined> | undefined)?.resize
    for (const s of spec ? [spec, ...(spec.alternates ?? [])] : []) {
      if (!s.method || !modelOn(sheets, provider, s.model, config?.allow)) continue
      const list = (out[s.method] ??= [])
      if (!list.some((m) => m.model === s.model)) list.push({ provider, model: s.model, label: s.label ?? s.model })
    }
  }
  return out
}

/** A resize model in the Booth's words ("Gemini 3.1 Flash"): its label on the sheet that runs it, else its id. */
export function modelLabel(model: string, sheets: Sheets = SHEETS): string {
  for (const sheet of Object.values(sheets)) {
    const spec = (sheet?.ops as Record<string, ResizeSpec | undefined> | undefined)?.resize
    const hit = spec ? [spec, ...(spec.alternates ?? [])].find((s) => s.model === model) : undefined
    if (hit) return hit.label ?? model
  }
  return model
}

/** The methods the rule table may pick: the free ones and the paid ones the agency can run. */
export function availableMethods(models: Partial<Record<SizeMethod, MethodModel>> = methodModels()): Set<SizeMethod> {
  return new Set<SizeMethod>(['crop', 'layout', 'reedit', 'reframe', ...(Object.keys(models) as SizeMethod[])])
}

/** A method in the tray's and the tile's words: "Extend · Ideogram 4.5", "Crop". No price, and no "free" or "paid" (owner
 *  rule 2026-10-13, UAT round 4 S2-4: costs only in Decisions). */
export function methodWords(method: SizeMethod, models: Partial<Record<SizeMethod, MethodModel>>): string {
  if (PAID.has(method)) return models[method] ? `${METHOD_WORD[method]} · ${models[method]!.label}` : `${METHOD_WORD[method]} · off for your agency`
  return METHOD_WORD[method]
}

/** What Update sizes will do to one size, in its send tray's words (UAT 2026-12-07: the tray said "Regenerate · Gemini 3
 *  Pro" for sizes that were then re-laid free). With a layered master the planner picks per size before anything is
 *  made: re-laid from the layers or redrawn, unless the person chose the size's method. `paid`: it may spend (the
 *  tray's paid mark; no cost words in the tray, noPrices.test.ts). */
export function updateWords(size: { method: SizeMethod; method_by?: 'plan' | 'person'; media?: string }, layered: boolean,
  models: Partial<Record<SizeMethod, MethodModel>>): { words: string; paid: boolean } {
  if (layered && size.media === 'image' && size.method_by !== 'person') {
    const redraw = models.regenerate
    return redraw
      ? { words: `Planned first: ${METHOD_WORD.relayout}, or ${METHOD_WORD.regenerate} · ${redraw.label}`, paid: true }
      : { words: METHOD_WORD.relayout, paid: false }
  }
  return { words: methodWords(size.method, models), paid: PAID.has(size.method) }
}

/** The share of the size the master fills when extended to it (1: same shape). */
export function filled(master: Aspect, target: Aspect): number {
  const m = master.w / master.h
  const t = target.w / target.h
  return Math.min(m / t, t / m)
}

/** The safe area of a row as shares of its size. */
export function rowFracs(row: Pick<PlanRow, 'format'>): Fracs {
  const f = row.format
  return safeFracs(f.safe_area, f.delivery_px, { width: f.width, height: f.height, unit: f.unit })
}

export function aspectOf(row: Pick<PlanRow, 'format'>): Aspect {
  return { w: row.format.delivery_px.width, h: row.format.delivery_px.height }
}

const wait = (m: SizeMethod) => `${METHOD_WORD[m]} needs ${WAITS_FOR[m] ?? 'a later build'}`

/** The method for one row (approach D), and what is made now. */
export function methodFor(row: PlanRow, master: Master, protect: readonly ProtectBox[] | undefined, available: ReadonlySet<SizeMethod> = availableMethods(), masterLengthS?: number): MethodChoice {
  const target = aspectOf(row)
  if (row.media === 'video') {
    if (master.media !== 'video') return { method: 'reedit', now: null, unavailable: 'Films are made from the ad: select the Film node.', fits: false }
    const same = Math.abs(Math.log(master.w / master.h) - Math.log(target.w / target.h)) < 0.01
    const method: SizeMethod = same ? 'reedit' : 'reframe'
    if (same && masterLengthS && row.length_s && Math.abs(row.length_s - masterLengthS) < 0.5) return { method, now: null, waits: 'The ad itself', fits: true }
    return { method, now: null, waits: wait(method), fits: false }
  }
  if (master.media === 'video') return { method: 'crop', now: null, unavailable: 'Stills are made from a key visual: select a frame or a picture.', fits: false }
  const r = target.w / target.h
  const { fits } = cropBox(master, target, protect, rowFracs(row))
  let method: SizeMethod
  if (row.format.kind === 'display' && (r >= STRIP || r <= 1 / STRIP) && available.has('layout')) method = 'layout'
  else if (fits || (!available.has('extend') && !available.has('regenerate'))) method = 'crop'
  else if ((filled(master, target) < SET_REGENERATE_BELOW || !extendFits(master, target)) && available.has('regenerate')) method = 'regenerate'
  else method = available.has('extend') && extendFits(master, target) ? 'extend' : 'regenerate'
  if (RUNNABLE.has(method) && (!PAID.has(method) || available.has(method))) return { method, now: method, fits }
  return { method, now: 'crop', waits: wait(method), fits }
}

/**
 * The method for one row of an Art Director set (owner, 2026-12-06): every still size is redrawn at its own shape
 * (regenerate), never a crop, an extend or a layout panel, and the planner picks the model for each. Films are as
 * methodFor says. An agency that cannot redraw (its makers off) gets methodFor's choice, so nothing is lost.
 */
export function setMethodFor(row: PlanRow, master: Master, protect: readonly ProtectBox[] | undefined, available: ReadonlySet<SizeMethod> = availableMethods(), masterLengthS?: number): MethodChoice {
  const rule = methodFor(row, master, protect, available, masterLengthS)
  if (row.media === 'video' || master.media === 'video' || rule.unavailable || !available.has('regenerate')) return rule
  return { method: 'regenerate', now: 'regenerate', fits: rule.fits }
}

/** The redraw models named in the make tray: the Art Director picks one of them per size and names it in the size's plan
 *  ("best of Gemini 3 Pro, Seedream 5.5 or Nano Banana 2.1"). Never a price. */
export function redrawWords(labels: readonly string[]): string {
  return labels.length <= 1 ? labels[0] ?? '' : `best of ${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}`
}

/** Auto on a loose picture (features/resize-selection.clan): a crop keeps at least this share of it. */
const AUTO_CROP_KEEPS = 0.8

/**
 * Auto for Resize… on canvas pictures, which have no protected boxes: the rule table's order. Crop when
 * the crop keeps most of the picture (it "fits"); else extend; regenerate where the picture would fill
 * under REGENERATE_BELOW of the shape (the subject must fill it), or when extend is off for the agency.
 */
export function autoMethod(master: Aspect, target: Aspect, available: ReadonlySet<SizeMethod> = availableMethods()): SizeMethod {
  const f = filled(master, target)
  if (f >= AUTO_CROP_KEEPS) return 'crop'
  if ((f < REGENERATE_BELOW || !extendFits(master, target)) && available.has('regenerate')) return 'regenerate'
  if (available.has('extend') && extendFits(master, target)) return 'extend'
  return available.has('regenerate') ? 'regenerate' : 'crop'
}
