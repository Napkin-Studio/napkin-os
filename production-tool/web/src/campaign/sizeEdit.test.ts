// A size in the image editor (features/art-director.clan, slice B): the editor edits the size's plate (its picture
// without type), Apply keeps the earlier version as a frame with size_id, lays the type again on the edited plate, and
// leaves every other size alone. An edited size is not overwritten by Update sizes or What must stay unless asked.
// Finals, delivery, the export and the clean-up follow the new picture.

import { describe, expect, it, vi } from 'vitest'

vi.mock('../export', () => ({ assetBytes: async (a: { sha256: string }) => new TextEncoder().encode(a.sha256) }))
vi.mock('../jobs/assets', () => ({ assetRef: async (_r: unknown, sha: string) => ({ sha256: sha, url: `https://relay.test/${sha.slice(7, 15)}`, mime: 'image/png' }) }))
vi.mock('../lib/blobs', () => ({ getBlob: async () => undefined, putBlobAs: async () => undefined }))

import type { FormatSet, JobInput, ProductionDocument, Size } from '../contracts/types'
import { purposeNode, purposeOf, purposeWords, type JobPurpose } from '../model/purpose'
import { applySizeEdited, applySizeEditedStep, pickSizeVersion } from '../stages/imageEditor/apply'
import { subjectOf } from '../stages/imageEditor/subject'
import { currentSizeFrame, sizeVersions } from '../model/selectors'
import { SnapshotDocumentStore } from '../doc/store'
import { roots, unused } from '../doc/gc'
import { sizeFinalAsset } from '../doc/finals'
import { applySize, isEdited, landSizePlan, sendSize, setProtect, staleSizes, updateSizes } from './make'
import { fullPlan } from './delivery'
import { exportSizes } from './exportZip'

const sha = (c: string) => `sha256:${c.repeat(64)}`
const SET: FormatSet = { id: 'fset_01K7C00000000000000000CF01', v: 1, field_v: {}, master: { kind: 'ref', id: 'r_master', asset: sha('5'), w: 1536, h: 864 },
  pack: { pack_id: 'campaign-launch', pack_version: 'x' }, protect: { boxes: [] }, copy: { line: 'First light, every morning' } }
const A = 'size_01K7C00000000000000000CSA1'
const B = 'size_01K7C00000000000000000CSB1'
const C = 'size_01K7C00000000000000000CSC1'
const JOB = 'job_01K7C00000000000000000CJ01'

function size(id: string, over: Partial<Size> = {}): Size {
  return { id, v: 1, field_v: {}, set_id: SET.id, rank: id.slice(-2), format: { pack_id: 'social', pack_version: 'x', format_id: 'meta-reels-9x16' },
    aspect: { w: 1440, h: 2560 }, delivery: { width: 1440, height: 2560 }, safe_area: { type: 'insets', top: 14, right: 6, bottom: 35, left: 6, unit: '%' },
    method: 'crop', media: 'image', crop: { x: 525, y: 0, w: 486, h: 864 }, crop_by: 'rule', from_asset: sha('5'), status: 'ready',
    asset: sha('a'), plate: sha('b'), job_id: JOB, ...over }
}
function doc(): ProductionDocument {
  return {
    format_sets: { [SET.id]: SET },
    sizes: {
      [A]: size(A),
      [B]: size(B, { asset: sha('c'), plate: sha('d'), format: { pack_id: 'social', pack_version: 'x', format_id: 'meta-feed-image-1x1' }, aspect: { w: 1080, h: 1080 }, delivery: { width: 1080, height: 1080 } }),
      [C]: size(C, { method: 'regenerate', asset: sha('e'), plate: sha('f') }),
    },
    assets: { [sha('b')]: { sha256: sha('b'), kind: 'image', mime: 'image/png', origin: 'generated', w: 1152, h: 2048 } },
    frames: {}, refs: { r_master: { id: 'r_master', role: 'product', asset: sha('5') } }, jobs: { [JOB]: { id: JOB, state: 'completed' } },
    shots: {}, generations: {}, videos: {}, renders: {}, documents: {}, reviews: {}, exports: {}, brand_clans: {}, finals: {}, keys: {}, links: {},
    project: { title: 'First Light' },
  } as unknown as ProductionDocument
}
const EDIT = { sha: sha('9'), bytes: 10, w: 1152, h: 2048, edits: [{ op: 'fill', params: { words: 'a softer sky' } }] }

function deps(store: SnapshotDocumentStore) {
  const sent: { op: string; input: JobInput; ctx: unknown }[] = []
  return {
    sent,
    deps: { doc: store, canvas: { elements: () => [] }, relay: {}, runner: { submit: async (op: string, input: JobInput, _p: unknown, ctx: unknown) => { sent.push({ op, input, ctx }) } } } as never,
  }
}

describe('a size in the image editor', () => {
  it('keeps its purpose: the set is its node, the size its words', () => {
    const p: JobPurpose = { for: 'image_edit', target: { kind: 'size', sizeId: A } }
    const d = doc()
    expect(purposeNode(d, p, JOB)).toEqual({ kind: 'format_set', id: SET.id })
    expect(purposeOf({ purpose: purposeWords(p), node: purposeNode(d, p, JOB), inputs: [] })).toEqual(p)
  })

  it('opens the plate, not the typed picture, with ‹ › to the set\'s other sizes and Back to the Art Director screen', () => {
    const s = subjectOf(doc(), { kind: 'size', sizeId: B })!
    expect(s.sha).toBe(sha('d'))
    expect(s.back).toBe('Art Director')
    expect(s.prev?.id).toBe(A)
    expect(s.next?.id).toBe(C)
    expect(s.version).toBe(1)
    expect(s.versions).toEqual([])
  })

  it('Apply keeps the plate as made as v1, the edit as v2 (frames with size_id), and changes only that size', () => {
    const d = doc()
    const before = structuredClone(d.sizes)
    const f = applySizeEdited(d, A, EDIT, 'human:p_a', '2026-12-05T10:00:00.000Z')!
    const vs = sizeVersions(d, A)
    expect(vs.map((v) => [v.version, v.kind, v.asset, v.crew])).toEqual([[1, 'generated', sha('b'), 'wren'], [2, 'edited', sha('9'), 'rhea']])
    expect(f.parent_id).toBe(vs[0].id)
    expect(f.size_id).toBe(A)
    expect(d.sizes[A].plate).toBe(sha('9'))
    expect(d.sizes[A].edited).toEqual({ frame: f.id, by: 'human:p_a', at: '2026-12-05T10:00:00.000Z' })
    expect(d.assets[sha('9')]?.origin).toBe('edited')
    expect(d.sizes[B]).toEqual(before[B])
    expect(d.sizes[C]).toEqual(before[C])
    expect(currentSizeFrame(d, d.sizes[A])?.id).toBe(f.id)
    const s = subjectOf(d, { kind: 'size', sizeId: A })!
    expect(s.version).toBe(2)
    expect(s.purpose.parentFrameId).toBe(f.id)
  })

  it('the type is laid again on the edited plate (a free crop of it), and the landing keeps the edit as the plate', async () => {
    const store = new SnapshotDocumentStore(doc())
    const { sent, deps: dd } = deps(store)
    await applySizeEditedStep(store, A, EDIT, 'human:p_a')
    await sendSize(dd, SET.id, A, 'human:p_a', { retype: true })
    expect(sent).toHaveLength(1)
    const input = sent[0].input
    expect(input.image?.sha256).toBe(sha('9'))
    expect(input.resize?.method).toBe('crop')
    expect(input.resize?.crop).toEqual({ x: 0, y: 0, w: 1152, h: 2048 })
    expect(input.resize?.layers?.some((l) => l.kind === 'line')).toBe(true)
    expect(sent[0].ctx).toEqual({ for: 'size', setId: SET.id, sizeId: A })
    const d = store.get()
    expect(isEdited(d.sizes[A])).toBe(true)
    // The relay's result: a typed picture, and its own copy of the plate. The size keeps the edited plate.
    const jobId = d.sizes[A].job_id!
    const out = { sha256: sha('7'), url: 'https://x', mime: 'image/png', w: 1152, h: 2048 }
    applySize(d, { jobId, op: 'resize', outputs: [out], resize: { method: 'crop', layers: 1 } } as never, A, { sha256: sha('8'), kind: 'image', mime: 'image/png', origin: 'generated' })
    expect(d.sizes[A].asset).toBe(sha('7'))
    expect(d.sizes[A].plate).toBe(sha('9'))
    expect(currentSizeFrame(d, d.sizes[A])?.kind).toBe('edited')
  })

  it('a size made again from the master is no longer edited (the edit stays among its versions)', async () => {
    const store = new SnapshotDocumentStore(doc())
    const { deps: dd } = deps(store)
    await applySizeEditedStep(store, A, EDIT)
    await sendSize(dd, SET.id, A)
    expect(store.get().sizes[A].edited).toBeUndefined()
    expect(sizeVersions(store.get(), A)).toHaveLength(2)
  })

  it('picking v1 again shows the plate as made and is not an edit', () => {
    const d = doc()
    applySizeEdited(d, A, EDIT)
    const v1 = sizeVersions(d, A)[0]
    expect(pickSizeVersion(d, v1.id)).toBe(true)
    expect(d.sizes[A].plate).toBe(sha('b'))
    expect(d.sizes[A].edited).toBeUndefined()
  })
})

describe('an edited size is never silently made again', () => {
  const staleDoc = () => {
    const d = doc()
    for (const s of Object.values(d.sizes)) s.from_asset = sha('4') // made from an earlier master
    return d
  }
  it('Update sizes skips it, and Remake those too makes it again', async () => {
    const d = staleDoc()
    applySizeEdited(d, A, EDIT)
    const store = new SnapshotDocumentStore(d)
    const { sent, deps: dd } = deps(store)
    expect(staleSizes(store.get(), [], SET.id).map((s) => s.id)).toEqual([A, B, C])
    expect(await updateSizes(dd, SET.id, 'human:p_a')).toBe(2)
    await new Promise((r) => setTimeout(r, 0))
    expect(store.get().sizes[A].plate).toBe(sha('9'))
    expect(isEdited(store.get().sizes[A])).toBe(true)
    // Planned again from the new master first (slice C): the edited size is not among them.
    expect(sent.every((x) => (x.ctx as { for: string }).for === 'size_plan')).toBe(true)
    expect(sent.flatMap((x) => x.input.resize?.sizes?.map((s) => s.sizeId) ?? []).sort()).toEqual([B, C].sort())
    expect(store.get().sizes[A].job_id).toBe(JOB)
    expect(await updateSizes(dd, SET.id, 'human:p_a', [A], { withEdited: true })).toBe(1)
    const plan = sent.at(-1)!
    expect(plan.input.resize?.sizes?.map((s) => s.sizeId)).toEqual([A])
    const planJob = store.get().sizes[A].job_id!
    await landSizePlan(dd, { jobId: planJob, op: 'resize', sizePlan: { by: 'rules', sizes: [{ sizeId: A, method: 'crop', words: 'Cropped.' }] } } as never, { setId: SET.id })
    await new Promise((r) => setTimeout(r, 0))
    expect(isEdited(store.get().sizes[A])).toBe(false)
    expect(sent.at(-1)!.input.image?.sha256).toBe(sha('5'))
  })
  it('What must stay leaves it as it is and says how many were kept', async () => {
    const d = doc()
    applySizeEdited(d, A, EDIT)
    const store = new SnapshotDocumentStore(d)
    const { sent, deps: dd } = deps(store)
    const r = await setProtect(dd, SET.id, { boxes: [{ role: 'subject', x: 600, y: 100, w: 200, h: 400 }] }, 'human:p_a')
    expect(r.kept).toBe(1)
    expect(store.get().sizes[A].status).toBe('ready')
    expect(store.get().sizes[A].plate).toBe(sha('9'))
    expect(sent.some((x) => (x.ctx as { sizeId: string }).sizeId === A)).toBe(false)
  })
})

describe('finals, delivery, the export and the clean-up follow the edit', () => {
  it('the final and the export name the new picture; a full-size file made for the old one is out of date; GC keeps every version', async () => {
    const d = doc()
    d.sizes[A].full = { asset: sha('6'), from: sha('a'), scale: 4 }
    expect(sizeFinalAsset(d.sizes[A])).toBe(sha('6'))
    applySizeEdited(d, A, EDIT)
    d.sizes[A].job_id = 'job_01K7C00000000000000000CJ02'
    applySize(d, { jobId: 'job_01K7C00000000000000000CJ02', op: 'resize', outputs: [{ sha256: sha('7') }], resize: { method: 'crop', layers: 1 } } as never, A)
    expect(sizeFinalAsset(d.sizes[A])).toBe(sha('7'))
    expect(fullPlan(d.sizes[A])?.kind).toBe('upscale')
    const keep = roots(d, [])
    for (const s of [sha('7'), sha('9'), sha('b')]) expect(keep.has(s)).toBe(true)
    d.assets[sha('7')] = { sha256: sha('7'), kind: 'image', mime: 'image/png', origin: 'generated', w: 1152, h: 2048 }
    d.assets[sha('9')] = d.assets[sha('9')] ?? { sha256: sha('9'), kind: 'image', mime: 'image/png', origin: 'edited' }
    expect(unused(d, [])).not.toContain(sha('b'))
    d.assets[sha('c')] = { sha256: sha('c'), kind: 'image', mime: 'image/png', origin: 'generated' }
    d.assets[sha('e')] = { sha256: sha('e'), kind: 'image', mime: 'image/png', origin: 'generated' }
    const out = await exportSizes(d, SET.id, 'First Light', [A])
    expect(out.files).toBe(1)
  })
})
