// A CanvasAdapter over plain objects, for tests of the real canvas controller (canvas/controller.test.ts, and the Producer's
// run placing its cast through the real controller, jobs/producer.test.ts). It records commits and region exports.

import type { CanvasAdapter, CanvasAsset, FrameIntent, ImageNodeIntent, RegionExport } from '../canvas/core/canvasAdapter'
import type { El } from '../canvas/scene'

type Rec = Record<string, unknown>

/** CanvasAdapter over plain objects: it records commits and region exports. */
export class FakeCanvas implements CanvasAdapter {
  readonly engine = 'own' as const
  els: El[] = []
  commits: { undoable: boolean; n: number }[] = []
  exports: RegionExport[] = []
  assets = new Map<string, CanvasAsset>()
  private n = 0
  elements(opts: { includeDeleted?: boolean } = {}) { return opts.includeDeleted ? [...this.els] : this.els.filter((e) => !e.isDeleted) }
  transact(fn: (els: readonly El[]) => readonly El[], opts: { undoable: boolean }) {
    const els = fn(this.els)
    this.els = [...els]
    this.commits.push({ undoable: opts.undoable, n: els.length })
  }
  gesture<T>(fn: () => T) { return fn() }
  onStep() { return () => {} }
  patch(el: El, fields: Partial<El>) { return { ...el, ...fields } as El }
  childrenOf(id: string) { return this.elements().filter((e) => e.frameId === id) }
  anchors() { return [] }
  setEmphasis() {}
  emphasis() { return {} }
  addAssets(a: CanvasAsset[]) { for (const x of a) this.assets.set(x.sha256, x) }
  imageOf(el: El) {
    if (el.type !== 'image') return null
    const sha = (el as El & { assetSha?: string }).assetSha ?? (el.customData as { asset?: string } | undefined)?.asset ?? null
    return { sha256: sha, loaded: !!sha && this.assets.has(sha) }
  }
  imageDataURL() { return null }
  withAsset(el: El, sha: string) { return { ...el, assetSha: sha, status: 'saved' } as El }
  capabilities() { return { coalesced: false, predicted: false, tilt: false, pressure: false } }
  async exportSvg() { return '<svg/>' }
  serialize() { return { engine: 'own' as const, elements: this.elements(), files: {} } }
  setTheme() {}
  destroy() {}
  private make(o: Rec): El { return { id: `el${++this.n}`, x: 0, y: 0, width: 0, height: 0, isDeleted: false, frameId: null, ...o } as unknown as El }
  imageNode(i: ImageNodeIntent) { return this.make({ type: 'image', ...i, ...(i.id ? { id: i.id } : {}) }) }
  provenanceArrow(i: { origin: { x: number; y: number }; customData: unknown }) { return this.make({ type: 'arrow', x: i.origin.x, y: i.origin.y, points: [[0, 0], [1, 1]], customData: i.customData }) }
  bindArrow(els: readonly El[]) { return [...els] }
  frameAround(i: FrameIntent) { return this.make({ type: 'frame', ...i }) }
  node(i: { id?: string; x: number; y: number; width: number; height: number; customData: unknown }) { return this.make({ type: 'rectangle', ...i }) }
  link(i: { linkId: string }) { return this.make({ type: 'arrow', customData: { kind: 'link', id: i.linkId } }) }
  board(i: { id?: string; x: number; y: number; width: number; height: number; title: string; boardId: string }) {
    return this.make({ type: 'frame', x: i.x, y: i.y, width: i.width, height: i.height, name: i.title, customData: { kind: 'board', id: i.boardId } })
  }
  sketchArea(i: { x: number; y: number; w: number; h: number; sketchId: string }) {
    return this.make({ type: 'rectangle', x: i.x, y: i.y, width: i.w, height: i.h, backgroundColor: '#ffffff', customData: { kind: 'sketch', id: i.sketchId } })
  }
  view() { return { scrollX: 0, scrollY: 0, zoom: 1, offsetLeft: 0, offsetTop: 0, selectedIds: [] } }
  selected: string[] = []
  select(ids: readonly string[]) { this.selected = [...ids] }
  visibleBounds() { return { minX: 0, minY: 0, maxX: 2000, maxY: 2000 } }
  sceneToViewport(p: { x: number; y: number }) { return p }
  viewportToScene(p: { x: number; y: number }) { return p }
  version() { return 0 }
  bounds() { return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 } }
  fit() {}
  refresh() {}
  onScroll() { return () => {} }
  onPointer() { return () => {} }
  onViewport() { return () => {} }
  isBusy() { return false }
  setActiveTool() {}
  async exportPng(_els?: readonly El[]) { return new Blob(['png']) }
  async exportRegion(req: RegionExport) { this.exports.push(req); return new Blob([`region ${this.exports.length}`], { type: 'image/png' }) }
}

