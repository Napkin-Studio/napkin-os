// The canvas's logic over the CanvasAdapter (features/canvas-core.clan). The canvas is free: draw, write or
// drop pictures anywhere. Every picture, drawing, note and result is a node;
// select any of them and Generate puts a new node beside them (or where you
// click), with a curved arrow from each input. Any image can be named
// key_variant (maya_front), set as a key's front, and turned into the other
// views. The React component only renders overlays and calls in.

import type { CanvasAdapter, CanvasAsset } from './core/canvasAdapter'
import {
  AGENCY_SHELF, type Ask, type Aspect, type CustomData, type Job, type JobInput, type JobInputRef, type JobOfferRef, type Key, type LibraryEntry, type Mime, type NamedRef,
  type BoardPurpose, type LinkEndpoint, type ProductionDocument, type Ratio, type RefRole, type Variant, type View, type ModelChoice,
} from '../contracts/types'
import type { Services } from '../app/context'
import { getBlob, putBlob, putBlobAs } from '../lib/blobs'
import { idbPut } from '../lib/idb'
import { mentions, nameOf, nameProblem, refByName } from '../lib/names'
import { newId } from '../lib/ulid'
import { systemUpdate } from '../doc/store'
import { deleteFrom, markStale, removeRef } from '../doc/remove'
import { moveLink, rekindLinks, setKeyRole } from './naming'
import { assetRef } from '../jobs/assets'
import { namedInput, unnamedInput } from '../jobs/select'
import { candidateInputs, inputFields, jobCandidates, OFFER_MAX, type Candidate } from '../jobs/candidates'
import { viewInput, viewInputs } from '../jobs/views'
import { linkedTexts } from '../jobs/linkedText'
import { briefTrayRow } from '../stages/trayScope'
import { brandRows, type BrandChoice, type BrandRow } from '../jobs/context'
import type { BrandPayload } from './swatches'
import { countRefs, kindOfRole, type RefKind, type RefLimits } from './refBudget'
import { landingWhy } from '../jobs/landing'
import { ratioInWords } from '../jobs/ratioInWords'
import { blockersOf, boardFrame, contentsOfUnit, fitInto, holdFields, reserveFields, tellFull, withFields } from './boards/fitting'
import { BOARD_CLEAR, BOARD_PAD, growToHold, nearestFree } from '../../../canvas-engine/src'
import { REF_SIZE } from '../jobs/producerCanvas'
import { boxColumn } from './chrome/boxColumn'
import { keepFull } from '../set/needs/fullSize'
import { bringIntoView, newBoard } from './boards/boards'
import { boardForRole, placeOnBoard, roleOfElement } from './boards/arrange'
import { elementOfEnd } from './nodes/nodes'
import { shownBox, shownHeight } from './nodes/shown'
import { applySketchFrame } from '../jobs/handlers'
import { LOCAL_PERSON } from '../jobs/runner'
import { purposeOf } from '../model/purpose'
import { currentPictureFrame, keyNamed, lineScriptsOf, mainStoryboard, refsList } from '../model/selectors'
import { cropLoss } from '../lib/runwaySizes'
import { BIG_CROP, BIG_CROP_LINE, aspectLabel, aspectOfRatio, boxOf, exactRatio, exportPlan, intersects, lockAspect, membersOf, ratioFor, type Boxed, type Rect } from './core/sketch'
import { SKETCH_ASK, sketchAsk } from '../ui/asks'
import {
  alive, assetData, bounds, byOwnId, cd, childrenOf, dataURLToBlob, downscale, exportElements, idOf,
  imageOf, isText, makeArrow, makeGenPlaceholder, nextSlot, slotFrom, slotNear, textOf, type El,
} from './scene'
import { instruction, planSelection, type CanvasPlan } from './selection'
import { CanvasDocSync } from './sync'
import { lifeOf, liveGet } from '../model/live'
import { resizableKind, type Source as ResizeSource } from '../campaign/resizeSelection'
import { frameText } from './text'
import { landingRights } from '../doc/finals'

/** The scene as this browser keeps it (engine-owned shape; core/canvasAdapter.ts). */
export type { CanvasSnapshot } from './core/canvasAdapter'

export const OTHER_VIEWS: View[] = ['three-quarter', 'side', 'back']
const NODE = { w: 300, h: 400 }
/** Room above a cast board's row for its label (the key chip and the row label, over the row above's name chips). */
const ROW_LABEL_ROOM = 80
/** The gap between pictures side by side in a cast row (the views' gap). */
const ROW_GAP = 40
/** The gap and the label room in a cast row at the reference size (jobs/producerCanvas.ts REF_SIZE). */
const CAST_GAP = 16
const CAST_LABEL_ROOM = 64
/** How far under the node it feeds a new cast board starts (room for the link's arrow). */
const CAST_BOARD_DROP = 72

/** What a Generate on this selection would send, for the popover to show before it goes. */
export interface GeneratePreview {
  /** Each picture, its name and role when it has one (a named one's role decides person or thing: refBudget). */
  inputs: { nodeId: string; name?: string; role?: RefRole; kind: 'pic' | 'drawn' | 'gen' }[]
  drawings: number
  notes: string[]
  pending: number
  /** The sketch area it exports (a person's frame counts: it becomes one), with its size label. */
  sketch?: { label: string; aspect: Aspect; frame: boolean }
  /** More than one area: one Generate takes one. */
  areas: number
  /** The crop warning when the relay's crop would take most of the picture (frame-aspect, open question 7). */
  cropLine?: string
}

/** A Generate's options. `at`: the spot clicked (Place…); `limits`: the picked model's picture budget (refBudget);
 *  `people`: unnamed pictures the person marked as a person, sent as characters (Runway subject human); `modelChoice`:
 *  the model picked; `layoutOnly`: the answer to Fin's ask on a sketch with no words. */
export interface GenerateOpts {
  at?: { x: number; y: number }
  more?: boolean
  limits?: RefLimits
  people?: readonly string[]
  modelChoice?: ModelChoice
  layoutOnly?: boolean
  /** The person's ticks on the brand (the Generate tray; jobs/context.ts BrandChoice, UAT round 3 R3-2). */
  brand?: BrandChoice
}

/** What a Generate did: sent a job, or (a sketch with no words and nothing linked) asked first. */
export type GenerateResult = { jobId: string } | { ask: Ask }

const ONE_AREA = 'Pick one sketch area for one Generate.'

/** A named picture moved to its role's board: what moved, where, and how to put it back. */
export interface Routed {
  ids: string[]
  frameId: string
  title: string
  before: Map<string, Partial<El>>
}

export class CanvasController {
  private readonly canvas: CanvasAdapter
  private readonly s: Services
  private readonly processing = new Set<string>()
  /** Pictures (by sha256) restoreFiles has looked for once already. */
  private readonly restoreTried = new Set<string>()
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private syncTimer: ReturnType<typeof setTimeout> | null = null
  /** Deletes and their undo (ours or Excalidraw's Ctrl+Z) kept in step with the document. */
  readonly sync: CanvasDocSync
  /** Each Drawing's members as last seen (ids, and boxes from the frame's corner), so a change re-exports its picture. */
  private readonly drawnSeen = new Map<string, string>()
  /** The scene's elements as last written here (JSON): a write that changes them is work the relay lacks
   *  (serverCopy.edited; a selection or a pan is not). */
  private written: string

  constructor(canvas: CanvasAdapter, services: Services) {
    this.canvas = canvas
    this.s = services
    this.written = JSON.stringify(canvas.serialize().elements ?? [])
    this.sync = new CanvasDocSync({ doc: services.doc, cancel: (jobId) => void services.runner.cancel(jobId), drawnBy: () => this.person() })
    this.reportLife()
    this.sync.gens(this.els())
    this.sync.sketches(this.els())
    void this.sync.nodes(this.els())
    void this.refreshDrawings()
    void this.sync.texts(this.els())
  }

  /** The canvas this controller works on (Resize… places its results on it). */
  get canvasAdapter(): CanvasAdapter {
    return this.canvas
  }

  private els(): El[] {
    return this.canvas.elements({ includeDeleted: true })
  }

  /** The scene's elements that are not deleted. */
  liveElements(): El[] {
    return this.canvas.elements()
  }

  private setEls(els: El[], undoable = true) {
    this.canvas.transact(() => els, { undoable })
  }

  private patchEl(id: string, fn: (e: El) => El, undoable = false) {
    this.setEls(this.els().map((e) => (e.id === id ? fn(e) : e)), undoable)
  }

  /** The document as the canvas has it alive (model/live.ts): no reference of a deleted picture. */
  private doc(): ProductionDocument {
    this.reportLife()
    return liveGet(this.s.doc)
  }

  /** The purpose of the board a node sits on (Brand, Products…), if it sits on one. */
  boardPurposeOf(nodeId: string): BoardPurpose | undefined {
    const els = this.els()
    const frame = boardFrame(els, byOwnId(els, nodeId)?.frameId)
    const id = (frame?.customData as { id?: string } | undefined)?.id
    return id ? this.doc().boards?.[id]?.purpose : undefined
  }

  /** The element of a node (pic, drawn, note or gen) by its node id. */
  nodeEl(nodeId: string): El | undefined {
    return byOwnId(this.els(), nodeId)
  }

  // ── persistence ──

  /**
   * Put back the pictures of image elements whose file the scene lacks: a canvas that came from the
   * server (features/personal-workspaces.clan) carries its elements only. Each picture is found by
   * the node's asset, else by the document's assets the engine recognises it as, among this browser's blobs.
   */
  async restoreFiles(): Promise<number> {
    const known = Object.keys(this.doc().assets)
    const lacking = new Set<string>()
    for (const e of alive(this.els())) {
      const img = this.canvas.imageOf(e, known)
      if (img?.sha256 && !img.loaded && !this.restoreTried.has(img.sha256)) lacking.add(img.sha256)
    }
    if (!lacking.size) return 0
    for (const sha of lacking) this.restoreTried.add(sha)
    const add: CanvasAsset[] = []
    for (const sha of lacking) {
      const blob = await getBlob(sha)
      if (blob) add.push(await assetData(sha, blob))
    }
    if (add.length) this.canvas.addAssets(add)
    return add.length
  }

  scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.save(), 600)
  }

  async save() {
    const scene = this.canvas.serialize()
    const now = JSON.stringify(scene.elements ?? [])
    if (now !== this.written) {
      this.written = now
      this.s.serverCopy?.edited()
    }
    await idbPut('kv', this.s.project.canvasKey, scene)
  }

  /**
   * Tell the document's readers which nodes are alive on the canvas (model/live.ts): a reference whose
   * picture is deleted stops counting at once, and comes back with the canvas's undo. Nothing is written.
   */
  reportLife() {
    const ids = new Set<string>()
    for (const e of this.canvas.elements()) {
      ids.add(e.id)
      const own = idOf(e)
      if (own) ids.add(own)
    }
    lifeOf(this.s.doc).set(ids)
  }

  /** Called on every scene change (throttled by the component). */
  onChange() {
    this.reportLife()
    this.scheduleSave()
    void this.intakePictures()
    void this.restoreFiles().catch(() => {})
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => this.syncNow(), 250)
  }

  private syncNow() {
    this.reportLife()
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = null
    void this.sync.gens(this.els())
    void this.sync.sketches(this.els())
    void this.sync.nodes(this.els())
    void this.refreshDrawings().catch((e) => console.warn('Could not update a drawing’s picture', e))
    void this.sync.texts(this.els())
  }

  // ── delete and undo ──

  /** What deleting these elements takes with it: a drawing's strokes, and the arrows and links to and from them. */
  private deletionOf(ids: string[]): string[] {
    const els = alive(this.els())
    const out = new Set(ids)
    for (const e of els) {
      if (e.frameId && out.has(e.frameId)) out.add(e.id)
    }
    // A storyboard takes the Script node made only to hold the line typed on it (selectors lineScriptsOf).
    const doc = this.doc()
    const lineScripts = new Set(els.filter((e) => out.has(e.id) && cd(e)?.kind === 'storyboard').flatMap((e) => { const id = idOf(e); return id ? lineScriptsOf(doc, id) : [] }))
    for (const e of els) if (cd(e)?.kind === 'script' && lineScripts.has(idOf(e) ?? '')) out.add(e.id)
    const owned = new Set(els.filter((e) => out.has(e.id)).map((e) => idOf(e)).filter((x): x is string => !!x))
    for (const e of els) {
      const c = cd(e)
      if (c?.kind === 'provenance' && (owned.has(c.from) || owned.has(c.to))) out.add(e.id)
      // A link or arrow bound to something that goes, goes with it (canvas-edit-tools).
      const b = e as El & { startBinding?: { elementId?: string } | null; endBinding?: { elementId?: string } | null }
      if ((b.startBinding?.elementId && out.has(b.startBinding.elementId)) || (b.endBinding?.elementId && out.has(b.endBinding.elementId))) out.add(e.id)
    }
    return [...out]
  }

  /** Delete elements (undoable with Ctrl+Z too). Returns what went, for Undo, and where it was. */
  deleteElements(ids: string[]): { ids: string[]; at: { x: number; y: number }; label: string } | null {
    const gone = this.deletionOf(ids)
    if (!gone.length) return null
    const els = this.els()
    // What the person picked: not the strokes, arrows and links that went along with it.
    const shown = alive(els).filter((e) => gone.includes(e.id) && (ids.includes(e.id) || cd(e)?.kind !== 'link') && cd(e)?.kind !== 'provenance' && !(e.frameId && gone.includes(e.frameId)))
    const node = shown.length === 1 ? cd(shown[0])?.kind : undefined
    const NODE_WORD: Record<string, string> = { script: 'Script deleted', storyboard: 'Storyboard deleted', video: 'Video deleted', gen: 'Image deleted', link: 'Link deleted' }
    // A link is drawn between its ends, wherever its own box says: the chip goes between them.
    const byId = new Map(alive(els).map((e) => [e.id, e]))
    const placed = shown.flatMap((e) => {
      const ends = e as El & { startBinding?: { elementId?: string } | null; endBinding?: { elementId?: string } | null }
      const a = cd(e)?.kind === 'link' ? byId.get(ends.startBinding?.elementId ?? '') : undefined
      const z = cd(e)?.kind === 'link' ? byId.get(ends.endBinding?.elementId ?? '') : undefined
      return a && z ? [a, z] : [e]
    })
    const b = bounds(placed.length ? placed : alive(els).filter((e) => gone.includes(e.id)))
    const label = shown.length === 1 ? NODE_WORD[node ?? ''] ?? 'Deleted' : `${shown.length} deleted`
    this.setEls(els.map((e) => (gone.includes(e.id) ? this.canvas.patch(e, { isDeleted: true }) : e)))
    this.canvas.select([])
    this.syncNow()
    return { ids: gone, at: undoSpot(b, alive(els).filter((e) => !gone.includes(e.id) && e.type !== 'frame' && !boardFrame(els, e.id))), label }
  }

  /** Undo a delete from the inline Undo (Ctrl+Z does the same through Excalidraw). */
  undelete(ids: string[]) {
    this.setEls(this.els().map((e) => (ids.includes(e.id) && e.isDeleted ? this.canvas.patch(e, { isDeleted: false }) : e)))
    this.syncNow()
  }

  /** The selected elements that the Delete key and 🗑 act on: everything but the tool's arrows. */
  deletable(selected: El[]): El[] {
    const out = selected.filter((e) => cd(e)?.kind !== 'provenance')
    // A sketch area takes the ink drawn in it (the rule its move uses, boards/fitting): left behind,
    // the drawing lay loose where the white area had been (owner, 2026-10-15).
    const areas = out.filter((e) => cd(e)?.kind === 'sketch')
    if (!areas.length) return out
    const live = alive(this.els())
    const loose = live.filter((e) => !e.frameId || boardFrame(live, e.frameId))
    const ids = new Set(out.map((e) => e.id))
    for (const a of areas) for (const m of membersOf(loose as unknown as Boxed[], boxOf(a as unknown as Boxed)) as unknown as El[]) {
      if (!ids.has(m.id)) { ids.add(m.id); out.push(m) }
    }
    return out
  }

  // ── pictures: downscale ≤1536 px, hash, keep as a node ──

  private addAsset(sha: string, blob: Blob, origin: 'uploaded' | 'drawn', size?: { w: number; h: number }) {
    systemUpdate(this.s.doc, (d) => {
      if (!d.assets[sha]) {
        d.assets[sha] = { sha256: sha, kind: 'image', mime: (blob.type || 'image/png') as Mime, bytes: blob.size, ...(size ?? {}), origin, rights: landingRights(origin) }
      }
    }, 'add picture')
  }

  private async intakePictures() {
    const fresh = alive(this.els()).filter((e) => e.type === 'image' && !cd(e) && !this.processing.has(e.id) && this.canvas.imageDataURL(e))
    for (const el of fresh) {
      this.processing.add(el.id)
      try {
        const original = await dataURLToBlob(this.canvas.imageDataURL(el)!)
        const { blob, w, h } = await downscale(original)
        const sha = await putBlob(blob)
        void keepFull(sha, original, { w, h })
        this.canvas.addAssets([await assetData(sha, blob)])
        const customData: CustomData = { kind: 'pic', id: newId('node'), asset: sha }
        this.patchEl(el.id, (e) => this.canvas.patch(this.canvas.withAsset(e, sha), { customData }), true)
        this.addAsset(sha, blob, 'uploaded', { w, h })
      } catch (e) {
        console.warn('Could not take in a picture', e)
      }
    }
  }

  // ── drawings and notes become nodes when they are used ──

  /** Wrap strokes in a drawn frame (a node with the strokes exported as its picture). */
  private async wrapDrawing(ids: string[]): Promise<El | null> {
    const els = this.els()
    const strokes = els.filter((e) => ids.includes(e.id) && !e.isDeleted)
    if (!strokes.length) return null
    const b = bounds(strokes)
    const pad = 16
    const blob = (await downscale(await exportElements(this.canvas, strokes))).blob
    const sha = await putBlob(blob)
    const made = this.canvas.frameAround(
      { x: b.minX - pad, y: b.minY - pad, width: b.w + pad * 2, height: b.h + pad * 2, name: 'Drawing', customData: { kind: 'drawn', id: newId('node'), asset: sha } },
    )
    // Ink drawn on a board is on it (board-move): the Drawing made of it stays on that board, so it moves with it.
    const home = strokes[0].frameId ?? null
    const onBoard = !!home && strokes.every((e) => (e.frameId ?? null) === home) && !!boardFrame(els, home)
    const frame = onBoard ? this.canvas.patch(made, { frameId: home }) : made
    const next = els.map((e) => (ids.includes(e.id) ? this.canvas.patch(e, { frameId: frame.id }) : e))
    this.setEls([frame, ...next]) // frames sit below their children
    this.addAsset(sha, blob, 'drawn')
    return frame
  }

  /** Re-export drawn frames whose strokes changed, so their picture is current. */
  private async refreshDrawn(frameIds: string[]) {
    const els = this.els()
    for (const f of alive(els).filter((e) => frameIds.includes(e.id) && cd(e)?.kind === 'drawn')) {
      const c = cd(f) as Extract<CustomData, { kind: 'drawn' }>
      const kids = childrenOf(els, f.id).filter((k) => k.type !== 'text')
      if (!kids.length) continue
      const blob = (await downscale(await exportElements(this.canvas, kids))).blob
      const sha = await putBlob(blob)
      if (sha === c.asset) continue
      this.patchEl(f.id, (e) => this.canvas.patch(e, { customData: { ...c, asset: sha } }))
      this.addAsset(sha, blob, 'drawn')
      // A name on the drawing follows its new picture.
      systemUpdate(this.s.doc, (d) => {
        for (const r of Object.values(d.refs)) if (r.node === c.id) r.asset = sha
      }, 'name')
    }
  }

  /**
   * Re-export the Drawings whose strokes changed since they were last seen: a stroke joined,
   * left, moved, was scaled or erased (features/container-select.clan). Moving a whole Drawing
   * changes nothing here. The first sight of a Drawing only records it.
   */
  async refreshDrawings() {
    const els = alive(this.els())
    const changed: string[] = []
    for (const f of els.filter((e) => cd(e)?.kind === 'drawn')) {
      const kids = childrenOf(els, f.id).filter((k) => k.type !== 'text')
      const seen = kids.map((k) => `${k.id}:${k.x - f.x},${k.y - f.y},${k.width},${k.height}`).sort().join(' ')
      const was = this.drawnSeen.get(f.id)
      this.drawnSeen.set(f.id, seen)
      if (was !== undefined && was !== seen) changed.push(f.id)
    }
    if (changed.length) await this.refreshDrawn(changed)
  }

  /** Give a text element a node id, so arrows can name it. */
  private noteId(elId: string): string {
    const el = this.els().find((e) => e.id === elId)
    const c = cd(el)
    if (c?.kind === 'note') return c.id
    const id = newId('node')
    this.patchEl(elId, (e) => this.canvas.patch(e, { customData: { kind: 'note', id } }))
    return id
  }

  // ── Generate from any selection ──

  /** What a Generate on these elements would use (for the popover). */
  preview(elIds: string[], model?: string): GeneratePreview {
    const doc = this.doc()
    const els = this.els()
    const frames = this.userFramesIn(elIds)
    const plan = planSelection(els, elIds.filter((id) => !frames.some((f) => f.id === id)))
    const areas = plan.sketches.map((s) => ({ aspect: doc.sketches[s.sketchId]?.aspect ?? this.aspectOfEl(els.find((e) => e.id === s.elId)!), frame: false }))
      .concat(frames.map((f) => ({ aspect: this.aspectOfEl(f), frame: true })))
    const area = areas.length === 1 ? areas[0] : undefined
    const loss = area ? cropLoss(area.aspect, model) : 0
    return {
      inputs: plan.images.map((i) => {
        const r = this.nameOn(i.nodeId, doc)
        return { nodeId: i.nodeId, kind: i.kind, ...(r ? { name: nameOf(r), role: r.role } : {}) }
      }),
      drawings: plan.strokes.length && !area ? 1 : 0,
      notes: plan.notes.map((n) => n.text),
      pending: plan.pending.length,
      areas: areas.length,
      ...(area ? { sketch: { label: aspectLabel(area.aspect), aspect: area.aspect, frame: area.frame } } : {}),
      ...(loss > BIG_CROP ? { cropLine: BIG_CROP_LINE } : {}),
    }
  }

  /**
   * The pictures a Generate sends, counted as people and things against the model's limits (canvas/refBudget.ts),
   * from the document alone: nothing is uploaded until they fit. `layouts`: a sketch area's picture (a thing).
   */
  private checkRefs(images: readonly { nodeId: string }[], said: readonly NamedRef[], opts: GenerateOpts, layouts = 0) {
    const limits = opts.limits ?? { max: 14, characters: 14 }
    const named = images.map((i) => this.nameOn(i.nodeId))
    const kinds: RefKind[] = [
      ...Array<RefKind>(layouts).fill('thing'),
      ...images.map((i, k) => kindOfRole(named[k]?.role ?? (opts.people?.includes(i.nodeId) ? 'character' : 'other'))),
      ...said.filter((r) => !named.some((n) => n?.id === r.id)).map((r) => kindOfRole(r.role)),
    ]
    const { problem } = countRefs(kinds, limits)
    if (problem) throw new Error(problem)
  }

  /** Where a new node goes by default: to the right of the selection, clear of what is there. */
  slotBeside(elIds: string[]): { x: number; y: number; w: number; h: number } {
    const els = this.els()
    const sel = alive(els).filter((e) => elIds.includes(e.id) && cd(e)?.kind !== 'provenance')
    const b = sel.length ? bounds(sel) : { maxX: 0, minY: 0 }
    return nextSlot(els, b, NODE)
  }

  /**
   * One new image from the selected nodes and the typed words. `at` is the spot the participant
   * clicked (top-left of the new node); without it the node goes beside the selection.
   */
  /** `modelChoice`: the model picked on the Generate popover (absent: the routed default). `layoutOnly`: the
   *  answer to Fin's ask on a sketch with no words ("Use it as a layout only"). */
  async generate(elIds: string[], typed: string, opts: GenerateOpts = {}): Promise<GenerateResult> {
    let plan = planSelection(this.els(), elIds)
    if (plan.pending.length) throw new Error('One of these is still being made. Wait for it, or leave it out.')
    // A person's own frame used in Generate becomes a sketch area (one undo step), its strokes where they are.
    const frames = this.userFramesIn(elIds)
    if (frames.length + plan.sketches.length > 1) throw new Error(ONE_AREA)
    if (frames.length) {
      const area = await this.frameToArea(frames[0])
      elIds = [...elIds.filter((id) => id !== frames[0].id), area.id]
      plan = planSelection(this.els(), elIds)
    }
    if (plan.sketches.length) return await this.generateSketch(plan, typed, opts)
    const doc = this.doc()
    // Loose strokes become one drawing node first.
    if (plan.strokes.length) {
      const frame = await this.wrapDrawing(plan.strokes)
      if (frame) {
        const kept = elIds.filter((id) => !plan.strokes.includes(id))
        // The Drawing is selected, not its strokes, so the next drag moves it whole.
        this.canvas.select([...kept, frame.id])
        plan = planSelection(this.els(), [...kept, frame.id])
      }
    }
    await this.refreshDrawn(plan.images.filter((i) => i.kind === 'drawn').map((i) => i.elId))
    plan = planSelection(this.els(), plan.images.map((i) => i.elId).concat(plan.notes.map((n) => n.elId)))
    const els = this.els()
    // Words written inside a drawing go with the instruction ("When happy" beside a pose).
    const written = plan.images.filter((i) => i.kind === 'drawn').map((i) => frameText(els, els.find((e) => e.id === i.elId)!)).filter(Boolean)
    const text = instruction(typed, [...plan.notes, ...written.map((w) => ({ text: w }))])
    if (!plan.images.length && !text) throw new Error('Select a drawing, a picture or some words first.')

    // A name typed in the words must be one of the inputs, so the relay can find it; a bare
    // @key brings the whole character (its front and up to 3 more), or says to set a front.
    const said = mentions(doc, text)
    if (said.unknown.length) throw new Error(`@${said.unknown[0]} is not a name in this project. Name an image first, or check the spelling.`)
    // A bare @key asks for its front; its other views are offered for Claude to pick from (features/pt-claude-picks.clan).
    const picks = this.picksFor(doc, text)
    // Counted against the model's limits BEFORE anything is uploaded (UAT round 1 IMG-6/7/8: 24 s of uploads, then a refusal).
    this.checkRefs(plan.images, picks.said, opts)
    const refs = await this.inputRefs(plan.images, picks.said, opts)
    const offered = await this.offeredRefs(picks.offered, refs)

    const noteIds = plan.notes.map((n) => n.nodeId ?? this.noteId(n.elId))
    const sources: { el: El; id: string }[] = [
      ...plan.images.map((i) => ({ el: this.els().find((e) => e.id === i.elId)!, id: i.nodeId })),
      ...plan.notes.map((n, k) => ({ el: this.els().find((e) => e.id === n.elId)!, id: noteIds[k] })),
    ]
    const jobId = newId('job')
    // The shape: a ratio the person wrote ("4:5 poster") wins (UAT round 3: a plain picture with the bag linked came out 16:9, the
    // bag's own shape); else the first picture or drawing's, snapped to the nearest of the four; words only, the storyboard's.
    const first = plan.images[0]
    const ratio: Ratio = ratioInWords(typed) ?? (first ? ratioFor(this.aspectOfImage(first.elId, first.asset)) : mainStoryboard(doc)?.ratio ?? '16:9')
    const size = nodeSize(ratio === '16:9' ? { w: 16, h: 9 } : ratio === '9:16' ? { w: 9, h: 16 } : ratio === '1:1' ? { w: 1, h: 1 } : { w: 4, h: 5 })
    const slot = opts.at ? { ...opts.at, ...size } : slotFrom(this.els(), sources.map((s) => s.el), size)
    this.placeGen(jobId, 'generate', sources.map((s) => s.id), sources, slot)
    const input = { ...inputFields({ refs, offered }), ratio, ...(text ? { text } : {}), ...(opts.more ? { chips: ['more_options'] } : {}) }
    await this.s.runner.submit('generate', input, plan.images.filter((i) => i.kind === 'gen').map((i) => i.nodeId), { for: 'canvas' }, jobId, opts.modelChoice,
      { brand: this.brandChoice(plan, opts.brand), scopeFrom: this.selectionScope(plan) })
    return { jobId }
  }

  /** What the words ask for (a bare @key is its front alone) and what Claude may add: that key's other views, and with a
   *  node (a sketch area) what reaches it through a board or upstream and a linked Film's frames (jobs/candidates.ts). */
  private picksFor(doc: ProductionDocument, text: string, nodeId?: string): { said: NamedRef[]; offered: Candidate[] } {
    const ui = this.s.ui.get()
    const words = jobCandidates(doc, { kind: 'edit', nodes: [] }, 'generate', text, { ui })
    const node = nodeId ? jobCandidates(doc, { kind: 'node', id: nodeId }, 'generate', '', { ui }) : undefined
    return { said: words.required.map((c) => doc.refs[c.id]).filter((r): r is NamedRef => !!r), offered: [...words.offered, ...(node?.offered ?? [])] }
  }

  /** The candidates as JobInput.offered, less any picture the job sends anyway, each once. */
  private async offeredRefs(cands: readonly Candidate[], refs: readonly JobInputRef[]): Promise<JobOfferRef[]> {
    const going = new Set(refs.map((r) => r.asset.sha256))
    const once = cands.filter((c, i) => !going.has(c.asset) && cands.findIndex((x) => x.asset === c.asset) === i).slice(0, OFFER_MAX)
    return (await candidateInputs(this.s.relay, this.doc(), { required: [], offered: once })).offered
  }

  /** A Generate's pictures as job refs, in the order chosen, uploaded side by side (UAT round 3, R2-3: 14 pictures
   *  went one after another and "Sending…" lasted 34 s). A picture already on its way is not sent twice (assetRef). */
  private async inputRefs(images: CanvasPlan['images'], said: readonly NamedRef[], opts: GenerateOpts): Promise<JobInputRef[]> {
    const doc = this.doc()
    const fromImages = images.map((i) => {
      const named = this.nameOn(i.nodeId)
      if (named) return namedInput(this.s.relay, doc, named)
      return assetRef(this.s.relay, i.asset).then((a) => unnamedInput(i.nodeId, i.kind, a, opts.people?.includes(i.nodeId) ? 'character' : 'other'))
    })
    const named = new Set(images.map((i) => this.nameOn(i.nodeId)?.id).filter(Boolean))
    const fromWords = said.filter((r) => !named.has(r.id)).map((r) => namedInput(this.s.relay, doc, r))
    const refs: JobInputRef[] = []
    for (const r of await Promise.all([...fromImages, ...fromWords])) if (!refs.some((x) => x.id === r.id)) refs.push(r)
    return refs
  }

  /** The selection's notes a Brand board links into: they make the job brand work ("use this brand", R2-5). */
  private brandChoice(plan: CanvasPlan, choice: BrandChoice = {}): BrandChoice {
    const els = this.els()
    const notes = new Set(plan.notes.map((n) => cd(els.find((e) => e.id === n.elId))).flatMap((c) => (c?.kind === 'note' ? [c.id] : [])))
    const branded = notes.size > 0 && Object.values(this.doc().links ?? {}).some((l) => l.role === 'brand' && notes.has(l.to.id))
    return branded ? { ...choice, work: true } : choice
  }

  /**
   * The selection a Generate is made from, as link ends (features/claude-layer.clan item 1): what is linked into these is
   * what the job reads (its notes, brief, Brand Clan and documents), since the job's own node is one nothing links into.
   * A picture is its canvas node (a generated picture's link end, `frame` in the document) and, when named, its reference
   * and key; a note is its text row and its node; a sketch area is itself.
   */
  selectionScope(plan: CanvasPlan): LinkEndpoint[] {
    const doc = this.doc()
    const els = this.els()
    const out: LinkEndpoint[] = []
    const add = (e: LinkEndpoint) => { if (!out.some((x) => x.id === e.id)) out.push(e) }
    for (const s of plan.sketches) add({ kind: 'sketch', id: s.sketchId })
    for (const i of plan.images) {
      add({ kind: 'frame', id: i.nodeId })
      const named = this.nameOn(i.nodeId, doc)
      if (named) {
        add({ kind: 'ref', id: named.id })
        const key = keyNamed(doc, named.key)
        if (key) add({ kind: 'key', id: key.id })
      }
    }
    for (const n of plan.notes) {
      const row = Object.values(doc.texts ?? {}).find((t) => t.node === n.elId)
      if (row) add({ kind: 'text', id: row.id })
      const c = cd(els.find((e) => e.id === n.elId))
      const id = n.nodeId ?? (c?.kind === 'note' ? c.id : undefined)
      if (id) add({ kind: 'note', id })
    }
    return out
  }

  /**
   * The brand a Generate of these elements reads, one row per brand ref with whether it goes (the tray's ticks;
   * jobs/context.ts brandRows, UAT round 3 R3-2). The same rule the job runs by, from the selection as it is (its scope too).
   */
  brandFor(elIds: string[], typed: string, choice: BrandChoice = {}): BrandRow[] {
    const els = this.els()
    const plan = planSelection(els, elIds)
    const sketch = plan.sketches[0]
    const node = sketch ? { kind: 'sketch' as const, id: sketch.sketchId } : { kind: 'group' as const, id: 'canvas' }
    const text = instruction(typed, plan.notes)
    const doc = this.doc()
    const refs = [...plan.images.map((i) => this.nameOn(i.nodeId)), ...mentions(doc, text).found]
      .filter((r): r is NamedRef => !!r).map((r) => ({ role: (keyNamed(doc, r.key)?.role ?? r.role) as JobInputRef['role'] }))
    return brandRows(doc, 'generate', node, { text, refs: refs as JobInputRef[] }, this.brandChoice(plan, choice), this.selectionScope(plan))
  }

  /** The brief a Generate of these elements reads (the tray's "What Dex will send" row; stages/trayScope.ts briefTrayRow). */
  briefFor(elIds: string[]): ReturnType<typeof briefTrayRow> {
    const plan = planSelection(this.els(), elIds)
    const sketch = plan.sketches[0]
    return briefTrayRow(this.doc(), sketch ? { kind: 'sketch', id: sketch.sketchId } : undefined, this.selectionScope(plan))
  }

  // ── Resize selected pictures (features/resize-selection.clan) ──

  /**
   * The selected things Resize… and Make all sizes work from, each with its picture and pixels: a picture
   * or result as it is, a Drawing frame's strokes rendered again, a sketch area's region exported (the
   * scamp's picture). Things that are not one are left out.
   */
  async resizeSources(elIds: readonly string[], strokeIds: readonly string[] = []): Promise<ResizeSource[]> {
    const out: ResizeSource[] = []
    // Loose strokes: one drawing, its picture rendered now (for the preview); wrapped as a Drawing when sent.
    const strokes = alive(this.els()).filter((e) => strokeIds.includes(e.id))
    if (strokes.length) {
      const blob = (await downscale(await exportElements(this.canvas, strokes))).blob
      const sha = await putBlob(blob)
      const dims = await this.pixelsOf(sha, { ...strokes[0], ...this.boxOf(strokes) } as El)
      out.push({ elId: strokes[0].id, nodeId: '', asset: sha, ...dims, kind: 'drawing', strokes: strokes.map((e) => e.id) })
    }
    const drawn = alive(this.els()).filter((e) => elIds.includes(e.id) && cd(e)?.kind === 'drawn').map((e) => e.id)
    if (drawn.length) await this.refreshDrawn(drawn)
    for (const id of elIds) {
      const e = alive(this.els()).find((x) => x.id === id)
      const kind = e ? resizableKind(e) : null
      if (!e || !kind) continue
      const c = cd(e)!
      if (kind === 'sketch') {
        const area = await this.exportSketch(e)
        out.push({ elId: e.id, nodeId: (c as { id: string }).id, asset: area.sha, w: area.w, h: area.h, kind })
        continue
      }
      const asset = (c as { asset?: string }).asset
      if (!asset) continue
      const dims = await this.pixelsOf(asset, e)
      const nodeId = (c as { id: string }).id
      const named = this.nameOn(nodeId)
      out.push({ elId: e.id, nodeId, asset, ...dims, kind, ...(named ? { named } : {}) })
    }
    return out
  }

  /** Loose strokes Resize… sends: wrapped as one Drawing frame (as Generate does), the source as it is then. */
  async wrapForResize(src: ResizeSource): Promise<ResizeSource> {
    if (!src.strokes?.length) return src
    const frame = await this.wrapDrawing(src.strokes)
    if (!frame) throw new Error('Those strokes are gone.')
    const c = cd(frame) as { id: string; asset: string }
    const dims = await this.pixelsOf(c.asset, frame)
    return { elId: frame.id, nodeId: c.id, asset: c.asset, ...dims, kind: 'drawing' }
  }

  private boxOf(els: readonly El[]): { x: number; y: number; width: number; height: number } {
    const b = bounds(els)
    return { x: b.minX, y: b.minY, width: b.w, height: b.h }
  }

  /** A picture's pixels: as the document has them, else measured from this browser's copy, else its node's shape. */
  private async pixelsOf(sha: string, el: El): Promise<{ w: number; h: number }> {
    const a = this.doc().assets[sha]
    if (a?.w && a?.h) return { w: a.w, h: a.h }
    const blob = await getBlob(sha)
    if (blob && typeof createImageBitmap !== 'undefined') {
      try {
        const bmp = await createImageBitmap(blob)
        const dims = { w: bmp.width, h: bmp.height }
        bmp.close?.()
        return dims
      } catch {
        // not a picture this browser can read: the node's shape
      }
    }
    return this.aspectOfEl(el)
  }

  /** A sketch area's picture: its region with its strokes, at its shape (as Generate sends it). */
  private async exportSketch(areaEl: El): Promise<{ sha: string; w: number; h: number }> {
    const els = alive(this.els())
    const c = cd(areaEl) as { id: string }
    const aspect = this.doc().sketches[c.id]?.aspect ?? this.aspectOfEl(areaEl)
    const rect: Rect = { x: areaEl.x, y: areaEl.y, w: areaEl.width, h: areaEl.height }
    const members = membersOf(els as unknown as Boxed[], rect).filter((e) => e.id !== areaEl.id)
    const ex = exportPlan(rect, aspect)
    const blob = await this.canvas.exportRegion({ rect, elementIds: members.map((e) => e.id), outW: ex.outW, outH: ex.outH, background: '#ffffff' })
    const sha = await putBlob(blob)
    this.addAsset(sha, blob, 'drawn', { w: ex.outW, h: ex.outH })
    return { sha, w: ex.outW, h: ex.outH }
  }

  // ── sketch areas (features/frame-aspect.clan; ui-behaviour 3.7) ──

  /** The person this browser acts for, as the document names them. */
  private person(): string {
    const me = this.s.ui.get().me
    return me ? `human:${me.participantId}` : LOCAL_PERSON
  }

  /** An element's shape in whole units. */
  private aspectOfEl(e: El): Aspect {
    return { w: Math.max(1, Math.round(Math.abs(e.width))), h: Math.max(1, Math.round(Math.abs(e.height))) }
  }

  /** An image input's shape: its picture's measured size, else its node's. */
  private aspectOfImage(elId: string, asset: string): Aspect {
    const a = this.doc().assets[asset]
    if (a?.w && a?.h) return { w: a.w, h: a.h }
    const el = this.els().find((e) => e.id === elId)
    return el ? this.aspectOfEl(el) : { w: 1, h: 1 }
  }

  /** The person's own Excalidraw frames this selection uses: selected, or holding a selected stroke. */
  private userFramesIn(elIds: readonly string[]): El[] {
    const live = new Map(alive(this.els()).map((e) => [e.id, e]))
    const out = new Map<string, El>()
    const own = (e: El | undefined) => !!e && e.type === 'frame' && !cd(e)
    for (const id of elIds) {
      const e = live.get(id)
      if (!e) continue
      if (own(e)) out.set(e.id, e)
      else if (e.frameId && own(live.get(e.frameId))) out.set(e.frameId, live.get(e.frameId)!)
    }
    return [...out.values()]
  }

  /**
   * A person's frame becomes a sketch area, in one undo step: a white area with the frame's exact
   * bounds and aspect (and its ratio when it is one of the four), and the frame's strokes taken out
   * of it where they are. Frames never used in Generate stay frames.
   */
  async frameToArea(frame: El): Promise<El> {
    const sketchId = newId('sketch')
    const aspect = this.aspectOfEl(frame)
    const ratio = exactRatio(aspect)
    const area = this.canvas.sketchArea({ x: frame.x, y: frame.y, w: frame.width, h: frame.height, sketchId })
    // Later elements draw on top, and a frame sits AFTER its children, so the area goes before the first of
    // the frame and its strokes, never at the frame's own slot (that covered the drawing: 2026-11-02).
    const all = this.els()
    const first = all.findIndex((e) => e.id === frame.id || e.frameId === frame.id)
    const next: El[] = []
    all.forEach((e, i) => {
      if (i === first) next.push(area)
      if (e.id === frame.id) next.push(this.canvas.patch(e, { isDeleted: true }))
      else next.push(e.frameId === frame.id ? this.canvas.patch(e, { frameId: null }) : e)
    })
    this.setEls(next)
    await systemUpdate(this.s.doc, (d) => {
      d.sketches[sketchId] = { id: sketchId, v: 1, field_v: {}, aspect, ...(ratio ? { ratio } : {}), drawn_by: this.person() }
    }, 'sketch area')
    void this.sync.sketches(this.els())
    return area
  }

  /** What an area's Generate sends: exactly the area, its strokes clipped to it, at its shape, as a layout. */
  private async generateSketch(plan: CanvasPlan, typed: string, opts: GenerateOpts): Promise<GenerateResult> {
    const doc = this.doc()
    const els = alive(this.els())
    const s = plan.sketches[0]
    const areaEl = els.find((e) => e.id === s.elId)
    if (!areaEl) throw new Error('That sketch area is gone.')
    const sketch = doc.sketches[s.sketchId]
    const aspect = sketch?.aspect ?? this.aspectOfEl(areaEl)
    const rect: Rect = { x: areaEl.x, y: areaEl.y, w: areaEl.width, h: areaEl.height }
    // Words typed inside the area go as words, as a drawing's do.
    const written = els.filter((e) => isText(e) && e.id !== areaEl.id && intersects(boxOf(e as unknown as Boxed), rect)).map((e) => textOf(e)).filter(Boolean)
    const notes = plan.notes.filter((n) => !els.some((e) => e.id === n.elId && intersects(boxOf(e as unknown as Boxed), rect)))
    const text = instruction(typed, [...notes, ...written.map((w) => ({ text: w }))])
    const said = mentions(doc, text)
    if (said.unknown.length) throw new Error(`@${said.unknown[0]} is not a name in this project. Name an image first, or check the spelling.`)
    // Nothing says what it is: Fin asks first, and nothing is sent (or spent) until someone answers.
    // A note linked into the area says it too (UAT round 2 R2-2): its words join at submit (jobs/linkedText.ts).
    const linked = linkedTexts(doc, { kind: 'sketch', id: s.sketchId }).length > 0
    if (!text && !linked && !plan.images.length && !said.found.length && !opts.layoutOnly) return { ask: await this.askAboutSketch(s.sketchId) }

    const picks = this.picksFor(doc, text, s.sketchId)
    this.checkRefs(plan.images, picks.said, opts, 1)
    await this.refreshDrawn(plan.images.filter((i) => i.kind === 'drawn').map((i) => i.elId))
    const members = membersOf(els as unknown as Boxed[], rect).filter((e) => e.id !== areaEl.id)
    const ex = exportPlan(rect, aspect)
    const blob = await this.canvas.exportRegion({ rect, elementIds: members.map((e) => e.id), outW: ex.outW, outH: ex.outH, background: '#ffffff' })
    const sha = await putBlob(blob)
    this.addAsset(sha, blob, 'drawn', { w: ex.outW, h: ex.outH })
    const [layout, rest] = await Promise.all([assetRef(this.s.relay, sha), this.inputRefs(plan.images, picks.said, opts)])
    const refs: JobInputRef[] = [{ id: s.sketchId, role: 'layout', kind: 'drawing', asset: layout }, ...rest]
    // What reaches the area (a linked Film's chosen frames, a board's references) and the named keys' other views go as
    // candidates: Claude adds those it has a reason for, within the model's room (features/pt-claude-picks.clan).
    const offered = await this.offeredRefs(picks.offered, refs)

    const noteIds = notes.map((n) => n.nodeId ?? this.noteId(n.elId))
    const live = this.els()
    const sources: { el: El; id: string }[] = [
      { el: areaEl, id: s.sketchId },
      ...plan.images.map((i) => ({ el: live.find((e) => e.id === i.elId)!, id: i.nodeId })),
      ...notes.map((n, k) => ({ el: live.find((e) => e.id === n.elId)!, id: noteIds[k] })),
    ]
    const jobId = newId('job')
    // The new frame sits to the right of the area, at its true shape.
    // A ratio named in the words wins over the area's shape (UAT round 4 F15: "Key visual, portrait 4:5" in a 16:9 area
    // came back 16:9 with the bottle's top cut off). The area's drawing still goes as the layout.
    const asked = ratioInWords(text)
    const shape = asked ? aspectOfRatio(asked) : aspect
    const size = nodeSize(shape)
    const slot = opts.at ? { ...opts.at, ...size } : nextSlot(this.els(), bounds([areaEl]), size)
    this.placeGen(jobId, 'generate', sources.map((x) => x.id), sources, slot)
    const ratio = asked ?? exactRatio(aspect)
    const input: JobInput = { ...inputFields({ refs, offered }), ...(ratio ? { ratio } : { aspect }), ...(text ? { text } : {}), ...(opts.more ? { chips: ['more_options'] } : {}) }
    await this.s.runner.submit('generate', input, plan.images.filter((i) => i.kind === 'gen').map((i) => i.nodeId), { for: 'sketch', sketchId: s.sketchId }, jobId, opts.modelChoice,
      { brand: this.brandChoice(plan, opts.brand), scopeFrom: this.selectionScope(plan) })
    return { jobId }
  }

  /**
   * Put resized sketch areas back on their shape: anchored top-left, led by the width (core/sketch.ts
   * lockAspect). Called once on pointer-up, as a system write, so the resize stays one undo step of
   * the person's and two browsers correcting it write the same thing. Returns how many moved.
   */
  lockAreas(): number {
    const d = this.doc()
    let moved = 0
    const next = this.els().map((e) => {
      const c = cd(e)
      if (c?.kind !== 'sketch' || e.isDeleted || e.type !== 'rectangle') return e
      const s = d.sketches[c.id]
      const r = s && lockAspect({ x: e.x, y: e.y, w: e.width, h: e.height }, s.aspect)
      if (!r) return e
      moved++
      return this.canvas.patch(e, { height: r.h })
    })
    if (moved) this.setEls(next, false)
    return moved
  }

  /** Fin's ask on a sketch with no words and nothing linked: an asks[id] row on the sketch, with no job. */
  private async askAboutSketch(sketchId: string): Promise<Ask> {
    const open = Object.values(this.doc().asks).find((a) => a.node.kind === 'sketch' && a.node.id === sketchId && a.state === 'open' && !a.job_id)
    if (open) return open
    const ask = sketchAsk(sketchId)
    await systemUpdate(this.s.doc, (d) => { d.asks[ask.id] = ask }, SKETCH_ASK)
    return ask
  }

  // ── names: key_variant on any image ──

  /** The name on a node, if it has one. */
  nameOn(nodeId: string, doc = this.doc()): NamedRef | undefined {
    return refsList(doc).find((r) => r.node === nodeId)
  }

  /**
   * Name an image node key_variant. A name another image has moves to this one (the
   * frames and clips made from the old picture are marked out of date). A new key gets
   * `role` (character by default); one in use keeps its own, unless `rekind`: then the key and all its pictures take `role`.
   */
  name(nodeId: string, key: Key, variant: Variant, role: RefRole = 'character', payload?: BrandPayload, rekind = false) {
    const problem = nameProblem(key, variant)
    if (problem) throw new Error(problem)
    const img = imageOf(this.nodeEl(nodeId))
    if (!img?.asset) throw new Error('Name a picture once it is finished.')
    const asset = img.asset
    const name = `${key}_${variant}`
    // A palette's swatches, a typography ref's font, a brand rule's words (UAT round 2 R2-1): only the ones given.
    const held: BrandPayload = Object.fromEntries(Object.entries(payload ?? {}).filter(([, v]) => v !== undefined))
    const write = (d: ProductionDocument) => {
      const now = new Date().toISOString()
      const refs = Object.values(d.refs)
      const mine = refs.find((r) => r.node === nodeId)
      const other = refs.find((r) => nameOf(r) === name && r !== mine)
      // A ref has its key's role; a new key gets `role`.
      let k = keyNamed(d, key)
      if (!k) {
        const id = newId('key')
        k = d.keys[id] = { id, v: 1, field_v: {}, key, role }
      }
      if (other) {
        // The name moves here: one image per name.
        if (other.asset && other.asset !== asset) markStale(d, other.asset, { kind: 'ref', id: other.id }, `@${name} now shows another image.`, now)
        // What this picture fed under its old name, it feeds under this one: a link left on the old one would not save.
        if (mine) {
          for (const l of Object.values(d.links ?? {})) if (l.from.kind === 'ref' && l.from.id === mine.id) moveLink(d, l, { kind: 'ref', id: other.id }, l.role)
          delete d.refs[mine.id]
        }
        Object.assign(other, { asset, node: nodeId, named_at: now }, held)
      } else if (mine) {
        rekindLinks(d, { kind: 'ref', id: mine.id }, mine.role, k.role)
        Object.assign(mine, { key, variant, role: k.role, named_at: now }, held)
      } else {
        const id = newId('ref')
        d.refs[id] = { id, v: 1, field_v: {}, key, variant, role: k.role, asset, node: nodeId, named_at: now, ...held }
      }
      if (rekind) setKeyRole(d, key, role)
      dropUnusedKeys(d)
    }
    // To its role's board first, with the document as the name will leave it, so the key-group reaction
    // finds the view already in its row (and the move is this person's own undo step).
    const after = structuredClone(this.doc())
    write(after)
    this.routeNamed([nodeId], after)
    void systemUpdate(this.s.doc, (d) => write(d as unknown as ProductionDocument), 'name')
  }

  private readonly routedCbs = new Set<(r: Routed) => void>()

  /** Hear when a named picture went to its role's board (the stage says "Moved to Characters · Undo"). */
  onRouted(cb: (r: Routed) => void): () => void {
    this.routedCbs.add(cb)
    return () => void this.routedCbs.delete(cb)
  }

  /**
   * After naming or a role (board-autolayout): each of these pictures (node ids) that sits on no board
   * goes to the first board (by rank) for its role, in its key's row, as its own undoable canvas step
   * (the name stays). With no such board it stays loose; one already on a board stays (BA3). Only the
   * client that named it moves it (this runs from the local action, never from a remote change).
   */
  routeNamed(nodeIds: readonly string[], doc: ProductionDocument = this.doc()): Routed | null {
    if (this.canvas.engine !== 'own') return null
    const els = this.els()
    const loose = nodeIds.map((n) => this.nodeEl(n)).filter((e): e is El => !!e && !e.isDeleted && !(e.frameId && boardFrame(els, e.frameId)))
    if (!loose.length) return null
    const role = roleOfElement(doc, loose[0])
    const board = boardForRole(els, doc, role)
    if (!board) return null
    const ids = loose.filter((e) => boardForRole(els, doc, roleOfElement(doc, e))?.id === board.id).map((e) => e.id)
    const before = new Map<string, Partial<El>>()
    let fit: ReturnType<typeof placeOnBoard> | null = null
    this.canvas.transact((all) => {
      fit = placeOnBoard(all, doc, board.id, ids)
      for (const id of fit.fields.keys()) {
        const e = all.find((x) => x.id === id)
        if (e) before.set(id, id === board.id ? { x: e.x, y: e.y, width: e.width, height: e.height } : { x: e.x, y: e.y, frameId: e.frameId ?? null })
      }
      return withFields(this.canvas, all, fit.fields)
    }, { undoable: true })
    if (fit) tellFull(board.id, fit)
    const title = (board as El & { name?: string }).name || 'the board'
    const r: Routed = { ids, frameId: board.id, title, before }
    for (const cb of this.routedCbs) cb(r)
    return r
  }

  /** Take a routing back (its Undo chip): the pictures and the board where they were. */
  unroute(r: Routed) {
    this.canvas.transact((all) => withFields(this.canvas, all, r.before), { undoable: true })
  }

  /**
   * Take the name off a node, as this person's own step (Undo puts it back): its links go with it, since only a named
   * picture feeds anything, and its key when nothing else uses it and it was never published. The links used to stay,
   * pointing at a reference that was gone, so the .clan refused the change (UAT 2026-12-21, #552). Throws, saying why,
   * while a set shows the picture.
   */
  async unname(nodeId: string): Promise<void> {
    for (const r of Object.values(this.s.doc.get().refs).filter((x) => x.node === nodeId)) await deleteFrom(this.s.doc, (d) => removeRef(d, r.id))
  }

  /** A key's role, and its refs' and their links' with it. */
  setRole(key: Key, role: RefRole) {
    const write = (d: ProductionDocument) => setKeyRole(d, key, role)
    const after = structuredClone(this.doc())
    write(after)
    this.routeNamed(Object.values(after.refs).filter((r) => r.key === key && r.node).map((r) => r.node!), after)
    void systemUpdate(this.s.doc, (d) => write(d as unknown as ProductionDocument), 'name')
  }

  // ── views: any named image is a key's front; the others are generated from it ──

  /** What every view of a key is made from (jobs/views.ts), with the front's element and its measured shape as the
   *  fallback when the document has no size for its picture. */
  private async viewInputs(key: Key) {
    const doc = this.doc()
    const named = refByName(doc, `${key}_front`)
    const frontEl = named?.node ? this.nodeEl(named.node) : undefined
    const v = await viewInputs(this.s.relay, doc, key, frontEl ? this.aspectOfEl(frontEl) : undefined)
    return { ...v, frontEl }
  }

  /** Generate the other views of a key from its front (any image named key_front). `ids`: the job id of each view,
   *  written down by the caller before anything is sent (the Producer's run, features/pt-producer.clan). */
  async makeViews(key: Key, views: View[] = OTHER_VIEWS, modelChoice?: ModelChoice, ids: Partial<Record<View, string>> = {}) {
    const v = await this.viewInputs(key)
    const placed = this.placeViews(key, views, ids, v)
    // Every view is written down at once, before any of them is answered: one at a time, a reload
    // while the first was being directed left the others placed and never sent (2026-10-15).
    // The front's own shape: the relay asks for the nearest size and crops back to it.
    await Promise.all(placed.map((p) => this.s.runner.submit('view', viewInput(v, p.view), v.parents, { for: 'canvas' }, p.jobId, modelChoice)))
  }

  /**
   * The placeholders of a key's views: a row right of its front (else under it), clear of anything there, each with
   * an arrow from the front; on the front's board when it is on one, in its row. No job is sent. Returns each view's
   * job id (the element's id). `v`: the views' inputs when the caller has them.
   */
  placeViews(key: Key, views: readonly View[], ids: Partial<Record<View, string>> = {}, v?: { front: NamedRef; aspect: Aspect; parents: string[] }, at?: { w: number; h: number }): { jobId: string; view: View }[] {
    const doc = this.doc()
    const front = v?.front ?? refByName(doc, `${key}_front`)
    if (!front) throw new Error(`Set an image as ${key}'s front first.`)
    const frontEl = front.node ? this.nodeEl(front.node) : undefined
    const known = front.asset ? doc.assets[front.asset] : undefined
    const aspect: Aspect = v?.aspect ?? (known?.w && known?.h ? { w: known.w, h: known.h } : frontEl ? this.aspectOfEl(frontEl) : { w: 4, h: 5 })
    const parents = v?.parents ?? (front.node ? [front.node] : [])
    const els = this.els()
    const anchor = frontEl ? bounds([frontEl]) : { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    // `at`: the size asked for (the Producer's reference size), else the node size at the front's shape.
    const size = at ?? nodeSize(aspect)
    // A row right of the front, else under it, clear of anything already there (slotNear).
    // With room under the row for the views' names and the group's label (UAT round 3, IMG-22 leftover).
    const slot = slotNear(els, anchor, { w: size.w * views.length + 40 * (views.length - 1), h: size.h + 64 })
    const placed: { jobId: string; view: View }[] = []
    let prev: El | undefined
    let x = slot.x
    for (const view of views) {
      const jobId = ids[view] ?? newId('job')
      let gen = makeGenPlaceholder(this.canvas, jobId, 'view', parents, { x, y: slot.y }, size, view)
      x += size.w + 40
      let all = this.onSourceBoard([...this.els(), gen], gen, frontEl, prev)
      gen = all.find((e) => e.id === gen.id) ?? gen
      if (frontEl && front.node) {
        const arrow = makeArrow(this.canvas, frontEl, gen, front.node, jobId, 0, true)
        all = this.canvas.bindArrow([...all, arrow], arrow)
      }
      this.setEls(all)
      prev = all.find((e) => e.id === gen.id)
      placed.push({ jobId, view })
    }
    this.reveal([...placed.map((p) => p.jobId), ...(frontEl ? [frontEl.id] : [])])
    return placed
  }

  /**
   * A placeholder for a reference picture on a board (the Producer's cast and sets; features/pt-producer.clan): in its
   * key's row, as the board's layout places a picture of that name (boards/arrange.ts placeOnBoard), the board growing
   * to hold it. The name is not written: the run names the picture once it is made. `frameId`: the board's frame.
   */
  placeReference(frameId: string, jobId: string, name: { key: Key; variant: Variant; role: RefRole }, aspect: Aspect, sized?: { w: number; h: number }) {
    const size = sized ?? nodeSize(aspect)
    const frame = this.els().find((e) => e.id === frameId)
    const gen = makeGenPlaceholder(this.canvas, jobId, 'generate', [], { x: frame ? frame.x : 0, y: frame ? frame.y + frame.height + 80 : 0 }, size)
    // The document as the name will leave it, so the layout finds the picture's row (its key's lane).
    const after = structuredClone(this.doc())
    const refId = `ref_${jobId}`
    after.refs[refId] = { id: refId, v: 1, field_v: {}, key: name.key, variant: name.variant, role: name.role, node: jobId }
    if (!keyNamed(after, name.key)) after.keys[`key_${jobId}`] = { id: `key_${jobId}`, v: 1, field_v: {}, key: name.key, role: name.role }
    const els = [...this.els(), gen]
    // A place's wide goes on one row with the other places (mock producer-v1: the Locations board's wides side by side);
    // a person's pictures go in their key's row.
    const others = name.role === 'location' ? alive(els).filter((e) => e.frameId === frameId && e.id !== gen.id && e.type === 'image') : []
    const last = others.length ? [...others].sort((a, b) => a.y - b.y || a.x - b.x).at(-1)! : undefined
    const fit = last
      ? fitInto(els, frameId, [[gen.id]], undefined, () => ({ after: { x: last.x, y: last.y, w: last.width, h: last.height }, rowStart: Math.min(...others.map((e) => e.x)) }))
      : placeOnBoard(els, after, frameId, [gen.id])
    tellFull(frameId, fit)
    // Room above a new row for its label ("@tom · in 1 shot", "Maeve · 4 views"), clear of the row above's name chips and
    // of the board's title and tag (live test 2026-12-11: labels sat on captions and on MADE FOR YOU).
    const fields = new Map(fit.fields)
    const at = fields.get(gen.id)
    if (at?.frameId && !last) {
      const f = { ...boardFrame(els, frameId)!, ...(fields.get(frameId) ?? {}) }
      const above = alive(els).filter((e) => e.frameId === frameId && e.id !== gen.id && e.type === 'image' && e.y + e.height <= (at.y ?? 0) + 1)
      const floor = Math.max(f.y, ...above.map((e) => e.y + e.height))
      fields.set(gen.id, { ...at, y: Math.max(at.y ?? 0, floor + ROW_LABEL_ROOM) })
    }
    let next = withFields(this.canvas, els, fields)
    // A person's row is kept whole for their views (front, three-quarter, side, back side by side; mock producer-v1): the
    // board grows to hold it now, so the views made later land in the row, not under it.
    const g = next.find((e) => e.id === gen.id)!
    const row = name.role === 'character' ? 1 + OTHER_VIEWS.length : 1
    next = withFields(this.canvas, next, reserveFields(next, frameId, { x: g.x, y: g.y, w: row * size.w + (row - 1) * 40, h: size.h }))
    next = withFields(this.canvas, next, holdFields(next, frameId))
    this.setEls(next, false)
    this.reveal([gen.id])
  }

  /**
   * The Producer's cast board laid out as rows (features/pt-producer.clan; live test 2026-12-11: the fronts of three people
   * shared one row, a person's views landed after someone else's front, and another's formed a row with no front). Each row
   * is its pictures side by side in the order given (a person's front, then three-quarter, side and back; or the wides of
   * the places), with room above it for its label and under the last for the name chips. `own`: the run made the board, so
   * it fits its rows (`slots` keeps room for what comes later: four pictures a row, a row a person), a gap a redo left
   * closes, and it moves to free canvas when it cannot be that size where it is; on someone's own board the rows go under
   * what is there, which never moves, and the board grows where it can. Node ids not on the canvas are passed by.
   */
  arrangeCast(frameId: string, rows: readonly (readonly string[])[], opts: { own: boolean; slots?: { cols: number; rows: number } }) {
    const els = this.els()
    const frame = boardFrame(els, frameId)
    if (!frame) return
    const live = rows.map((r) => r.map((id) => this.nodeEl(id)).filter((e): e is El => !!e && !e.isDeleted)).filter((r) => r.length)
    if (!live.length) return
    const mine = new Set(live.flat().map((e) => e.id))
    for (const m of contentsOfUnit(els, [...mine])) mine.add(m.id)
    const follows = (e: El) => e.type === 'arrow' || e.type === 'line' || cd(e)?.kind === 'link' || cd(e)?.kind === 'provenance'
    const others = alive(els).filter((e) => e.frameId === frameId && !mine.has(e.id) && !follows(e))
    // Where the rows start: under the board's title and tag, or under what someone put on it.
    const floor = others.length ? Math.max(...others.map((e) => e.y + e.height)) + ROW_GAP : frame.y
    const left = frame.x + BOARD_PAD.x
    const at = new Map<string, { x: number; y: number }>()
    // Pictures at the reference size sit closer (mock producer-canvas-v2): the gaps and the label room in proportion.
    const small = live[0][0].width < NODE.w * 0.7
    const gap = small ? CAST_GAP : ROW_GAP
    const room = small ? CAST_LABEL_ROOM : ROW_LABEL_ROOM
    let y = floor
    let wide = 0
    for (const row of live) {
      y += room
      let x = left
      for (const e of row) {
        at.set(e.id, { x, y })
        x += e.width + gap
      }
      wide = Math.max(wide, x - gap - left)
      y += Math.max(...row.map((e) => e.height))
    }
    // Room kept for what comes later, in the size of the pictures there.
    const cell = { w: live[0][0].width, h: live[0][0].height }
    const slots = opts.slots
    if (slots) {
      wide = Math.max(wide, slots.cols * cell.w + (slots.cols - 1) * gap)
      y = Math.max(y, floor + slots.rows * (room + cell.h))
    }
    const need = { x: frame.x, y: frame.y, w: wide + 2 * BOARD_PAD.x, h: y - frame.y + BOARD_PAD.bottom }
    const skip = new Set([...mine, ...others.map((e) => e.id)])
    const blockers = blockersOf(els, frameId, skip)
    const clear = (r: { x: number; y: number; w: number; h: number }) => !blockers.some((b) =>
      r.x < b.x + b.w + BOARD_CLEAR && b.x < r.x + r.w + BOARD_CLEAR && r.y < b.y + b.h + BOARD_CLEAR && b.y < r.y + r.h + BOARD_CLEAR)
    let box = opts.own ? need : { x: frame.x, y: frame.y, w: Math.max(frame.width, need.w), h: Math.max(frame.height, need.h) }
    let dx = 0
    let dy = 0
    if (!clear(box)) {
      if (opts.own) {
        // The run's own board moves whole to the nearest free canvas at its new size.
        const to = nearestFree(box, blockers, { margin: BOARD_CLEAR })
        dx = to.x - box.x
        dy = to.y - box.y
        box = { ...box, x: to.x, y: to.y }
      } else {
        const g = growToHold({ x: frame.x, y: frame.y, w: frame.width, h: frame.height }, [{ x: left, y: frame.y + BOARD_PAD.top, w: wide, h: y - frame.y - BOARD_PAD.top }], blockers)
        box = g ?? { x: frame.x, y: frame.y, w: frame.width, h: frame.height }
      }
    }
    const fields = new Map<string, Partial<El>>()
    for (const [id, p] of at) fields.set(id, { x: p.x + dx, y: p.y + dy, frameId })
    if (dx || dy) for (const e of others) fields.set(e.id, { x: e.x + dx, y: e.y + dy })
    for (const row of live) for (const e of row) {
      const p = at.get(e.id)!
      for (const m of contentsOfUnit(els, [e.id])) if (!fields.has(m.id)) fields.set(m.id, { x: m.x + p.x + dx - e.x, y: m.y + p.y + dy - e.y })
    }
    if (box.x !== frame.x || box.y !== frame.y || box.w !== frame.width || box.h !== frame.height) fields.set(frameId, { x: box.x, y: box.y, width: box.w, height: box.h })
    const moved = [...fields].some(([id, f]) => { const e = els.find((x) => x.id === id); return !!e && Object.entries(f).some(([k, v]) => (e as unknown as Record<string, unknown>)[k] !== v) })
    if (moved) this.setEls(withFields(this.canvas, els, fields), false)
  }

  /** The first board for this purpose (Characters, Locations) and its frame, made beside the others (the document's board
   *  first, then its frame, as + New board does) when there is none. */
  async boardFor(purpose: 'character' | 'location', slots?: { cols: number; rows: number }, near?: LinkEndpoint): Promise<{ boardId: string; frameId: string; made: boolean }> {
    const there = boardForRole(this.els(), this.doc(), purpose)
    const id = (there?.customData as { id?: string } | undefined)?.id
    if (there && id) return { boardId: id, frameId: there.id, made: false }
    // Sized for what will land on it (`slots`: pictures a row, rows), as arrangeCast lays it out.
    const cell = REF_SIZE[purpose]
    const want = slots ?? (purpose === 'character' ? { cols: 4, rows: 1 } : { cols: 3, rows: 1 })
    const size = { w: want.cols * cell.w + (want.cols - 1) * CAST_GAP + 2 * BOARD_PAD.x, h: want.rows * (CAST_LABEL_ROOM + cell.h) + BOARD_PAD.bottom }
    const at = this.castBoardSpot(purpose, size, near)
    const { board, frame } = newBoard(this.canvas, this.doc(), { title: purpose === 'character' ? 'Characters' : 'Locations', purpose, rect: { x: at.x, y: at.y, ...size } })
    await systemUpdate(this.s.doc, (d) => { d.boards[board.id] = board }, 'add a board')
    // The Producer's board: its own, never a step of the person's canvas Undo (final live test 2026-12-12).
    this.canvas.transact((els) => [frame, ...els], { undoable: false })
    return { boardId: board.id, frameId: frame.id, made: true }
  }

  /**
   * Where a new cast board goes (canvas v2, owner 2026-12-11; mock producer-canvas-v2): under the node it feeds (`near`,
   * the storyboard), Characters first and Locations beside it, so the run's whole output sits together and reads at one
   * "fit" zoom; else where + New board puts one. Then the nearest free canvas (live test 2026-12-11: Locations landed
   * under the Script node).
   */
  castBoardSpot(purpose: 'character' | 'location', size: { w: number; h: number }, near?: LinkEndpoint): { x: number; y: number } {
    const els = this.els()
    const doc = this.doc()
    const anchor = near ? elementOfEnd(els, doc, near) : undefined
    const other = anchor ? boardForRole(els, doc, purpose === 'character' ? 'location' : 'character') : undefined
    const start = !anchor ? (() => { const p = newBoard(this.canvas, doc, {}); return { x: p.frame.x, y: p.frame.y } })()
      : purpose === 'location' && other ? { x: other.x + other.width + 2 * BOARD_CLEAR, y: other.y }
        : { x: anchor.x, y: anchor.y + shownHeight(anchor) + CAST_BOARD_DROP }
    const kind = (e: El) => (e.customData as { kind?: string } | undefined)?.kind
    const avoid = alive(els).filter((e) => e.type !== 'arrow' && e.type !== 'line' && kind(e) !== 'link' && kind(e) !== 'provenance' && (!e.frameId || kind(e) === 'board'))
      .map(shownBox)
    return nearestFree({ ...start, ...size }, avoid, { margin: BOARD_CLEAR })
  }

  /**
   * A picture made again has landed (the Producer's redo; features/pt-producer.clan): it takes the place of the one it
   * was made from, which goes, with the arrows into it. Until then both are on the board, the first one unchanged.
   */
  settlePicture(oldNodeId: string, newNodeId: string) {
    const els = this.els()
    const old = byOwnId(els, oldNodeId)
    const next = byOwnId(els, newNodeId)
    if (!old || !next || old.isDeleted || next.isDeleted) return
    this.sync.moved.add(oldNodeId)
    const into = (e: El) => cd(e)?.kind === 'provenance' && (cd(e) as { to: string }).to === oldNodeId
    this.setEls(els.map((e) => {
      if (e.id === old.id || (!e.isDeleted && into(e))) return this.canvas.patch(e, { isDeleted: true })
      if (e.id === next.id) return this.canvas.patch(e, { x: old.x, y: old.y, frameId: old.frameId ?? null })
      return e
    }), false)
  }

  /** Take a node off the canvas (a placeholder whose job never started, or a picture made again that failed). */
  removeNode(nodeId: string) {
    const el = byOwnId(this.els(), nodeId)
    if (!el || el.isDeleted) return
    this.sync.moved.add(nodeId)
    const linked = (e: El) => cd(e)?.kind === 'provenance' && ((cd(e) as { to: string }).to === nodeId)
    this.setEls(this.els().map((e) => (e.id === el.id || (!e.isDeleted && linked(e)) ? this.canvas.patch(e, { isDeleted: true }) : e)), false)
  }

  /** The placeholders on a board still waiting for a picture (gen nodes with none), by their job id. */
  placeholdersOn(frameId: string): string[] {
    return alive(this.els()).filter((e) => e.frameId === frameId && cd(e)?.kind === 'gen' && !imageOf(e)?.asset).map((e) => (cd(e) as { id: string }).id)
  }

  /** Select a node and bring it into view (the Producer's Show me on a flagged frame: its storyboard). */
  focusNode(end: LinkEndpoint) {
    const el = elementOfEnd(this.els(), this.doc(), end)
    if (!el) return
    this.canvas.select([el.id])
    this.reveal([el.id])
  }

  /** Bring a node into view with `rightPx` screen pixels clear on its right (the Producer's box docks bottom right; a plan's
   *  question stands there). `animate` false: at once (Show on a question: its card must be in view to take the focus). */
  revealClear(end: LinkEndpoint, rightPx: number, animate = true) {
    const el = elementOfEnd(this.els(), this.doc(), end)
    if (!el || this.canvas.engine !== 'own') return
    const b = bounds([el])
    bringIntoView(this.canvas, b, this.inset, animate, Math.max(rightPx, boxColumn.get()))
  }

  /** Is this node (a picture's own id) on the canvas now? */
  hasNode(nodeId: string): boolean {
    const el = this.nodeEl(nodeId)
    return !!el && !el.isDeleted
  }

  /** Make a view whose placeholder never started (runner.adopt), into that same placeholder. */
  async remakeView(jobId: string, modelChoice?: ModelChoice) {
    const c = cd(this.nodeEl(jobId))
    if (c?.kind !== 'gen' || c.op !== 'view' || !c.view) throw new Error('This is not a view.')
    const key = c.parentIds[0] ? this.nameOn(c.parentIds[0])?.key : undefined
    if (!key) throw new Error('Its front has no name now: name the front, then make the views again.')
    const v = await this.viewInputs(key)
    await this.s.runner.submit('view', viewInput(v, c.view), v.parents, { for: 'canvas' }, jobId, modelChoice)
  }

  /**
   * Placeholders with no job in the document and none running here (the page closed before it was
   * written down): each is asked of the relay, which either has it (it is followed and lands) or never
   * got it (its card says so). Run when the canvas opens.
   */
  async recoverPlaceholders(): Promise<number> {
    const doc = this.doc()
    let n = 0
    for (const e of alive(this.els())) {
      const c = cd(e)
      if (c?.kind !== 'gen' || c.state === 'completed' || this.canvas.imageOf(e)?.sha256) continue
      if (doc.jobs[c.id] || this.s.runner.liveInfo(c.id)) continue
      const r = await this.s.runner.adopt(c.id, c.parentIds)
      if (r === 'adopted' || r === 'unstarted') n++
    }
    return n
  }

  // ── the library: a key's refs out to the workspace, and back into a document ──

  /** Publish a key's refs as the next library version. */
  async publish(key: Key) {
    const doc = this.doc()
    const k = keyNamed(doc, key)
    const refs = refsList(doc).filter((r) => r.key === key && r.asset)
    if (!k || !refs.length) throw new Error(`Name at least one image ${key}_… first.`)
    const out = []
    for (const r of refs) out.push({ variant: r.variant, asset: await assetRef(this.s.relay, r.asset!) })
    const shelf = k.library?.shelf ?? AGENCY_SHELF
    const entry = await this.s.relay.publish(key, { kind: 'key', role: k.role, baseVer: k.library?.ver ?? 0, refs: out }, shelf)
    systemUpdate(this.s.doc, (d) => {
      const kk = keyNamed(d, key)
      if (kk) kk.library = libraryCopy(entry)
    }, 'publish')
  }

  /**
   * Bring a library version into this document: its images land on the canvas as named
   * pictures in a row (a copy; the library entry is never linked live). Variants this
   * document already has are replaced, and what was made from them is marked out of date.
   */
  async importEntry(entry: LibraryEntry) {
    const pictures: CanvasAsset[] = []
    const got: { variant: Variant; sha: string; w: number; h: number }[] = []
    for (const r of entry.refs ?? []) {
      const blob = await this.s.relay.fetchOutput(r.asset)
      const sha = await putBlob(blob)
      await putBlobAs(r.asset.sha256, blob)
      pictures.push(await assetData(sha, blob))
      const bmp = await createImageBitmap(blob).catch(() => null)
      got.push({ variant: r.variant, sha, w: bmp?.width ?? NODE.w, h: bmp?.height ?? NODE.h })
      bmp?.close?.()
      this.addAsset(sha, blob, 'uploaded', bmp ? { w: bmp.width, h: bmp.height } : undefined)
    }
    this.canvas.addAssets(pictures)
    const { minX: vx0, minY: vy0 } = this.canvas.visibleBounds()
    const start = nextSlot(this.els(), { maxX: vx0, minY: vy0 + 40 }, { w: (NODE.w + 40) * got.length, h: NODE.h })
    const nodes: { nodeId: string; variant: Variant; sha: string }[] = []
    const added: El[] = []
    got.forEach((g, i) => {
      const nodeId = newId('node')
      const h = Math.round((NODE.w * g.h) / Math.max(1, g.w))
      added.push(this.canvas.imageNode(
        { x: start.x + i * (NODE.w + 40), y: start.y, width: NODE.w, height: h, assetSha: g.sha, customData: { kind: 'pic', id: nodeId, asset: g.sha }, status: 'saved' },
      ))
      nodes.push({ nodeId, variant: g.variant, sha: g.sha })
    })
    for (const el of added) this.processing.add(el.id)
    this.setEls([...this.els(), ...added])
    systemUpdate(this.s.doc, (d) => {
      const now = new Date().toISOString()
      const lib = libraryCopy(entry)
      let k = keyNamed(d, entry.key)
      if (!k) {
        const id = newId('key')
        k = d.keys[id] = { id, v: 1, field_v: {}, key: entry.key, role: entry.role ?? 'character' }
      }
      Object.assign(k, { ...(entry.role ? { role: entry.role } : {}), library: lib })
      for (const n of nodes) {
        const existing = Object.values(d.refs).find((r) => r.key === entry.key && r.variant === n.variant)
        if (existing) {
          if (existing.asset && existing.asset !== n.sha) markStale(d, existing.asset, { kind: 'ref', id: existing.id }, `@${entry.key}_${n.variant} was replaced from the library.`, now)
          Object.assign(existing, { asset: n.sha, node: n.nodeId, role: k.role, named_at: now })
        } else {
          const id = newId('ref')
          d.refs[id] = { id, v: 1, field_v: {}, key: entry.key, variant: n.variant, role: k.role, asset: n.sha, node: n.nodeId, named_at: now }
        }
      }
    }, 'import')
    this.reveal(added.map((e) => e.id))
  }

  // ── jobs that land on the canvas ──

  private placeGen(jobId: string, op: 'generate' | 'view', parentIds: string[], sources: { el: El; id: string }[], at: { x: number; y: number; w: number; h: number }, view?: View) {
    let gen = makeGenPlaceholder(this.canvas, jobId, op, parentIds, at, { w: at.w, h: at.h }, view)
    let els = this.onSourceBoard([...this.els(), gen], gen, sources[0]?.el)
    gen = els.find((e) => e.id === gen.id) ?? gen
    sources.forEach((s, i) => {
      const arrow = makeArrow(this.canvas, s.el, gen, s.id, jobId, i)
      els = this.canvas.bindArrow([...els, arrow], arrow)
    })
    this.setEls(els)
    // The new node only: its inputs are where the person was looking, and fitting them too zoomed the view out under
    // the next click (UAT round 1 IMG-12: 62% to 52% on a Generate from a big sketch area).
    this.reveal([gen.id])
  }

  /**
   * A new result whose source sits on a board goes on that board too (owner decision 2026-10-15):
   * beside the source when that is clear (the board growing toward it), else the board's next free slot,
   * or just outside a board that cannot grow. `els` already holds `gen`; returns them with it placed.
   */
  private onSourceBoard(els: El[], gen: El, source: El | undefined, after?: El): El[] {
    const frameId = source?.frameId
    if (!frameId || !boardFrame(els, frameId)) return els
    // The next free slot after what it follows (the source, or the view made before it), in that row;
    // wrapping below the row from the source's left (owner BA1, BA4). Nothing already there moves.
    const box = (e: El) => ({ x: e.x, y: e.y, w: e.width, h: e.height })
    const fit = fitInto(els, frameId, [[gen.id]], undefined, () => ({ after: box(after ?? source), rowStart: source.x }))
    tellFull(frameId, fit)
    return withFields(this.canvas, els, fit.fields)
  }

  /** Screen pixels on the left the chrome covers (the board rail): reveal keeps new results right of it. */
  private inset = 0

  setInset(px: number) {
    this.inset = px
  }

  /**
   * Make sure new results land in view with their inputs. On our own engine: the smallest pan (a zoom out
   * only when they don't fit), right of the rail. Elsewhere: zoom out to them when any part is off-screen.
   */
  /** `animate` false: at once (Show on a question: its card must be there to take the focus). */
  reveal(ids: string[], animate = true) {
    const els = alive(this.els()).filter((e) => ids.includes(e.id))
    if (!els.length) return
    const b = bounds(els)
    const motion = animate && !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
    if (this.canvas.engine === 'own') {
      // Clear of the docked run box while one is open (canvas v2, owner 2026-12-11).
      bringIntoView(this.canvas, b, this.inset, motion, boxColumn.get())
      return
    }
    const { minX: vx0, minY: vy0, maxX: vx1, maxY: vy1 } = this.canvas.visibleBounds()
    if (b.minX >= vx0 && b.minY >= vy0 && b.maxX <= vx1 && b.maxY <= vy1) return
    this.canvas.fit(els, { zoomFactor: 0.85, animate: motion })
  }

  /** A failed canvas job was retried as a new job: move the node and its arrows to the new id. */
  retarget(oldId: string, newJobId: string) {
    const els = this.els()
    const old = byOwnId(els, oldId)
    if (!old) return
    const c = cd(old) as Extract<CustomData, { kind: 'gen' }>
    this.sync.moved.add(oldId)
    const gen = makeGenPlaceholder(this.canvas, newJobId, c.op, c.parentIds, { x: old.x, y: old.y }, { w: old.width, h: old.height }, c.view, c.shape)
    let next: El[] = els.map((e) => (e.id === old.id ? this.canvas.patch(e, { isDeleted: true }) : e))
    next.push(gen)
    const into = els.filter((e) => !e.isDeleted && cd(e)?.kind === 'provenance' && (cd(e) as { to: string }).to === oldId)
    into.forEach((a, i) => {
      const from = (cd(a) as { from: string }).from
      const fromEl = byOwnId(els, from)
      next = next.map((e) => (e.id === a.id ? this.canvas.patch(e, { isDeleted: true }) : e))
      if (fromEl) {
        const arrow = makeArrow(this.canvas, fromEl, gen, from, newJobId, i, c.op === 'view')
        next = this.canvas.bindArrow([...next, arrow], arrow)
      }
    })
    this.setEls(next, false)
  }

  /** Mirror job states into gen customData (failed, cancelled), so the canvas file matches the record. */
  syncGenStates(doc: ProductionDocument) {
    let changed = false
    const next = this.els().map((e) => {
      const c = cd(e)
      if (c?.kind !== 'gen' || e.isDeleted) return e
      const j = doc.jobs[c.id]
      if (j && j.state !== c.state && j.state !== 'completed') {
        changed = true
        return this.canvas.patch(e, { customData: { ...c, state: j.state } })
      }
      return e
    })
    if (changed) this.setEls(next, false)
  }

  /**
   * A canvas picture shows its current version (features/edit-canvas-pictures.clan): the document says
   * which (its frames with node, the latest picked); the element follows, in the same spot and width,
   * never as a canvas undo step, so the document's undo and redo of an Apply move the canvas too.
   * Returns how many pictures changed.
   */
  async syncPictureVersions(doc: ProductionDocument = this.doc()): Promise<number> {
    const want = new Map<string, string>()
    for (const f of Object.values(doc.frames)) if (f.node) want.set(f.node, currentPictureFrame(doc, f.node)!.asset)
    if (!want.size) return 0
    const change = alive(this.els()).filter((e) => {
      const img = imageOf(e)
      const sha = img && img.kind !== 'drawn' ? want.get(img.id) : undefined
      return !!sha && sha !== img!.asset
    })
    if (!change.length) return 0
    const add: CanvasAsset[] = []
    for (const e of change) {
      const sha = want.get(imageOf(e)!.id)!
      const blob = await getBlob(sha)
      if (blob) add.push(await assetData(sha, blob))
    }
    if (add.length) this.canvas.addAssets(add)
    const ids = new Set(change.map((e) => e.id))
    let n = 0
    const next = this.els().map((e) => {
      if (!ids.has(e.id)) return e
      const c = cd(e) as Extract<CustomData, { kind: 'pic' | 'gen' }>
      const sha = want.get(c.id)
      if (!sha || c.asset === sha) return e
      n++
      const a = doc.assets[sha]
      const height = a?.w && a?.h ? Math.round((e.width * a.h) / a.w) : e.height
      return this.canvas.patch(this.canvas.withAsset(e, sha), { height, customData: { ...c, asset: sha } })
    })
    if (n) this.setEls(next, false)
    return n
  }

  /** A canvas job finished: put the image in its node and size it. A view of a key is named key_view when that name is free. */
  async land(job: Job) {
    const out = job.outputs?.[0]
    const el = byOwnId(this.els(), job.jobId)
    if (!out || !el) return
    const blob = await getBlob(out.sha256)
    if (!blob) return
    await putBlobAs(out.sha256, blob)
    this.canvas.addAssets([await assetData(out.sha256, blob)])
    const c = cd(el) as Extract<CustomData, { kind: 'gen' }>
    const h = out.w && out.h ? Math.round((el.width * out.h) / out.w) : el.height
    const landed = this.els().map((e) => (e.id === el.id ? this.canvas.patch(this.canvas.withAsset(e, out.sha256), {
      height: h,
      customData: { ...c, state: 'completed', asset: out.sha256, ...(job.kind === 'mock' ? { mock: true } : {}) },
    }) : e))
    // Landed taller than its placeholder on a board: the board grows to hold it when it can.
    this.setEls(el.frameId ? withFields(this.canvas, landed, holdFields(landed, el.frameId)) : landed, false)
    // The landing is the crew's decision, citing the job and the refs it used, as for frames and clips.
    const why = landingWhy(this.s.doc, job.jobId, c.op === 'view' && c.view ? `the ${c.view} view on the canvas` : 'a picture on the canvas')
    if (this.s.doc.record) {
      const docId = this.s.doc.documentId?.()
      await this.s.doc.record(why.action, why.rationale, {
        agent: why.agent, cites: why.cites, ...(docId ? { targets: [`${docId}#jobs[${job.jobId}]`] } : {}),
      }).catch((e) => console.warn('could not record the canvas landing', e))
    }
    // A Generate on a sketch area lands as a frame made from it, with its crop (frame-aspect).
    const p = this.doc().jobs[job.jobId] ? purposeOf(this.doc().jobs[job.jobId]) : null
    if (p?.for === 'sketch') await systemUpdate(this.s.doc, (d) => { applySketchFrame(d, job, p.sketchId) }, 'frame')
    if (c.op === 'view' && c.view) this.claimViewName(job.jobId)
  }

  /**
   * A finished view takes its name (key_view, the key of the front it was made from) when the name
   * is free, or when the picture holding it is gone from the canvas: views made again after the
   * first ones were deleted stayed unnamed, so they formed no key group (no Stack, no link to the
   * Script as one character; owner, 2026-10-15). A name a picture on the canvas still holds stays.
   */
  claimViewName(nodeId: string): boolean {
    const el = this.nodeEl(nodeId)
    const c = el ? cd(el) : undefined
    if (c?.kind !== 'gen' || c.op !== 'view' || !c.view || !imageOf(el)?.asset || this.nameOn(nodeId)) return false
    const key = c.parentIds[0] ? this.nameOn(c.parentIds[0])?.key : undefined
    if (!key) return false
    const held = refByName(this.doc(), `${key}_${c.view}`)
    if (held?.node && this.nodeEl(held.node)) return false
    this.name(nodeId, key, c.view)
    return true
  }

  /** On open: every finished, unnamed view takes its free name (claimViewName). How many did. */
  claimViewNames(): number {
    let n = 0
    for (const e of alive(this.els())) if (this.claimViewName(e.id)) n++
    return n
  }

  scrollTo(nodeId: string) {
    const el = byOwnId(this.els(), nodeId)
    if (el) this.canvas.fit([el], { zoomFactor: 0.5, animate: true })
  }

  /** The text of a note node or loose text element (for labels). */
  textOfEl(elId: string): string {
    const el = this.els().find((e) => e.id === elId)
    return el ? textOf(el) : ''
  }
}

/** What a document keeps of the library version it copied (key.library). */
function libraryCopy(entry: LibraryEntry) {
  return { shelf: entry.shelf, key: entry.key, ver: entry.ver, by: entry.by, at: entry.at }
}

/** Keys no ref uses and never published go, with the links from them. */
function dropUnusedKeys(d: ProductionDocument) {
  const used = new Set(Object.values(d.refs).map((r) => r.key))
  for (const k of Object.values(d.keys)) {
    if (used.has(k.key) || k.library) continue
    delete d.keys[k.id]
    for (const l of Object.values(d.links ?? {})) if (l.from.kind === 'key' && l.from.id === k.id) delete d.links[l.id]
  }
}

/** A node's size on the canvas at this shape: 300 wide (as before), at most 400 tall. */
export function nodeSize(aspect: Aspect): { w: number; h: number } {
  const w = aspect.h > aspect.w * (NODE.h / NODE.w) ? Math.round((NODE.h * aspect.w) / aspect.h) : NODE.w
  return { w, h: Math.round((w * aspect.h) / aspect.w) }
}

export function viewLabel(v: View): string {
  return { front: 'Front', 'three-quarter': '3/4', side: 'Side', back: 'Back' }[v]
}

/** Where "Deleted · Undo" goes: the middle of what went, unless something still there covers that spot (UAT round 4
 *  F16: a sketch area under the Brief card put the chip on the card). Then just below the lowest thing covering it. */
export function undoSpot(b: { minX: number; minY: number; w: number; h: number }, live: readonly { x: number; y: number; width: number; height: number }[]): { x: number; y: number } {
  const at = { x: b.minX + b.w / 2, y: b.minY + b.h / 2 }
  const over = live.filter((e) => at.x >= e.x && at.x <= e.x + e.width && at.y >= e.y && at.y <= e.y + e.height)
  if (!over.length) return at
  return { x: at.x, y: Math.max(...over.map((e) => e.y + e.height)) + 24 }
}
