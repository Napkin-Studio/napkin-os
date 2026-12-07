// Type as layers (features/campaign-formats.clan, phase 3): the brand line, the logo, supers and legal
// laid out per format by ONE pure function, from the Brand board (logo, palette, font) and the format's
// safe area. The relay draws the result over the crop (relay/typeset.py) and stitch over a film; no
// word or logo ever goes to a model. A size's Edit type changes are its layers overrides.
//
// The rules, per shape (r = width / height), all inside the safe area with a margin:
//   strip (r ≥ 3):        line on the left, logo on the right, legal under the line
//   tall strip (r ≤ 1/3): logo at the top, line in the middle, legal at the foot
//   landscape (r ≥ 1.2):  line at the lower left, logo at the lower right, legal along the foot
//   portrait and square:  logo at the top centre, line in the lower third, legal at the foot
// Type sizes are cap heights as a share of the size's height, never under the channel's minimum
// (OOH is read at a distance; print and display have a floor in pixels).
//
// A size made by layout (display banners, phase 4) is a brand colour field with the picture in a panel
// (layoutPanel): the type is laid out on the field beside the panel, never over the picture.

import type { Aspect, AssetRef, FormatChannel, FormatSet, Id, NamedRef, PlanBoxes, ProductionDocument, ProtectBox, PxBox, Region, Size, TypeLayer, TypeLayerKind, TypeLayerOverride } from '../contracts/types'
import type { DocumentStore } from '../doc/types'
import { logoRef } from '../jobs/assets'
import { brandClanOf } from '../brandClan/model'
import type { Relay } from '../relay'
import { cropBox, type Fracs } from './crop'
import { formatById } from './formats'
import { rowFracs } from './rules'
import { channelOfSize } from './make'
import { boxOnSize, headlineLayer, keepsOwnLogo, masterStack, relayoutCopy, sizeSpace, type MasterStack } from './relayout'

export interface BrandKit {
  /** The logo's asset and its shape. */
  logo?: { sha256: string; w: number; h: number }
  /** The words' colour: the palette's first light swatch, else white. */
  colour: string
  /** A layout's colour field: the palette's first dark swatch, else near black (the words stay light on it). */
  field: string
  font?: string
}

export interface LayoutIn {
  w: number
  h: number
  channel: FormatChannel
  kind?: string
  fracs: Fracs
  copy: { line?: string; legal?: string; supers?: string[] }
  brand: BrandKit
  overrides?: Partial<Record<TypeLayerKind, TypeLayerOverride>>
  /** What must stay (the set's protect boxes), in 0-1 of this size: the line and legal keep off it. */
  keep?: Region[]
  /** The size planner's boxes for the line and the logo (features/art-director.clan, slice C): they win over the rule's,
   *  a person's override wins over them, and keepOff may still move the line's off what must stay. */
  plan?: PlanBoxes
  /** A relaid size (UAT 2026-12-07, round 2: the 728x90's line was white on cream, over the carton): the boxes of the
   *  master's layers the size keeps, in 0-1 of the size. The line and the legal are set clear of them, in the largest
   *  free part of the safe area, and shrunk to fit it. */
  kept?: Region[]
  /** The size's plain background colour (#RRGGBB, the plan's background plain): the words take a colour that reads on
   *  it (WCAG contrast at least CONTRAST_MIN), the headline layer's own colour first, then the brand's. */
  ground?: string
  /** The master's headline lettering's own colour, when it was read. */
  ink?: string
}

/** A laid-out layer: the wire TypeLayer, with the logo's asset still a hash. */
export interface Laid extends Omit<TypeLayer, 'image'> { logo?: string; capPx?: number }

/** The smallest cap height a channel's type may have: a share of the size's height, and pixels. */
export const MIN_CAP: Record<FormatChannel, { frac: number; px: number }> = {
  ooh: { frac: 0.04, px: 12 }, social: { frac: 0.022, px: 18 }, print: { frac: 0.012, px: 20 }, display: { frac: 0, px: 9 }, film: { frac: 0.03, px: 20 },
}
/** An out-of-home line is read in 3 to 5 seconds: 7 words or fewer. */
export const OOH_WORDS = 7
/** The logo's clear space: this share of its own height free of type on every side. */
export const CLEAR = 0.25

const clamp01 = (b: Region): Region => {
  const x = Math.max(0, Math.min(1, b.x))
  const y = Math.max(0, Math.min(1, b.y))
  return { x, y, w: Math.max(0.001, Math.min(1 - x, b.w)), h: Math.max(0.001, Math.min(1 - y, b.h)) }
}

/** The least WCAG contrast ratio of the words on a plain background (AA for normal text). */
export const CONTRAST_MIN = 4.5

/** WCAG relative luminance of #RRGGBB (sRGB linearised); null for anything else. */
function relLum(hex: string): number | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) return null
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => {
    const c = parseInt(x, 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The WCAG contrast ratio of two #RRGGBB colours (1 to 21); 1 when either is not a colour. */
export function contrast(a: string, b: string): number {
  const la = relLum(a)
  const lb = relLum(b)
  if (la === null || lb === null) return 1
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** The words' colour on a plain ground: the first of `prefer` (the headline layer's own colour, the brand's dark, the
 *  brand's light) with at least CONTRAST_MIN against it, else near black or white, whichever reads better. */
export function inkOn(ground: string, prefer: readonly (string | undefined)[]): string {
  const hex = (x: string) => (x.startsWith('#') ? x : `#${x}`).toUpperCase()
  for (const c of prefer) if (c && relLum(c) !== null && contrast(c, ground) >= CONTRAST_MIN) return hex(c)
  return contrast('#141414', ground) >= contrast('#FFFFFF', ground) ? '#141414' : '#FFFFFF'
}

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return 0
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The brand kit from the Brand board's named references (logo, palette, typography). `at`: the node it is for (a film, a set
 *  of sizes): with no Brand board logo, the logo of the Brand Clan linked to it (or up the canvas) is used (owner 2026-11-24);
 *  a Brand board logo still wins. */
export function brandKit(d: ProductionDocument, at?: Id): BrandKit {
  const refs = Object.values(d.refs ?? {}) as NamedRef[]
  const logoRef = refs.find((r) => r.role === 'logo' && r.asset)
  const a = logoRef?.asset ? d.assets[logoRef.asset] : undefined
  const clan = !logoRef && at ? brandClanOf(d, at)?.node.logo : undefined
  const swatches = refs.filter((r) => r.role === 'palette').flatMap((r) => r.swatches ?? [])
  const light = swatches.map((s) => s.hex).find((hex) => luminance(hex) > 0.6)
  const dark = swatches.map((s) => s.hex).find((hex) => luminance(hex) < 0.25)
  const font = refs.find((r) => r.role === 'typography' && r.font?.family)?.font?.family
  const hex = (x: string) => (x.startsWith('#') ? x : `#${x}`).toUpperCase()
  return {
    ...(logoRef?.asset ? { logo: { sha256: logoRef.asset, w: a?.w ?? 400, h: a?.h ?? 160 } } : clan && d.assets[clan.sha256] ? { logo: { ...clan } } : {}),
    colour: light ? hex(light) : '#FFFFFF',
    field: dark ? hex(dark) : '#141414',
    ...(font ? { font } : {}),
  }
}

/** The cap height (as a share of the size's height) for a layer, at least the channel's minimum. */
function capFor(inp: Pick<LayoutIn, 'channel' | 'h'>, want: number, legal = false): number {
  const min = MIN_CAP[inp.channel]
  const floor = legal ? Math.max(6 / inp.h, 0.008) : Math.max(min.frac, min.px / inp.h)
  return Math.min(0.5, Math.max(want, floor))
}

/** Lay the type out for one size. Pure. */
export function layoutType(inp: LayoutIn): Laid[] {
  const { w, h, fracs, copy, brand, overrides = {} } = inp
  const r = w / h
  const [l, t, rt, b] = fracs
  const m = 0.035 * Math.min(w, h)
  // The safe box with a margin, in 0-1 of the size.
  const S = { x: l + m / w, y: t + m / h, w: 1 - l - rt - (2 * m) / w, h: 1 - t - b - (2 * m) / h }
  const out: Laid[] = []
  const line = copy.line?.trim()
  const legal = copy.legal?.trim()
  const lineCap = capFor(inp, r >= 3 ? 0.18 : r <= 1 / 3 ? 0.025 : inp.channel === 'ooh' ? 0.06 : 0.035)
  const legalCap = capFor(inp, r >= 3 ? 0.06 : 0.011, true)
  const lineH = (lineCap / 0.72) * 1.18 * (r >= 3 ? 1 : 2) // room for two lines, one on a strip
  const legalH = (legalCap / 0.72) * 1.18
  const logoAspect = brand.logo ? brand.logo.w / brand.logo.h : 2.5
  const push = (kind: TypeLayerKind, box: Region, extra: Partial<Laid>) => {
    const o = overrides[kind]
    if (o?.hidden) return
    const text = o?.text ?? extra.text
    if (kind !== 'logo' && !text) return
    const sizeFrac = extra.sizeFrac ? Math.min(0.5, extra.sizeFrac * (o?.scale ?? 1)) : undefined
    out.push({ ...extra, kind, box: clamp01(o?.box ?? box), ...(text ? { text } : {}), ...(sizeFrac ? { sizeFrac, capPx: sizeFrac * h } : {}) })
  }
  // Precedence: a person's override (push) > the plan's box > the rule's box.
  const planned = inp.plan
  // On a plain ground the words take a colour that reads on it (UAT 2026-12-07, round 2: white on cream).
  const ink = inp.ground ? inkOn(inp.ground, [inp.ink, brand.field, brand.colour]) : brand.colour
  const lineLayer = (box: Region, align: TypeLayer['align']) =>
    push('line', planned?.line ?? box, { text: line, sizeFrac: lineCap, colour: ink, align, weight: 'bold' })
  const legalLayer = (box: Region, align: TypeLayer['align']) =>
    push('legal', box, { text: legal, sizeFrac: legalCap, colour: ink, align })
  const logoLayer = (rule: Region, align: TypeLayer['align']) => {
    if (!brand.logo) return
    const box = planned?.logo ?? rule
    // The logo keeps its shape inside its box.
    const fit = Math.min((box.w * w) / logoAspect, box.h * h)
    const lw = (fit * logoAspect) / w
    const lh = fit / h
    const x = align === 'left' ? box.x : align === 'right' ? box.x + box.w - lw : box.x + (box.w - lw) / 2
    push('logo', { x, y: box.y + (box.h - lh) / 2, w: lw, h: lh }, { logo: brand.logo.sha256, align })
  }

  if (r >= 3) {
    lineLayer({ x: S.x, y: S.y, w: S.w * 0.62, h: legal ? S.h * 0.7 : S.h }, 'left')
    if (legal) legalLayer({ x: S.x, y: S.y + S.h * 0.72, w: S.w * 0.62, h: S.h * 0.28 }, 'left')
    logoLayer({ x: S.x + S.w * 0.7, y: S.y + S.h * 0.15, w: S.w * 0.3, h: S.h * 0.7 }, 'right')
  } else if (r <= 1 / 3) {
    logoLayer({ x: S.x, y: S.y, w: S.w, h: Math.min(S.h * 0.12, ((S.w / logoAspect) * w) / h) }, 'centre')
    lineLayer({ x: S.x, y: S.y + S.h * 0.35, w: S.w, h: S.h * 0.3 }, 'centre')
    legalLayer({ x: S.x, y: S.y + S.h - legalH * 3, w: S.w, h: legalH * 3 }, 'centre')
  } else if (r >= 1.2) {
    const logoH = Math.min(S.h * 0.14, ((S.w * 0.2) / logoAspect) * (w / h))
    const foot = legal ? legalH * 1.6 : 0
    lineLayer({ x: S.x, y: S.y + S.h - foot - lineH, w: S.w * 0.62, h: lineH }, 'left')
    if (legal) legalLayer({ x: S.x, y: S.y + S.h - foot, w: S.w * 0.62, h: foot }, 'left')
    logoLayer({ x: S.x + S.w * 0.74, y: S.y + S.h - foot - logoH, w: S.w * 0.26, h: logoH }, 'right')
  } else {
    const logoH = Math.min(S.h * 0.08, ((S.w * 0.4) / logoAspect) * (w / h))
    logoLayer({ x: S.x, y: S.y, w: S.w, h: logoH }, 'centre')
    const foot = legal ? legalH * 2.4 : 0
    lineLayer({ x: S.x, y: S.y + S.h - foot - lineH * 1.1, w: S.w, h: lineH }, 'centre')
    if (legal) legalLayer({ x: S.x, y: S.y + S.h - foot, w: S.w, h: foot }, 'centre')
  }
  const laid = keepOff(out, S, inp.keep, overrides)
  return inp.kept?.length ? clearOfKept(laid, S, inp.kept, overrides, w, h) : laid
}

/** The largest part of the safe box S clear of every blocker (all in 0-1), or null when none is at least `least` of S's
 *  width and height. Candidates are the rectangles between the blockers' edges, so the answer is a maximal free one. */
export function freeArea(S: Region, blockers: readonly Region[], least = 0.08): Region | null {
  const inS = blockers.map((b) => ({ x: Math.max(S.x, b.x), y: Math.max(S.y, b.y), x2: Math.min(S.x + S.w, b.x + b.w), y2: Math.min(S.y + S.h, b.y + b.h) }))
    .filter((b) => b.x2 > b.x && b.y2 > b.y)
    .sort((a, b) => (b.x2 - b.x) * (b.y2 - b.y) - (a.x2 - a.x) * (a.y2 - a.y)).slice(0, 16)
  const xs = [...new Set([S.x, S.x + S.w, ...inS.flatMap((b) => [b.x, b.x2])])].sort((a, b) => a - b)
  const ys = [...new Set([S.y, S.y + S.h, ...inS.flatMap((b) => [b.y, b.y2])])].sort((a, b) => a - b)
  let best: Region | null = null
  let area = 0
  for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
    const x = xs[i], x2 = xs[j]
    if (x2 - x < S.w * least) continue
    for (let k = 0; k < ys.length; k++) for (let m = k + 1; m < ys.length; m++) {
      const y = ys[k], y2 = ys[m]
      const a = (x2 - x) * (y2 - y)
      if (y2 - y < S.h * least || a <= area) continue
      if (inS.some((b) => b.x < x2 && x < b.x2 && b.y < y2 && y < b.y2)) continue
      best = { x, y, w: x2 - x, h: y2 - y }
      area = a
    }
  }
  return best
}

/** A relaid size's line and legal clear of the layers it keeps (and of the laid logo): a box the rule or the plan put
 *  over a kept layer moves to the largest free part of the safe area (the line above, the legal under it when both
 *  move), its cap shrunk to the box; a box a person placed stays. With no free part, it stays where it was (the checks
 *  flag it). */
export function clearOfKept(laid: Laid[], S: Region, kept: readonly Region[], overrides: LayoutIn['overrides'] = {}, w = 1, h = 1): Laid[] {
  const moving = laid.filter((l) => (l.kind === 'line' || l.kind === 'legal') && !overrides?.[l.kind]?.box && kept.some((k) => hits(l.box, k)))
  if (!moving.length) return laid
  const pad = 0.02 * Math.min(1, w / h) // a small gap from the kept layers, in 0-1 of the width's share
  const blockers = [...kept, ...laid.filter((l) => !moving.includes(l)).map((l) => l.box)]
    .map((b) => ({ x: b.x - pad, y: b.y - pad * (w / h), w: b.w + 2 * pad, h: b.h + 2 * pad * (w / h) }))
  const free = freeArea(S, blockers)
  if (!free) return laid
  const both = moving.length === 2
  const boxOf = (kind: TypeLayerKind): Region => !both ? free
    : kind === 'line' ? { ...free, h: free.h * 0.72 } : { ...free, y: free.y + free.h * 0.74, h: free.h * 0.26 }
  return laid.map((l) => {
    if (!moving.includes(l)) return l
    const box = boxOf(l.kind)
    // One line at most the box's height (cap 0.72 of the em, 1.18 leading); the relay shrinks it further to fit the width.
    const most = (box.h / 1.18) * 0.72
    const sizeFrac = l.sizeFrac ? Math.min(l.sizeFrac, most) : undefined
    return { ...l, box, ...(sizeFrac ? { sizeFrac, capPx: sizeFrac * h } : {}) }
  })
}

const hits = (a: Region, b: Region) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The line and legal keep off what must stay (QA 2026-11-17: the brand line ran across the woman's chest on
 *  Reels, 300x250 and 1:1). A layer the rule placed over a kept box moves to the mirror band of the safe area
 *  (bottom to top), when that is clear; a box a person placed (an override) stays where they put it. What
 *  still covers it is flagged by the subject check (checks.ts). */
export function keepOff(laid: Laid[], S: Region, keep: Region[] | undefined, overrides: LayoutIn['overrides'] = {}): Laid[] {
  if (!keep?.length) return laid
  return laid.map((l) => {
    if (l.kind === 'logo' || overrides?.[l.kind]?.box || !keep.some((k) => hits(l.box, k))) return l
    const mirrored: Region = { ...l.box, y: S.y + (S.y + S.h) - (l.box.y + l.box.h) }
    return keep.some((k) => hits(mirrored, k)) || laid.some((o) => o !== l && hits(mirrored, o.box)) ? l : { ...l, box: mirrored }
  })
}

/** The set's protect boxes in 0-1 of a cropped size (a crop shows part of the master); none for a method
 *  whose picture is placed or drawn anew (their placement is the relay's). */
export function keepOf(set: FormatSet, size: Size): Region[] {
  const boxes = set.protect?.boxes ?? []
  const c = size.crop
  if (!boxes.length || !c || size.method !== 'crop' || !c.w || !c.h) return []
  return boxes.map((b) => ({ x: (b.x - c.x) / c.w, y: (b.y - c.y) / c.h, w: b.w / c.w, h: b.h / c.h }))
    .filter((r) => r.x < 1 && r.y < 1 && r.x + r.w > 0 && r.y + r.h > 0)
}

/**
 * Where the picture sits on a layout size's colour field, in 0-1 of the size: at the left end of a
 * banner strip (at most 40% of it), at the top of a tall one (at most 45%), else the larger part
 * (the left 55% of a landscape size, the top 60% of a portrait or square one). Its shape follows the
 * master's within those bounds, so the crop of the master inside it stays large.
 */
export function layoutPanel(size: Aspect, master: Aspect): Region {
  const r = size.w / size.h
  const m = master.w / master.h
  const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))
  if (r >= 3) return { x: 0, y: 0, w: Math.min((clamp(m, 1, 16 / 9) * size.h) / size.w, 0.4), h: 1 }
  if (r <= 1 / 3) return { x: 0, y: 0, w: 1, h: Math.min(size.w / clamp(m, 3 / 4, 4 / 3) / size.h, 0.45) }
  return r >= 1.2 ? { x: 0, y: 0, w: 0.55, h: 1 } : { x: 0, y: 0, w: 1, h: 0.6 }
}

/** The part of the master a layout size's panel shows: the subject-aware crop at the panel's shape. */
export function panelCrop(master: Aspect, size: Aspect, protect?: readonly ProtectBox[]): PxBox {
  const p = layoutPanel(size, master)
  return cropBox(master, { w: Math.max(1, Math.round(p.w * size.w)), h: Math.max(1, Math.round(p.h * size.h)) }, protect).crop
}

/** The safe area a layout's type keeps to: the format's, and clear of the panel. */
function besidePanel(fr: Fracs, panel: Region): Fracs {
  const [l, t, r, b] = fr
  return panel.h >= 0.999 ? [Math.max(l, panel.x + panel.w), t, r, b] : [l, Math.max(t, panel.y + panel.h), r, b]
}

/** The copy without the set's legal where the size's plan left it off (UAT 2026-12-07: a 96-sheet planned without its
 *  small print had it laid in large type), unless a person wrote the legal on this size. */
function withoutLegal(copy: { line?: string; legal?: string }, size: Size): { line?: string; legal?: string } {
  if (!copy.legal || !size.plan?.legalOff || size.plan.method !== size.method || size.layers?.legal?.text) return copy
  const { legal: _legal, ...rest } = copy
  void _legal
  return rest
}

/** The layout input for a size of a set. */
export function layoutInput(d: ProductionDocument, set: FormatSet, size: Size): LayoutIn {
  const f = formatById(size.format.format_id)
  const fracs: Fracs = f ? rowFracs({ format: f.format }) : [0, 0, 0, 0]
  const master = { w: set.master.w ?? 16, h: set.master.h ?? 9 }
  // A relaid size (features/delayering.clan, phase 2c): the poster's lettering stays pixels, so the type engine lays only
  // the words a person set as type; the master's own logo layer is kept, so the Brand logo is laid only without one.
  const ms = size.method === 'relayout' ? masterStack(d, set) : undefined
  const brand = brandKit(d, set.id)
  if (ms && keepsOwnLogo(ms)) delete brand.logo
  return {
    w: size.delivery.width, h: size.delivery.height, channel: channelOfSize(size), kind: f?.format.kind,
    fracs: size.method === 'layout' ? besidePanel(fracs, layoutPanel({ w: size.delivery.width, h: size.delivery.height }, master)) : fracs,
    copy: withoutLegal(ms ? relayoutCopy(ms, size.placed, set.copy?.line) : set.copy ?? {}, size), brand, overrides: size.layers, keep: keepOf(set, size),
    // The plan's boxes only for the method it planned (a method changed by hand is laid out by the rule).
    ...(size.plan?.boxes && size.plan.method === size.method ? { plan: size.plan.boxes } : {}),
    ...(ms ? relaidGround(ms, size) : {}),
  }
}

/** A relaid size's kept layers (0-1 of the size), its plain ground and the headline lettering's own colour. */
export function relaidGround(ms: MasterStack, size: Size): Pick<LayoutIn, 'kept' | 'ground' | 'ink'> {
  const sz = sizeSpace(size)
  const placed = size.placed?.stack_id === ms.stack.id ? size.placed : undefined
  const kept: Region[] = []
  for (const l of ms.layers) {
    if (l.kind === 'background' || l.visible === false || l.text?.as_type) continue
    const b = boxOnSize(ms.stack, l, placed, sz)
    if (b && b.w > 0 && b.h > 0) kept.push({ x: b.x / sz.w, y: b.y / sz.h, w: b.w / sz.w, h: b.h / sz.h })
  }
  const ink = headlineLayer(ms)?.text?.style?.colour
  return { ...(kept.length ? { kept } : {}), ...(placed?.fill ? { ground: placed.fill } : {}), ...(ink ? { ink } : {}) }
}

/** The wire layers for a size's resize job: the logo as an asset the relay can read. */
export async function layersFor(deps: { relay: Relay; doc: DocumentStore }, set: FormatSet, size: Size): Promise<TypeLayer[]> {
  const d = deps.doc.get()
  const out: TypeLayer[] = []
  for (const { logo, capPx: _cap, ...layer } of layoutType(layoutInput(d, set, size))) {
    void _cap
    if (layer.kind !== 'logo') {
      out.push(layer)
      continue
    }
    if (!logo) continue
    let image: AssetRef
    try {
      image = await logoRef(deps.relay, logo, d)
    } catch {
      continue // the logo is not in this browser: the size is made without it, and Jude says so
    }
    out.push({ ...layer, image })
  }
  return out
}
