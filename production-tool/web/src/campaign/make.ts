// Make all sizes (features/campaign-formats.clan): the format set and its sizes in the document, the
// Campaign board on the canvas, and a resize job per size on the relay: crop and layout free, extend and
// regenerate paid (phase 4, each its own job with its own reservation and History cost). Then the
// per-tile actions: Adjust crop, Lock, Change method, Redo, Edit type (drawn again on the size's plate,
// free), Update sizes, and the landing of each size.
//
// Writes: the board and the set are one person's step (the canvas's undoable transact, then the
// document as a system write, as nodes/make.ts does); a tile's Adjust crop, Lock and method are each
// one undo step (updateDoc); a landing is Wren's (landUpdate), never an undo step.

import { newUlidId, ranksBetween } from '../../../clan-store/src'
import type { AssetRef, DocAsset, FormatSet, InputMime, Job, JobInput, LayerBox, MasterCopy, Placement, RelayoutPlan, ModelChoice, PersonRef, PlanPicture, PlanSize, ProductionDocument, ProtectBox, PxBox, RefRole, Sha256, Size, SizeMethod, SizePlanEntry, SizePlanner } from '../contracts/types'
import { scopeOf } from '../model/scope'
import { refName } from '../model/selectors'
import { SHEETS } from '../contracts/load'
import type { CanvasAdapter, CanvasElement } from '../canvas/core/canvasAdapter'
import { isBoard } from '../canvas/boards/boards'
import { landUpdate, systemUpdate, updateDoc } from '../doc/store'
import type { DocumentStore } from '../doc/types'
import type { JobCtx } from '../doc/ui'
import { assetRef } from '../jobs/assets'
import { resolveMediaUrl } from '../lib/media'
import { getBlob, putBlobAs } from '../lib/blobs'
import { ensureVideoPosters } from '../lib/videoPoster'
import { landingWhy } from '../jobs/landing'
import type { JobRunner } from '../jobs/runner'
import type { Relay } from '../relay'
import { PAD } from './board'
import { cardSize } from './card'
import { masterLink } from './artDirector'
import { cropBox, previewSize } from './crop'
import { printSpecOf } from './delivery'
import { channelOf, formatById, PACKS_VERSION, shortName, type PlanRow } from './formats'
import { currentMasterAsset, type MasterInfo } from './master'
import { aspectOf, PAID, rowFracs, type MethodChoice } from './rules'
import { fitOfSize, methodOffered, methodWhy } from './fit'
import { checksFor, flagged } from './checks'
import { lookOf } from './look'
import { brandKit, layersFor, layoutPanel, panelCrop } from './layout'
import { splitThenPlan } from './masterLayers'
import { layeredStack, masterStack, personHidden, personPlaced, placementFromPlan, redrawsBackground, resetToPlan, wireStack, type MasterStack } from './relayout'
import { purposeOf } from '../model/purpose'

export const FRAME_PAD = 32
export const FRAME_TOP = 48

export interface CampaignDeps {
  canvas: CanvasAdapter
  doc: DocumentStore
  runner: JobRunner
  relay: Relay
}

/** What sending a size needs (the image editor sends one without the canvas). */
export type SendDeps = Pick<CampaignDeps, 'doc' | 'runner' | 'relay'>

/** Edited by hand in the image editor (slice B): Update sizes, What must stay and the other remakes leave it alone
 *  unless the person says so. */
export const isEdited = (s: Pick<Size, 'edited'>) => !!s.edited

/** A row of the send tray as Send makes it: the format, the rule's choice, ticked or not. */
export interface TrayRow extends PlanRow { pick: MethodChoice; on: boolean }

export interface MakeRequest {
  master: MasterInfo
  plan: { kind: 'plan' | 'pack'; id: string; lengths_s?: number[] }
  protect: { boxes: ProtectBox[]; keep_middle?: boolean }
  /** The words every size lays out (type layers). */
  copy?: { line?: string; legal?: string }
  rows: TrayRow[]
  /** The canvas element of the master, to place the board beside it. */
  near?: CanvasElement
  /** The methods the agency can run (rules.availableMethods of its models): what the planner may choose from. */
  available?: ReadonlySet<SizeMethod>
  /** The size planner the person chose (features/art-director.clan, decision A), kept on the set. */
  planner?: SizePlanner
  /** flags.layers (features/delayering.clan): a split master's sizes may be re-laid from its layers. */
  layers?: boolean
  /** Split the master into layers first (UAT 2026-12-07, finding 3; with `layers`): the split and its read run before the
   *  plan, so the planner gets the stack and picks re-lay or redraw per size at Make. */
  splitFirst?: { max: number; words?: string }
  /** What Make is doing now, for the sheet's button while it waits (UAT 2026-12-07: it sat on "Starting…" ~80 s). */
  onStage?(stage: MakeStage): void
}

/** What Make is doing, in the sheet's words. */
export type MakeStage = { kind: 'splitting' } | { kind: 'planning'; sizes: number; by: 'claude' | 'rules' }

type Box = { x: number; y: number; w: number; h: number }

export function channelOfSize(s: Size) {
  if (s.media === 'video') return 'film'
  const f = formatById(s.format.format_id)
  const c = f ? channelOf(f.format) : 'social'
  return c === 'film' ? 'social' : c
}

/** The sizes of a set, in rank order. */
export function sizesOf(d: ProductionDocument, setId: string): Size[] {
  return Object.values(d.sizes ?? {}).filter((s) => s.set_id === setId).sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
}

/**
 * Where a new board goes: clear of everything on the canvas (owner bug 2026-10-16: two Campaign boards
 * from different masters landed on top of each other). Level with the master (else the top board),
 * at the nearest x where its whole box overlaps nothing; never on another board or picture.
 */
export function placeBoard(els: readonly CanvasElement[], near: CanvasElement | undefined, w: number, h: number, gap = 96): Box {
  const alive = els.filter((e) => !e.isDeleted && e.type !== 'arrow')
  const frames = alive.filter((e) => isBoard(e))
  const y = Math.round(near ? near.y : frames.length ? Math.min(...frames.map((f) => f.y)) : 0)
  let x = Math.round(near ? near.x + near.width + gap : 0)
  const hits = (x0: number) => alive.filter((e) => e.x < x0 + w + gap && e.x + e.width + gap > x0 && e.y < y + h + gap && e.y + e.height + gap > y)
  for (let i = 0; i < 200; i++) {
    const hit = hits(x)
    if (!hit.length) break
    x = Math.round(Math.max(...hit.map((e) => e.x + e.width)) + gap)
  }
  return { x, y, w, h }
}

/** The safe area copied onto a size, when its format has one. */
function sizeFromRow(row: TrayRow, setId: string, rank: string, master: MasterInfo, protect: ProtectBox[]): Size {
  const f = row.format
  const method: SizeMethod = row.pick.now ?? row.pick.method
  const crop = method === 'layout' ? panelCrop(master, aspectOf(row), protect) : cropBox(master, aspectOf(row), protect, rowFracs(row)).crop
  const size: Size = {
    id: newUlidId('size'), v: 1, field_v: {}, set_id: setId, rank,
    format: { pack_id: row.pack.id, pack_version: PACKS_VERSION, format_id: f.id },
    aspect: { w: f.delivery_px.width, h: f.delivery_px.height },
    delivery: { ...f.delivery_px },
    ...(f.bleed_mm !== undefined ? { bleed_mm: f.bleed_mm } : {}),
    ...(f.safe_area ? { safe_area: structuredClone(f.safe_area) } : {}),
    method, media: row.media,
    ...(row.length_s ? { length_s: row.length_s } : {}),
  }
  if (row.media === 'image' && row.pick.now) {
    size.crop = crop
    size.crop_by = 'rule'
    size.from_asset = master.asset
    size.status = 'making'
  }
  return size
}

/**
 * Make all sizes: the set, its sizes and the Campaign board (one step of the person's), then a crop job
 * for every size that can be made now. Returns the set and the board's element.
 */
export async function makeAllSizes(deps: CampaignDeps, req: MakeRequest, by: PersonRef): Promise<{ setId: string; el: CanvasElement }> {
  const { canvas, doc } = deps
  const d = doc.get()
  const rows = req.rows.filter((r) => r.on && !r.pick.unavailable)
  if (!rows.length) throw new Error('Nothing to make: tick at least one size that can be made now.')
  const setId = newUlidId('fset')
  const set: FormatSet = {
    id: setId, v: 1, field_v: {},
    master: { kind: req.master.kind, id: req.master.id, asset: req.master.asset, w: req.master.w, h: req.master.h },
    pack: { pack_id: req.plan.id, pack_version: PACKS_VERSION },
    plan: { kind: req.plan.kind, id: req.plan.id, ...(req.plan.lengths_s?.length ? { lengths_s: req.plan.lengths_s } : {}) },
    protect: { boxes: req.protect.boxes, ...(req.protect.keep_middle ? { keep_middle: true } : {}) },
    ...(req.copy?.line?.trim() || req.copy?.legal?.trim() ? { copy: { ...(req.copy.line?.trim() ? { line: req.copy.line.trim() } : {}), ...(req.copy.legal?.trim() ? { legal: req.copy.legal.trim() } : {}) } } : {}),
    ...(req.planner ? { planner: req.planner } : {}),
  }
  const ranks = ranksBetween(null, null, rows.length)
  const sizes = rows.map((r, i) => sizeFromRow(r, setId, ranks[i], req.master, req.protect.boxes))
  for (const s of sizes) if (s.crop) s.checks = checksFor(s, set, d)
  // The Art Director node (round 2): one card beside the master, no Campaign board around it.
  const card = cardSize(sizes)
  const box = placeBoard(canvas.elements(), req.near, card.w, card.h)
  const el = canvas.node({ x: box.x, y: box.y, width: card.w, height: card.h, customData: { kind: 'format_set', id: setId } })
  canvas.transact((all) => [...all, el], { undoable: true })
  await systemUpdate(doc, (x) => {
    x.format_sets[setId] = set
    const ml = masterLink(x, set.master, setId)
    if (ml) x.links[ml.id] = ml
    for (const s of sizes) x.sizes[s.id] = s
  }, `Art Director for ${req.master.label}: ${sizes.length} ${sizes.length === 1 ? 'format' : 'formats'}`)
  canvas.select([el.id])
  // The master goes up once before the sizes fan out (QA 2026-11-17).
  if (set.master.asset) await assetRef(deps.relay, set.master.asset, doc.get()).catch(() => undefined)
  const making = sizes.filter((s) => s.status === 'making').map((s) => s.id)
  // Split first (UAT 2026-12-07, finding 3): the sizes wait on the split; its read lands the stack, then they are planned
  // with it (masterLayers.planAfterSplit). A split that cannot be sent: planned as before, saying so.
  if (req.splitFirst && req.layers && req.master.media === 'image' && set.master.asset && making.length) {
    req.onStage?.({ kind: 'splitting' })
    try {
      if (await splitThenPlan(deps, setId, making, { ...req.splitFirst, available: req.available })) return { setId, el }
    } catch (e) {
      console.warn('the master could not be split; planned without its layers', e)
      req.onStage?.({ kind: 'planning', sizes: making.length, by: req.planner ? 'claude' : 'rules' })
      await planThenSend(deps, setId, making, by, req.available, req.layers, splitFell(e))
      return { setId, el }
    }
  }
  // Each size is planned first (slice C: Claude, or the rules), then made with its plan when the plan lands.
  req.onStage?.({ kind: 'planning', sizes: making.length, by: req.planner ? 'claude' : 'rules' })
  await planThenSend(deps, setId, making, by, req.available, req.layers)
  return { setId, el }
}

/** A picture the relay made (a size's plate), named as it is: never fitted or padded for sending. Its address at the media
 *  base when the relay has it, else the bytes in this browser (the relay knows them: no upload). */
async function plainRef(relay: CampaignDeps['relay'], sha: string, d: Pick<ProductionDocument, 'assets'>): Promise<AssetRef> {
  const mime = (d.assets[sha]?.mime ?? 'image/png') as InputMime
  const known = d.assets[sha]
  const at = (known?.origin === 'generated' || known?.origin === 'mock') ? await resolveMediaUrl(known) : null
  if (at) return { sha256: sha, url: at, mime }
  const blob = await getBlob(sha)
  if (!blob) return assetRef(relay, sha, d)
  const res = await relay.upload(blob, mime)
  return { sha256: res.sha256, url: res.url, mime }
}

/** The job input for one size: the master's clean plate, the shape, the crop (a layout's panel and
 *  colour field) and the type layers. `retype`: the size's own plate, drawn again with its type (free). */
async function sizeInput(deps: Pick<CampaignDeps, 'relay' | 'doc'>, set: FormatSet, size: Size, retype = false): Promise<JobInput> {
  const d = deps.doc.get()
  const layers = await layersFor(deps, set, size)
  const base = {
    aspect: { w: size.delivery.width, h: size.delivery.height },
    delivery: size.delivery,
    ...(size.safe_area ? { safeArea: size.safe_area } : {}),
  }
  const plate = retype && size.plate ? d.assets[size.plate] : undefined
  if (retype && size.plate) {
    const p = previewSize(size.delivery)
    const w = plate?.w ?? p.width
    const h = plate?.h ?? p.height
    return {
      ...base, image: await plainRef(deps.relay, size.plate, d),
      resize: { method: 'crop', masterSize: { w, h }, crop: { x: 0, y: 0, w, h }, previewMaxPx: 2048, ...(layers.length ? { layers } : {}) },
    }
  }
  const master = { w: set.master.w!, h: set.master.h! }
  const layout = size.method === 'layout'
  // A regenerate gets the master alone (owner, UAT 2026-12-06: a size already made sent beside it came back pasted into
  // the scene); the look across the set is checked once when each size lands (look_match).
  // The size planner's scene words and product place (slice C), for the method it planned: the relay wraps them.
  const planned = size.plan && size.plan.method === size.method && PAID.has(size.method) ? size.plan : undefined
  return {
    ...base,
    image: await assetRef(deps.relay, set.master.asset!, d),
    resize: {
      method: size.method,
      masterSize: master,
      ...(planned?.scene ? { scene: planned.scene } : {}),
      ...(planned?.product && size.method === 'regenerate' ? { product: planned.product } : {}),
      ...(set.protect?.boxes?.length ? { protect: set.protect.boxes } : {}),
      ...(size.crop && (size.method === 'crop' || layout) ? { crop: size.crop } : {}),
      ...(layout ? { panel: layoutPanel({ w: size.delivery.width, h: size.delivery.height }, master), background: brandKit(d).field } : {}),
      previewMaxPx: 2048,
      ...(layers.length ? { layers } : {}),
    },
  }
}

/**
 * Send one size: crop and layout are free on the relay, extend and regenerate are paid jobs (each its own
 * reservation, recorded with its cost in History). `retype`: only the type changed, so a paid size is
 * drawn again on its plate for free; a free size is simply made again. The size is marked making and
 * names the job.
 */
export async function sendSize(deps: SendDeps, setId: string, sizeId: string, _by?: PersonRef, opts: { retype?: boolean } = {}): Promise<string | null> {
  const d = deps.doc.get()
  const set = d.format_sets[setId]
  const size = d.sizes[sizeId]
  if (!set || !size || size.media !== 'image' || !['crop', 'layout', 'extend', 'regenerate', 'relayout'].includes(size.method)) return null
  layersOnly.delete(sizeId)
  // A relaid size is composed again from the layers, unless it was edited by hand and only its type changed: then, as for
  // any method, its type is drawn again on the edited plate.
  if (size.method === 'relayout' && !(opts.retype && size.edited && size.plate)) return sendRelayout(deps, set, size)
  // A size edited by hand (slice B) is always drawn again on its edited plate, whatever its method: a crop made again
  // from the master would wipe the edit.
  const retype = !!opts.retype && !!size.plate && (PAID.has(size.method) || !!size.edited)
  const input = await sizeInput(deps, set, size, retype)
  const jobId = newUlidId('job')
  await systemUpdate(deps.doc, (x) => {
    const s = x.sizes[sizeId]
    if (!s) return
    s.job_id = jobId
    s.status = 'making'
    // Made again from the master: the hand edit is no longer its picture (it stays among its versions).
    if (!retype) delete s.edited
  }, 'sync')
  // The model the plan chose for this shape (slice D): sent as the job's pick, which the relay checks against the method.
  const model = !retype && size.plan?.model && size.plan.method === size.method && PAID.has(size.method) ? size.plan.model : undefined
  const provider = model ? resizeProviderOf(model) : undefined
  await deps.runner.submit('resize', input, [], { for: 'size', setId, sizeId }, jobId, model && provider ? { provider, model } : undefined)
  return jobId
}

/**
 * A size re-laid from the master's layers (features/delayering.clan, phase 2c): composed on the relay for free from the
 * master's stack as the size places it (Size.placed), with the type engine's layers over it. When its plan asks for the
 * background redrawn at its shape and the size has none yet, that goes first: a paid resize of the background layer alone
 * (source background), which lands as Size.placed.background and then sends the size again (landSize).
 */
async function sendRelayout(deps: SendDeps, set: FormatSet, size: Size): Promise<string | null> {
  const d = deps.doc.get()
  const ms = masterStack(d, set)
  if (!ms) return null
  const placed = size.placed?.stack_id === ms.stack.id ? size.placed : undefined
  const bg = size.plan?.method === 'relayout' ? size.plan.relayout?.background : undefined
  const back = ms.layers.find((l) => l.kind === 'background')
  const jobId = newUlidId('job')
  const paidFirst = redrawsBackground(bg) && !!back && !placed?.background
  if (!paidFirst) composing.set(size.id, jobId)
  await systemUpdate(deps.doc, (x) => {
    const s = x.sizes[size.id]
    if (!s) return
    s.job_id = jobId
    s.status = 'making'
    delete s.edited
  }, 'sync')
  const shape = { aspect: { w: size.delivery.width, h: size.delivery.height }, delivery: size.delivery, ...(size.safe_area ? { safeArea: size.safe_area } : {}) }
  const purpose = { for: 'size' as const, setId: set.id, sizeId: size.id }
  if (paidFirst) {
    const model = size.plan?.model
    const provider = model ? resizeProviderOf(model) : undefined
    await deps.runner.submit('resize', {
      ...shape, image: await plainRef(deps.relay, back.asset, d),
      resize: { method: bg.method, source: 'background', masterSize: { w: ms.stack.w, h: ms.stack.h }, previewMaxPx: 2048, ...(bg.scene ? { scene: bg.scene } : {}) },
    }, [], purpose, jobId, model && provider ? { provider, model } : undefined)
    return jobId
  }
  const refs = new Map<string, AssetRef>()
  for (const l of ms.layers) if (l.visible !== false && !refs.has(l.asset)) refs.set(l.asset, await plainRef(deps.relay, l.asset, deps.doc.get()))
  const layers = await layersFor(deps, set, size)
  await deps.runner.submit('resize', {
    ...shape, image: await assetRef(deps.relay, set.master.asset!, deps.doc.get()),
    resize: {
      method: 'relayout', masterSize: { w: set.master.w ?? ms.stack.w, h: set.master.h ?? ms.stack.h }, previewMaxPx: 2048,
      stack: wireStack(ms, (sha) => refs.get(sha) ?? { sha256: sha, url: '', mime: 'image/png' }),
      ...(placed ? { placed } : {}), ...(layers.length ? { layers } : {}),
    },
  }, [], purpose, jobId)
  return jobId
}

// ── The size planner (features/art-director.clan, slice C) ─────────────────────────────────────────────────────
// Before the sizes are made, each channel's sizes (PLAN_CHUNK a job, the jobs in parallel) go to the relay's planner
// (resize step plan, free): Claude looks at the master and plans each size (method, model, scene words, where the line,
// the logo and the product go, the plan in words), or the rules answer when Claude is off. The plan lands on the sizes
// (Size.plan) through the document, so a reload loses nothing, and each size is then sent with it. A size waiting on its
// plan names the plan job (job_id), so a failed plan shows on it, with Try again (made by the rules).

/** Sizes in one plan job (relay sizeplan.py MAX_SIZES): Claude Opus 5.5 at medium plans two of a finished poster in
 *  22-30 s, inside the relay's 45 s a call; three took up to 43 s, six up to 70 s (scripts/size_plan_try.py, 2026-12-06).
 *  The relay takes up to 6 (relay-api input.resize.sizes maxItems). */
export const PLAN_CHUNK = 2
/** Redo with words: the person's words by plan job, kept on the size's plan when it lands (shown in the Booth). */
const askedNotes = new Map<string, string>()
/** What the plan's words must also say, by plan job (a split that failed before the plan: UAT 2026-12-07, finding 3). */
const planSaid = new Map<string, string>()

/** A plan's words with a sentence added, within the document's 600 characters (cut at a word). */
export function withSaid(words: string, said: string): string {
  const room = 600 - said.length - 1
  if (words.length <= room) return `${words} ${said}`
  return `${words.slice(0, room - 1).replace(/\s+\S*$/, '')}… ${said}`
}

/** The words a size's plan says when the master could not be split first. */
export function splitFell(e?: unknown): string {
  const why = e instanceof Error && e.message ? ` (${e.message.slice(0, 120)})` : ''
  return `The master could not be split into layers${why}, so this size was planned without them.`
}

/** The methods the planner may choose for a size (owner, 2026-12-06: every still size is redrawn at its own shape). A
 *  size made by redraw is offered regenerate alone, so the planner picks only its model. An older size made another way
 *  keeps its own method beside regenerate: a redraw planned for it is a suggestion the Booth offers through the send
 *  tray, never sent on its own (isSuggestion). Only what fits and the agency runs. */
export function planMethods(set: FormatSet, size: Size, available: ReadonlySet<SizeMethod> = new Set(['crop', 'layout', 'extend', 'regenerate']), layered = false): SizeMethod[] {
  const fit = fitOfSize(set, size, available)
  const redraw = available.has('regenerate') && (!fit || methodOffered(fit, 'regenerate'))
  // A layered master (features/delayering.clan, owner Q3): Claude picks per size, re-laid from the layers or redrawn; a
  // method the person chose over the plan's stays the size's only one.
  if (layered && size.media === 'image') {
    if (size.method_by === 'person' && (size.method === 'relayout' || size.method === 'regenerate')) return [size.method]
    return redraw ? ['relayout', 'regenerate'] : ['relayout']
  }
  if (size.method === 'relayout') return redraw ? ['regenerate'] : ['crop']
  if (size.method === 'regenerate' && redraw) return ['regenerate']
  const out = new Set<SizeMethod>([size.method])
  if (redraw) out.add('regenerate')
  return [...out].filter((m) => ['crop', 'layout', 'extend', 'regenerate'].includes(m))
}

/** One size as the planner reads it: its format, shape, safe area (0-1), how far away it is read, what it may use. */
export function planSize(set: FormatSet, size: Size, available?: ReadonlySet<SizeMethod>, layered = false): PlanSize {
  const f = formatById(size.format.format_id)
  const [l, t, r, b] = f ? rowFracs({ format: f.format }) : [0, 0, 0, 0]
  const readAt = f?.format.read_at
  return {
    sizeId: size.id, formatId: size.format.format_id, ...(f ? { name: shortName(f.format) } : {}), channel: channelOfSize(size) as PlanSize['channel'],
    delivery: { ...size.delivery }, safe: { x: l, y: t, w: Math.max(0.01, 1 - l - r), h: Math.max(0.01, 1 - t - b) },
    ...(readAt ? { readAt } : {}), ...methodsAndRule(planMethods(set, size, available, layered), size, layered),
  }
}

/** The rule for a planned size: relayout for a layered master's (unless the person chose), else its own method, always
 *  one of the methods it lists. */
function methodsAndRule(methods: SizeMethod[], size: Size, layered: boolean): { methods: SizeMethod[]; rule: SizeMethod } {
  const want: SizeMethod = layered && size.method_by !== 'person' ? 'relayout' : size.method
  return { methods, rule: methods.includes(want) ? want : methods[0]! }
}

/** The provider whose sheet runs `model` for resize (the plan names a model; the request names its provider). */
export function resizeProviderOf(model: string): ModelChoice['provider'] | undefined {
  for (const [provider, sheet] of Object.entries(SHEETS)) {
    const spec = (sheet?.ops as Record<string, { model?: string; alternates?: { model?: string }[] } | undefined> | undefined)?.resize
    if (spec && [spec, ...(spec.alternates ?? [])].some((s) => s.model === model)) return provider as ModelChoice['provider']
  }
  return undefined
}

/**
 * Plan these sizes of a set, then make them: one plan job per channel's chunk of at most PLAN_CHUNK, in parallel. Each
 * size is marked making and names its plan job until the plan lands (landSizePlan sends it). `notes`: Redo with words,
 * one size; the words go to the planner only. Returns the plan jobs' ids.
 */
export async function planSizes(deps: SendDeps, setId: string, sizeIds: readonly string[], opts: { notes?: string; available?: ReadonlySet<SizeMethod>; layers?: boolean } = {}): Promise<string[]> {
  const d = deps.doc.get()
  const set = d.format_sets[setId]
  if (!set?.master.asset || !set.master.w || !set.master.h) return []
  // The master's layers (features/delayering.clan, phase 2c; behind flags.layers): the planner may re-lay each size.
  const ms = layeredStack(d, set, !!opts.layers)
  const sizes = sizeIds.map((id) => d.sizes[id]).filter((s): s is Size => !!s && s.set_id === setId && s.media === 'image')
  if (!sizes.length) return []
  const byChannel = new Map<string, Size[]>()
  for (const s of sizes) byChannel.set(channelOfSize(s), [...(byChannel.get(channelOfSize(s)) ?? []), s])
  const chunks: Size[][] = []
  for (const group of byChannel.values()) for (let i = 0; i < group.length; i += PLAN_CHUNK) chunks.push(group.slice(i, i + PLAN_CHUNK))
  const jobs = chunks.map(() => newUlidId('job'))
  await systemUpdate(deps.doc, (x) => {
    chunks.forEach((chunk, i) => {
      for (const st of chunk) {
        const s = x.sizes[st.id]
        if (!s) continue
        layersOnly.delete(st.id)
        s.job_id = jobs[i]
        s.status = 'making'
      }
    })
  }, 'sync')
  const image = await assetRef(deps.relay, set.master.asset, deps.doc.get())
  const master = { w: set.master.w, h: set.master.h }
  // The reference pictures linked to the set, for the planner's eyes only (decision B): uploaded once, a failed one left out.
  const pictures = (await Promise.all(planPictures(deps.doc.get(), setId).map(async (p) => {
    try { return { asset: await assetRef(deps.relay, p.sha, deps.doc.get()), role: p.role, ...(p.label ? { label: p.label } : {}) } } catch { return undefined }
  }))).filter((p): p is PlanPicture => !!p)
  if (opts.notes?.trim() && chunks.length === 1 && chunks[0].length === 1) askedNotes.set(jobs[0], opts.notes.trim().slice(0, 600))
  await Promise.all(chunks.map((chunk, i) => deps.runner.submit('resize', {
    image, aspect: master, delivery: { width: master.w, height: master.h },
    resize: {
      step: 'plan', masterSize: master,
      ...(set.protect?.boxes?.length ? { protect: set.protect.boxes } : {}),
      sizes: chunk.map((s) => planSize(set, s, opts.available, !!ms)),
      ...(ms ? { stack: wireStack(ms) } : {}),
      ...(set.copy?.line || set.copy?.legal ? { copy: { ...set.copy } } : {}),
      ...(opts.notes?.trim() && chunk.length === 1 ? { notes: opts.notes.trim().slice(0, 600) } : {}),
      ...(set.planner ? { planner: set.planner } : {}),
      ...(pictures.length ? { pictures } : {}),
    },
  }, [], { for: 'size_plan', setId }, jobs[i])))
  return jobs
}

/** At most this many linked reference pictures go to the planner (the relay keeps the same: sizeplan.PICTURES_MAX). */
export const PLAN_PICTURES_MAX = 4

/** The reference pictures linked to the set (its own links first, then a board's or a key's), each once, not the master
 *  itself: what the planner looks at besides the master (features/art-director.clan, decision B). The image model never
 *  gets them. */
export function planPictures(d: ProductionDocument, setId: string): { sha: Sha256; role: RefRole; label?: string }[] {
  const master = d.format_sets[setId]?.master.asset
  const seen = new Set<string>(master ? [master] : [])
  const out: { sha: Sha256; role: RefRole; label?: string }[] = []
  const items = scopeOf(d, setId).filter((it) => it.kind === 'ref' && it.via !== 'mention' && !it.held)
  for (const it of [...items.filter((x) => x.via === 'link'), ...items.filter((x) => x.via !== 'link')]) {
    const r = d.refs?.[it.id]
    if (!r?.asset || seen.has(r.asset) || d.assets?.[r.asset]?.kind === 'video') continue
    seen.add(r.asset)
    out.push({ sha: r.asset, role: r.role, label: (r.label?.trim() || `@${refName(r)}`).slice(0, 80) })
    if (out.length >= PLAN_PICTURES_MAX) break
  }
  return out
}

/** A size whose plan would make it by a paid method while it was sent free: the plan's suggestion, offered in the
 *  Booth through the send tray, never sent on its own (owner, 2026-12-06). */
export function isSuggestion(s: Pick<Size, 'plan' | 'method' | 'media'>): boolean {
  return s.media === 'image' && !!s.plan && PAID.has(s.plan.method) && !PAID.has(s.method)
}

/** A plan entry written on its size (one landing write): the plan, and the method it chose with the crop it needs. */
export function applyPlan(d: ProductionDocument, jobId: string, e: SizePlanEntry, by: 'claude' | 'rules', notes?: string, at = new Date().toISOString()): Size | undefined {
  const s = d.sizes[e.sizeId]
  const set = s && d.format_sets[s.set_id]
  if (!s || !set || s.job_id !== jobId || s.media !== 'image') return undefined
  const prevRelayout = s.plan?.relayout
  s.plan = {
    words: e.words, method: e.method, ...(e.model ? { model: e.model } : {}), ...(e.scene ? { scene: e.scene } : {}),
    ...(e.boxes && (e.boxes.line || e.boxes.logo) ? { boxes: e.boxes } : {}), ...(e.legalOff ? { legalOff: true } : {}),
    ...(e.product ? { product: e.product } : {}),
    ...(e.relayout ? { relayout: e.relayout } : {}),
    ...(notes ? { notes } : {}), by, at,
  }
  // A relayout (features/delayering.clan, phase 2c): the plan's placements on the size, the person's kept (person > plan).
  const ms = e.relayout ? masterStack(d, set) : undefined
  if (e.relayout && ms) s.placed = placementFromPlan(s.placed, e.relayout, ms.stack.id, prevRelayout)
  // A method the person chose over the plan's stays (owner Q3: the method is overridable per size); a relayout needs the
  // master's stack. A paid plan for a size sent free is a suggestion: the size stays free until the person sends it
  // (isSuggestion).
  const takes = s.method_by !== 'person' && (e.method !== 'relayout' || !!ms)
  if (takes && e.method !== s.method && !isSuggestion(s) && ['crop', 'layout', 'extend', 'regenerate', 'relayout'].includes(e.method)) {
    const master = { w: set.master.w ?? 1, h: set.master.h ?? 1 }
    const shape = { w: s.delivery.width, h: s.delivery.height }
    const row = formatById(s.format.format_id)
    s.method = e.method
    if (e.method === 'layout') { s.crop = panelCrop(master, shape, set.protect?.boxes); s.crop_by = 'rule' }
    else if (e.method === 'crop' && (s.crop_by !== 'person' || !s.crop)) {
      s.crop = cropBox(master, shape, set.protect?.boxes, row ? rowFracs({ format: row.format }) : undefined).crop
      s.crop_by = 'rule'
    }
  }
  // Redo with words that asked for words on this size (owner, 2026-12-06; UAT: "Add text ... in bold" was not drawn):
  // the planner's words become this size's own line, laid by our type engine in the plan's line box, never drawn by the
  // image model. A line the person had hidden on this size is shown again: they asked for it.
  if (e.lineText?.trim()) {
    const { hidden: _hidden, ...line } = s.layers?.line ?? {}
    void _hidden
    s.layers = { ...s.layers, line: { ...line, text: e.lineText.trim() } }
  }
  s.checks = checksFor(s, set, d)
  return s
}

/** Plan these sizes, then make them; when the plan cannot be asked for (the relay is not reached), each is made by the
 *  rules at once, as before the planner. */
export async function planThenSend(deps: SendDeps, setId: string, ids: readonly string[], by?: PersonRef, available?: ReadonlySet<SizeMethod>, layers?: boolean, said?: string) {
  if (!ids.length) return
  try {
    const jobs = await planSizes(deps, setId, ids, { available, layers })
    if (said) for (const j of jobs) planSaid.set(j, said)
    if (jobs.length) return
  } catch (e) {
    console.warn('the sizes could not be planned; made by the rules', e)
  }
  for (const id of ids) void sendSize(deps, setId, id, by).catch((e) => console.warn('the size was not sent', e))
}

/** Redo with words (slice E): the person's words go to the planner for this one size only, which rewrites its plan; the
 *  size is then made again with it. The words never reach the image model. */
export async function redoWithWords(deps: SendDeps, sizeId: string, words: string, available?: ReadonlySet<SizeMethod>, layers?: boolean): Promise<string | null> {
  const size = deps.doc.get().sizes[sizeId]
  if (!size || size.media !== 'image' || !words.trim()) return null
  const [job] = await planSizes(deps, size.set_id, [sizeId], { notes: words, available, layers })
  return job ?? null
}

/** The master's own words, read by the planner off a finished design (owner, UAT 2026-12-06: a poster's type was
 *  dropped), become the set's line (and its legal, when the set has none) only when the set has no line yet: never over
 *  the person's words. Our type engine then lays the headline on every size, with the logo from the brand kit as
 *  before. True when it wrote. */
export function adoptMasterCopy(d: ProductionDocument, setId: string, read: MasterCopy | undefined): boolean {
  const set = d.format_sets[setId]
  const line = read?.line?.trim()
  if (!set || !line || set.copy?.line?.trim()) return false
  const legal = read?.legal?.trim()
  set.copy = { ...set.copy, line: line.slice(0, 200), ...(legal && !set.copy?.legal?.trim() ? { legal: legal.slice(0, 600) } : {}) }
  return true
}

/** The plan landed: each size still waiting on it gets its plan and is sent with it. */
export async function landSizePlan(deps: SendDeps, job: Job, ctx: { setId: string }, by?: PersonRef) {
  const plan = job.sizePlan
  if (!plan) return
  const d = deps.doc.get()
  const waiting = plan.sizes.filter((e) => d.sizes[e.sizeId]?.job_id === job.jobId)
  if (!waiting.length) return
  const asked = askedNotes.get(job.jobId)
  askedNotes.delete(job.jobId)
  const said = planSaid.get(job.jobId)
  planSaid.delete(job.jobId)
  await landUpdate(deps.doc, (x) => {
    adoptMasterCopy(x, ctx.setId, plan.masterCopy)
    for (const e of waiting) applyPlan(x, job.jobId, said ? { ...e, words: withSaid(e.words, said) } : e, plan.by, waiting.length === 1 ? asked : undefined)
  },
    landingWhy(deps.doc, job.jobId, `the plan of ${waiting.length} ${waiting.length === 1 ? 'size' : 'sizes'}`))
  for (const e of waiting) void sendSize(deps, ctx.setId, e.sizeId, by).catch((err) => console.warn('the size was not sent', err))
}

/** A size's result as its picture (Wren's landing): the typed preview, and the plate it was drawn on.
 *  A job the size no longer names is dropped. An upscale for delivery lands as the size's full file. */
export function applySize(d: ProductionDocument, job: Job, sizeId: string, plate?: DocAsset, look?: number): Size | undefined {
  const size = d.sizes[sizeId]
  const out = job.outputs?.[0]
  if (!size || !out) return undefined
  if (job.op === 'upscale') {
    if (size.full?.job_id !== job.jobId) return undefined
    size.full = { ...size.full, asset: out.sha256 }
    const p = job.print
    if (p) {
      size.full.print = {
        master: p.master.sha256, pdf: p.pdf.sha256, spec: p.spec, scale: p.scale, dpi: p.dpi, bleed_mm: p.bleedMm,
        colour: p.colour, profile: p.profile, trim_px: { ...p.trimPx }, bleed_px: { ...p.bleedPx }, file_px: { ...p.filePx },
      }
    } else delete size.full.print
    return size
  }
  if (size.job_id !== job.jobId) return undefined
  const set = d.format_sets[size.set_id]
  size.asset = out.sha256
  // A film size's file and its real length: the tile says that, not the length asked for (UAT round 4, R4-F8: "Film
  // 9:16 · 6 s" on a 4.5 s file).
  if (job.op === 'cutdown' && typeof out.durationS === 'number') {
    const had = d.assets[out.sha256]
    d.assets[out.sha256] = had ? { ...had, duration_s: out.durationS }
      : { sha256: out.sha256, kind: 'video', mime: 'video/mp4', origin: job.kind === 'mock' ? 'mock' : 'generated', job_id: job.jobId, duration_s: out.durationS,
        ...(out.w ? { w: out.w } : {}), ...(out.h ? { h: out.h } : {}), ...(job.kind !== 'mock' ? { rights: 'generated' as const } : {}) }
  }
  // An edited size keeps its edited picture as its plate (the type was drawn again on it): the relay's copy is the same
  // picture, and the size's version names this one.
  if (plate && !size.edited) {
    if (!d.assets[plate.sha256]) d.assets[plate.sha256] = plate
    size.plate = plate.sha256
  }
  if (job.resize?.crop && !size.crop) size.crop = job.resize.crop
  // What was measured when this picture landed (Jude reads it): the type layers the relay drew, and the look.
  const render: NonNullable<Size['render']> = {}
  if (typeof job.resize?.layers === 'number') render.drawn = job.resize.layers
  if (look !== undefined) render.look = Math.round(look * 1000) / 1000
  if (job.resize?.product) render.product = job.resize.product.state
  if (Object.keys(render).length) size.render = render
  else delete size.render
  if (set) size.checks = checksFor(size, set, d)
  size.status = flagged(size) ? 'look' : 'ready'
  return size
}

/** The plate of a size's result, kept in this browser (Edit type and Export at full size send it again). */
async function keepPlate(relay: CampaignDeps['relay'] | undefined, job: Job): Promise<DocAsset | undefined> {
  const p = job.resize?.plate
  if (!p) return undefined
  if (relay) {
    try {
      await putBlobAs(p.sha256, await relay.fetchOutput(p))
    } catch (e) {
      console.warn('the size\'s plate did not download', e)
    }
  }
  const a: DocAsset = { sha256: p.sha256, kind: 'image', mime: 'image/png', origin: job.kind === 'mock' ? 'mock' : 'generated', job_id: job.jobId }
  if (job.kind !== 'mock') a.rights = 'generated'
  if (p.w) a.w = p.w
  if (p.h) a.h = p.h
  if (p.bytes) a.bytes = p.bytes
  return a
}

/** The print package of an upscale for delivery (job.print: the PNG master and the CMYK PDF, both with the bleed), kept
 *  in this browser so Export at full size zips them (features/print-ready-48-sheet.clan). */
async function keepPrint(relay: CampaignDeps['relay'] | undefined, job: Job): Promise<DocAsset[]> {
  const p = job.print
  if (!p) return []
  const kept: DocAsset[] = []
  for (const [o, kind] of [[p.master, 'image'], [p.pdf, 'document']] as const) {
    if (relay) {
      try {
        await putBlobAs(o.sha256, await relay.fetchOutput(o))
      } catch (e) {
        console.warn('the print file did not download', e)
      }
    }
    const a: DocAsset = { sha256: o.sha256, kind, mime: o.mime as DocAsset['mime'], origin: job.kind === 'mock' ? 'mock' : 'generated', job_id: job.jobId }
    if (job.kind !== 'mock') a.rights = 'generated'
    if (o.w) a.w = o.w
    if (o.h) a.h = o.h
    if (o.bytes) a.bytes = o.bytes
    kept.push(a)
  }
  return kept
}

export async function landSize(store: DocumentStore, job: Job, ctx: Extract<JobCtx, { for: 'size' }>, relay?: CampaignDeps['relay'], send?: SendDeps) {
  const d = store.get()
  const s = d.sizes[ctx.sizeId]
  if (!s || (job.op === 'upscale' ? s.full?.job_id !== job.jobId : s.job_id !== job.jobId)) return d
  // A relaid size's own background (features/delayering.clan, phase 2c): kept as Size.placed.background, then the size is
  // composed from the layers on it (free).
  if (job.op === 'resize' && s.method === 'relayout' && job.resize && job.resize.method !== 'relayout') {
    const plate = await keepPlate(relay, job)
    const ms = masterStack(d, d.format_sets[s.set_id] ?? { master: { kind: 'picture', id: '' } } as FormatSet)
    const sha = plate?.sha256 ?? job.outputs?.[0]?.sha256
    if (!sha || !ms) return d
    const out = await landUpdate(store, (x) => {
      const z = x.sizes[ctx.sizeId]
      if (!z) return
      if (plate && !x.assets[plate.sha256]) x.assets[plate.sha256] = plate
      z.placed = { ...(z.placed?.stack_id === ms.stack.id ? z.placed : { stack_id: ms.stack.id, layers: {} }), background: sha }
    }, landingWhy(store, job.jobId, 'the background of the size'))
    if (send) await sendSize(send, s.set_id, s.id)
    return out
  }
  const f = formatById(s.format.format_id)
  const what = job.op === 'upscale' ? `the ${f?.format.name ?? s.format.format_id} file at full size` : `the ${f?.format.name ?? s.format.format_id} size`
  const plate = await keepPlate(relay, job)
  // Extend and regenerate redraw the picture: how far its look is from the master's (crop and layout keep the master's pixels).
  const look = plate && PAID.has(s.method) && d.format_sets[s.set_id]?.master.asset
    ? await lookOf(await getBlob(d.format_sets[s.set_id].master.asset!), await getBlob(plate.sha256)).catch(() => undefined)
    : undefined
  const printed = job.op === 'upscale' ? await keepPrint(relay, job) : []
  const landed = await landUpdate(store, (x) => {
    for (const a of printed) if (!x.assets[a.sha256]) x.assets[a.sha256] = a
    applySize(x, job, ctx.sizeId, plate, look)
  }, landingWhy(store, job.jobId, what))
  void ensureVideoPosters(store)
  return landed
}

// ── Update sizes without planning again (owner, 2026-12-07) ───────────────────────────────────────────────────────
// A layer of the master ticked off or on, or Set as type, changes what is drawn on each relaid size, not the master
// picture the planner read: the plans still hold. Update sizes lays those sizes out again from the layers with their own
// plans (free, no planner call), the redrawn background they have kept; a size whose master changed, or that has no plan,
// or whose What must stay changed since, is planned again as before. Which sizes went out of date by the layers alone is
// known in this browser (masterLayers.staleRelaid marks them); after a reload they are planned again, as before.

const layersOnly = new Set<string>()

/** These relaid sizes went out of date by a change to the master's layers alone (masterLayers.staleRelaid). */
export function staleByLayers(ids: Iterable<string>) {
  for (const id of ids) layersOnly.add(id)
}

/** An out-of-date relaid size whose plan still holds: made out of date by the master's layers alone, from the master the
 *  set has now, with its plan's placements of the master's stack, and nothing paid to draw (its redrawn background, when
 *  the plan asks for one, already its own). Update sizes lays it out again without planning. */
export function planHolds(d: ProductionDocument, set: FormatSet, s: Size, now: Sha256 | undefined, layers: boolean): boolean {
  if (s.media !== 'image' || s.method !== 'relayout' || s.locked || !layersOnly.has(s.id)) return false
  if (!now || s.from_asset !== now || set.master.asset !== now) return false
  const ms = layeredStack(d, set, layers)
  const plan = s.plan?.method === 'relayout' ? s.plan.relayout : undefined
  if (!ms || !plan || s.placed?.stack_id !== ms.stack.id) return false
  return !(redrawsBackground(plan.background) && !s.placed.background && ms.layers.some((l) => l.kind === 'background'))
}

/** Of these out-of-date sizes, the ones whose plans still hold (planHolds), by id. */
export function plansHolding(d: ProductionDocument, els: readonly CanvasElement[], set: FormatSet, sizes: readonly Size[], layers: boolean): Set<string> {
  const now = currentMasterAsset(d, els, set) ?? set.master.asset
  return new Set(sizes.filter((s) => planHolds(d, set, s, now, layers)).map((s) => s.id))
}

/** Sizes that are out of date: their master changed (and they are not locked), or they were marked stale. */
export function staleSizes(d: ProductionDocument, els: readonly CanvasElement[], setId: string): Size[] {
  const set = d.format_sets[setId]
  if (!set) return []
  const now = currentMasterAsset(d, els, set)
  return sizesOf(d, setId).filter((s) => !s.locked && s.media === 'image' && (s.status === 'stale' || (!!s.from_asset && !!now && s.from_asset !== now)))
}

/**
 * Update sizes: every out-of-date size that is not locked is made again from the master as it is now
 * (a person's crop kept), as one write, then sent. Locked sizes never change. A size edited by hand is
 * skipped (owner 2026-12-05) unless `withEdited` (Remake those too): the caller says how many were kept.
 */
export async function updateSizes(deps: CampaignDeps, setId: string, by: PersonRef, only?: readonly string[], opts: { withEdited?: boolean; available?: ReadonlySet<SizeMethod>; layers?: boolean } = {}): Promise<number> {
  const d = deps.doc.get()
  const set = d.format_sets[setId]
  if (!set) return 0
  const els = deps.canvas.elements()
  const now = currentMasterAsset(d, els, set) ?? set.master.asset
  // `only`: the sizes the person left ticked in the tray; the rest stay out of date.
  const stale = staleSizes(d, els, setId).filter((s) => (!only || only.includes(s.id)) && (opts.withEdited || !isEdited(s)))
  if (!stale.length) return 0
  // Relaid sizes out of date by the master's layers alone keep their plans: laid out again, never planned again.
  const holds = new Set(stale.filter((s) => planHolds(d, set, s, now, !!opts.layers)).map((s) => s.id))
  let dims = { w: set.master.w!, h: set.master.h! }
  const a = now ? d.assets[now] : undefined
  if (a?.w && a?.h) dims = { w: a.w, h: a.h }
  await updateDoc(deps.doc, (x) => {
    const s0 = x.format_sets[setId]
    if (!s0) return
    if (now && now !== s0.master.asset) {
      // A new picture of another size: protected boxes and people's crops scale with it.
      const kx = dims.w / (s0.master.w ?? dims.w)
      const ky = dims.h / (s0.master.h ?? dims.h)
      if (kx !== 1 || ky !== 1) {
        s0.protect = { ...s0.protect, boxes: (s0.protect?.boxes ?? []).map((b) => ({ ...b, x: b.x * kx, y: b.y * ky, w: b.w * kx, h: b.h * ky })) }
      }
      s0.master = { ...s0.master, asset: now, w: dims.w, h: dims.h }
    }
    for (const st of stale) {
      const s = x.sizes[st.id]
      if (!s) continue
      if (holds.has(st.id)) {
        s.status = 'making'
        continue
      }
      const row = formatById(s.format.format_id)
      if (s.crop_by !== 'person' || !s.crop || s.crop.x + s.crop.w > dims.w + 0.5 || s.crop.y + s.crop.h > dims.h + 0.5) {
        const fr = row ? rowFracs({ format: row.format }) : undefined
        const shape = { w: s.delivery.width, h: s.delivery.height }
        s.crop = s.method === 'layout' ? panelCrop(dims, shape, s0.protect?.boxes) : cropBox(dims, shape, s0.protect?.boxes, fr).crop
        s.crop_by = 'rule'
      }
      s.from_asset = now
      s.status = 'making'
    }
  }, `update ${stale.length} sizes of format_sets[${setId}]`)
  // The new master goes up once before the sizes fan out (QA 2026-11-17: one of eight failed with
  // UnidentifiedImageError while the others raced to upload it; jobs/assets.ts also shares an upload on the way).
  if (now) await assetRef(deps.relay, now, deps.doc.get()).catch(() => undefined)
  for (const id of holds) void sendSize(deps, setId, id, by).catch((e) => console.warn('the size was not sent', e))
  // A new master: each size is planned again from it (slice C), then made.
  await planThenSend(deps, setId, stale.filter((s) => !holds.has(s.id)).map((s) => s.id), by, opts.available, opts.layers)
  return stale.length
}

/**
 * Change what must stay, after the sizes exist (one undo step). Crop and layout sizes get the rule's crop for the new
 * boxes (a person's own crop is kept) and are made again, free. Extend and regenerate sizes are marked out of date: they
 * spend, so Update sizes asks first. Locked sizes never change. Jude's checks are worked out again for all of them.
 */
export async function setProtect(deps: CampaignDeps, setId: string, protect: { boxes: ProtectBox[]; keep_middle?: boolean }, by: PersonRef): Promise<{ again: number; stale: number; kept: number }> {
  const again: string[] = []
  const stale: string[] = []
  const kept: string[] = []
  await updateDoc(deps.doc, (x) => {
    const set = x.format_sets[setId]
    if (!set) return
    set.protect = { boxes: protect.boxes, ...(protect.keep_middle ? { keep_middle: true } : {}) }
    const dims = { w: set.master.w ?? 1, h: set.master.h ?? 1 }
    for (const s of sizesOf(x, setId)) {
      if (s.locked || s.media !== 'image') continue
      // Edited by hand: kept as it is (never made again from the master here); Update sizes says so and can remake it.
      if (isEdited(s)) {
        kept.push(s.id)
        s.checks = checksFor(s, set, x)
        continue
      }
      if (s.method === 'crop' || s.method === 'layout') {
        if (s.crop_by !== 'person' || !s.crop) {
          const row = formatById(s.format.format_id)
          const shape = { w: s.delivery.width, h: s.delivery.height }
          s.crop = s.method === 'layout' ? panelCrop(dims, shape, protect.boxes) : cropBox(dims, shape, protect.boxes, row ? rowFracs({ format: row.format }) : undefined).crop
          s.crop_by = 'rule'
        }
        s.status = 'making'
        again.push(s.id)
      } else if (s.asset) {
        s.status = 'stale'
        stale.push(s.id)
        layersOnly.delete(s.id) // the planner reads What must stay: a relaid size is planned again
      }
      s.checks = checksFor(s, set, x)
    }
  }, `change what must stay in format_sets[${setId}]: ${protect.boxes.length} marked`)
  for (const id of again) void sendSize(deps, setId, id, by).catch((e) => console.warn('the size was not sent', e))
  return { again: again.length, stale: stale.length, kept: kept.length }
}

/** Adjust crop: the person's crop for this size (one undo step), then the size is made again. */
export async function adjustCrop(deps: CampaignDeps, sizeId: string, crop: PxBox | null, by: PersonRef) {
  const d = deps.doc.get()
  const size = d.sizes[sizeId]
  const set = size && d.format_sets[size.set_id]
  if (!size || !set) return
  const row = formatById(size.format.format_id)
  const next = crop ?? cropBox({ w: set.master.w!, h: set.master.h! }, { w: size.delivery.width, h: size.delivery.height }, set.protect?.boxes, row ? rowFracs({ format: row.format }) : undefined).crop
  await updateDoc(deps.doc, (x) => {
    const s = x.sizes[sizeId]
    if (!s) return
    s.crop = next
    s.crop_by = crop ? 'person' : 'rule'
    s.checks = checksFor({ ...s, crop: next }, set, x)
  }, `${crop ? 'adjust the crop of' : 'reset the crop of'} sizes[${sizeId}]`)
  await sendSize(deps, size.set_id, sizeId, by)
}

// ── A relaid size shown at once, composed in this browser (owner, 2026-12-07) ────────────────────────────────────────
// A relaid size is the master's layers drawn as it places them, then its type: the browser holds the layers and the same
// compositor (layers/compose.ts, held to the relay's layercompose.py), so a hide, a show, a move or Reset to plan shows at
// once, composed here, while the relay makes the real file; its picture replaces the preview when it lands. The type is
// the relay's (typeset.py): the preview lays it with the browser's own type overlay (TypeOverlay, as Edit type does), the
// same layout the relay is sent. A size waiting on its plan, or on a paid background redraw, is not previewed: the
// browser cannot draw what is not decided or not made yet.

/** The compose job each relaid size was last sent (this browser): a size naming it is being laid out from the layers. */
const composing = new Map<string, string>()

export type BrowserPreview = 'updating' | 'stale'

/** What the browser shows for a relaid size: 'updating', composed here while the relay lays it out (the relay's picture
 *  replaces it); 'stale', out of date by the master's layers alone, composed here as Update sizes will lay it (it stays
 *  out of date); else null, its own picture. `ms`: the set's layered master stack (none: never previewed). */
export function browserPreview(d: ProductionDocument, set: FormatSet, s: Size, ms: MasterStack | undefined, opts: { stale?: boolean; now?: Sha256; layers?: boolean } = {}): BrowserPreview | null {
  if (!ms || s.media !== 'image' || s.method !== 'relayout' || isEdited(s)) return null
  if (s.placed && s.placed.stack_id !== ms.stack.id) return null
  const bg = s.plan?.method === 'relayout' ? s.plan.relayout?.background : undefined
  if (redrawsBackground(bg) && !s.placed?.background && ms.layers.some((l) => l.kind === 'background')) return null
  if (s.status === 'making') {
    if (!s.job_id) return null
    if (composing.get(s.id) === s.job_id) return 'updating'
    // Sent before this browser knew (a reload), or just placed and about to be sent (the size names its last job).
    const j = d.jobs?.[s.job_id]
    return j && purposeOf(j)?.for === 'size' ? 'updating' : null
  }
  if (opts.stale && !s.locked && planHolds(d, set, s, opts.now ?? set.master.asset, opts.layers ?? true)) return 'stale'
  return null
}

// ── Layers on a relaid size (features/delayering.clan, phase 2c): the person's placements ──────────────────────────
// Each is one undo step on Size.placed (by: person), then the size is composed again from the layers, free.

async function editPlaced(deps: SendDeps, sizeId: string, edit: (prev: Placement | undefined, stackId: string, plan?: RelayoutPlan) => Placement, action: string): Promise<string | null> {
  const d = deps.doc.get()
  const size = d.sizes[sizeId]
  const set = size && d.format_sets[size.set_id]
  const ms = set && masterStack(d, set)
  if (!size || !set || !ms || size.method !== 'relayout' || size.locked) return null
  await updateDoc(deps.doc, (x) => {
    const s = x.sizes[sizeId]
    if (!s) return
    s.placed = edit(s.placed, ms.stack.id, s.plan?.relayout)
    s.checks = checksFor(s, set, x)
    // Laid out again at once: the browser composes the new placement (browserPreview) until the relay's picture lands.
    s.status = 'making'
  }, action)
  return sendSize(deps, size.set_id, sizeId)
}

/** A layer dragged or scaled on a size (the layer stage's Moved; the angle stays the master's). */
export const placeLayersOnSize = (deps: SendDeps, sizeId: string, moved: readonly { id: string; box: LayerBox }[]) =>
  editPlaced(deps, sizeId, (p, id) => personPlaced(p, id, moved), `place ${moved.length} ${moved.length === 1 ? 'layer' : 'layers'} on sizes[${sizeId}]`)

/** The eye on "Layers on this size": hidden or shown on this size alone. */
export const hideLayerOnSize = (deps: SendDeps, sizeId: string, layerId: string, hidden: boolean) =>
  editPlaced(deps, sizeId, (p, id, plan) => personHidden(p, id, layerId, hidden, plan), `${hidden ? 'hide' : 'show'} stack_layers[${layerId}] on sizes[${sizeId}]`)

/** Reset to plan: one layer, or every layer the person placed, back to the plan's place (the rule's where it has none). */
export const resetSizeToPlan = (deps: SendDeps, sizeId: string, layerId?: string) =>
  editPlaced(deps, sizeId, (p, id, plan) => resetToPlan(p, plan, id, layerId), `reset ${layerId ? `stack_layers[${layerId}]` : 'the layers'} of sizes[${sizeId}] to the plan`)

/** Lock or unlock a size (one undo step). */
export function setLocked(store: DocumentStore, sizeId: string, locked: boolean) {
  return updateDoc(store, (x) => {
    const s = x.sizes[sizeId]
    if (!s) return
    if (locked) s.locked = true
    else delete s.locked
  }, `${locked ? 'lock' : 'unlock'} sizes[${sizeId}]`)
}

/**
 * Change method on a tile (one undo step), then the size is made again with it: crop and layout free,
 * extend and regenerate paid (the tile's send tray names the model first). A crop or a layout gets the
 * rule's crop for its shape; the person's own crop is kept for a crop.
 */
export async function changeMethod(deps: CampaignDeps, sizeId: string, method: SizeMethod, by: PersonRef) {
  const d = deps.doc.get()
  const size = d.sizes[sizeId]
  const set = size && d.format_sets[size.set_id]
  if (!size || !set || size.media !== 'image' || size.method === method) return null
  // Never send a method that will fail (UAT 2026-11-22: Extend at 4:1 from a 4:5 master was refused by the relay after it was chosen).
  const fit = method === 'relayout' ? undefined : fitOfSize(set, size)
  if (fit && !methodOffered(fit, method)) throw new Error(methodWhy(fit, method) ?? `${method} cannot run for this size.`)
  const ms = method === 'relayout' ? masterStack(d, set) : undefined
  if (method === 'relayout' && !ms) throw new Error('Split the master into layers first.')
  const master = { w: set.master.w!, h: set.master.h! }
  const shape = { w: size.delivery.width, h: size.delivery.height }
  const row = formatById(size.format.format_id)
  await updateDoc(deps.doc, (x) => {
    const s = x.sizes[sizeId]
    if (!s) return
    s.method = method
    if (method === 'layout') {
      s.crop = panelCrop(master, shape, set.protect?.boxes)
      s.crop_by = 'rule'
    } else if (method === 'crop' && (s.crop_by !== 'person' || !s.crop)) {
      s.crop = cropBox(master, shape, set.protect?.boxes, row ? rowFracs({ format: row.format }) : undefined).crop
      s.crop_by = 'rule'
    }
    if (ms && s.placed?.stack_id !== ms.stack.id) {
      s.placed = s.plan?.relayout ? placementFromPlan(undefined, s.plan.relayout, ms.stack.id) : { stack_id: ms.stack.id, layers: {} }
    }
    // The person's choice over the plan's (owner Q3): a new plan keeps it. Back to the plan's own method: the plan's again.
    if (s.plan && s.plan.method !== method) s.method_by = 'person'
    else delete s.method_by
    s.from_asset = set.master.asset
    s.checks = checksFor(s, set, x)
  }, `change the method of sizes[${sizeId}] to ${method}`)
  return sendSize(deps, size.set_id, sizeId, by)
}

/**
 * Export at full size, one size: Magnific upscales its plate at `scale` (Rhea's job, paid, its cost in
 * History) and the relay draws the type again at the delivery size. The size keeps the job as its
 * full file in the making; it lands as size.full.asset.
 */
export async function upscaleForDelivery(deps: CampaignDeps, sizeId: string, scale: 4 | 8): Promise<string | null> {
  const d = deps.doc.get()
  const size = d.sizes[sizeId]
  const set = size && d.format_sets[size.set_id]
  if (!size || !set || !size.plate || !size.asset) return null
  const p = previewSize(size.delivery)
  const layers = await layersFor(deps, set, size)
  const input: JobInput = {
    image: await plainRef(deps.relay, size.plate, d), scale,
    aspect: { w: d.assets[size.plate]?.w ?? p.width, h: d.assets[size.plate]?.h ?? p.height },
    delivery: size.delivery, ...(layers.length ? { layers } : {}),
  }
  const print = printSpecOf(size)
  if (print) input.print = print
  const jobId = newUlidId('job')
  const from = size.asset
  await systemUpdate(deps.doc, (x) => {
    const s = x.sizes[sizeId]
    if (s) s.full = { from, job_id: jobId, scale }
  }, 'sync')
  await deps.runner.submit('upscale', input, [], { for: 'size', setId: size.set_id, sizeId }, jobId)
  return jobId
}

/** Redo: another take of a paid size with the same method (a new job, its own cost in History). */
export function redoSize(deps: CampaignDeps, sizeId: string, by: PersonRef) {
  const size = deps.doc.get().sizes[sizeId]
  if (!size || !PAID.has(size.method)) return Promise.resolve(null)
  return sendSize(deps, size.set_id, sizeId, by)
}

export const BOARD_PAD = PAD

/** A size's length as the tile says it: its film's real length once made (to the tenth), else the length asked for. */
export function sizeSeconds(d: Pick<ProductionDocument, 'assets'>, size: Pick<Size, 'asset' | 'length_s'>): number | undefined {
  const real = size.asset ? d.assets[size.asset]?.duration_s : undefined
  return typeof real === 'number' ? Math.round(real * 10) / 10 : size.length_s
}
