// Make all sizes (features/campaign-formats.clan): the crop case table shared with the relay, the rule
// table over every format in the packs, the Campaign board's grid, the purpose round trip, the free
// request, and the export's names and manifest (no cost).

import { describe, expect, it, vi } from 'vitest'

vi.mock('../export', () => ({ assetBytes: async () => new Uint8Array([137, 80, 78, 71]) }))
import { unzipSync, strFromU8 } from 'fflate'
import cases from '../../../contracts/examples/crop-cases.json'
import type { DeliveryPx, FormatSet, ProductionDocument, ProtectBox, SafeArea, Size } from '../contracts/types'
import { purposeOf, purposeWords } from '../model/purpose'
import { isFreeRequest } from '../jobs/runner'
import { boardLayout, MIN_BOARD_W, tileSize } from './board'
import { cropBox, previewSize, protectedInside, safeFracs, panCrop, zoomCrop } from './crop'
import { channelOf, PACKS, planChoices, rowsOf } from './formats'
import { availableMethods, extendFits, extendSteps, methodFor, methodModels, methodWords, redrawWords, SET_REGENERATE_BELOW, setMethodFor, filled } from './rules'
import { deliveryInput, deliveryScale, fullPlan, printSpecOf } from './delivery'
import { checksFor, flagged } from './checks'
import { applySize, placeBoard, setProtect } from './make'
import { SnapshotDocumentStore } from '../doc/store'
import { keepsPick, onScreen, tilePick } from './pick'
import { exportSizes, fileName } from './exportZip'

describe('the subject-aware crop', () => {
  for (const c of (cases as { cases: { name: string; master: { w: number; h: number }; aspect: { w: number; h: number }; protect: ProtectBox[]; safeArea?: SafeArea; delivery?: DeliveryPx; crop: unknown; fits: boolean }[] }).cases) {
    it(`matches the relay: ${c.name}`, () => {
      const got = cropBox(c.master, c.aspect, c.protect, safeFracs(c.safeArea, c.delivery))
      expect(got.crop).toEqual(c.crop)
      expect(got.fits).toBe(c.fits)
    })
  }
  it('reads mm safe areas from the format\'s physical size', () => {
    const fr = safeFracs({ type: 'box', width: 5946, height: 2948, unit: 'mm', basis: 'full_size', anchor: 'centre' }, undefined, { width: 6096, height: 3048, unit: 'mm' })
    expect(fr[0]).toBeCloseTo(75 / 6096)
    expect(fr[1]).toBeCloseTo(50 / 3048)
  })
  it('previews keep the delivery shape at most 2048 px', () => {
    expect(previewSize({ width: 14400, height: 3600 })).toEqual({ width: 2048, height: 512 })
    expect(previewSize({ width: 320, height: 50 })).toEqual({ width: 320, height: 50 })
  })
  it('Adjust crop stays inside the master and keeps its shape', () => {
    const m = { w: 1536, h: 864 }
    const c = { x: 500, y: 0, w: 486, h: 864 }
    expect(panCrop(c, -900, 50, m)).toEqual({ x: 0, y: 0, w: 486, h: 864 })
    const z = zoomCrop(c, 0.5, m)
    expect(z.w / z.h).toBeCloseTo(486 / 864, 2)
    expect(z.x + z.w).toBeLessThanOrEqual(1536)
  })
})

const MASTER = { w: 1536, h: 864, media: 'image' as const }
const SUBJECT: ProtectBox[] = [{ role: 'subject', x: 690, y: 140, w: 160, h: 360 }]

describe('the rule table', () => {
  it('picks a method for every format of every pack, and every still method runs now', () => {
    for (const choice of planChoices()) {
      for (const row of rowsOf(choice)) {
        const m = methodFor(row, MASTER, SUBJECT)
        if (row.media === 'video') expect(m.unavailable).toBeTruthy()
        else {
          expect(m.now).toBe(m.method)
          expect(m.waits).toBeUndefined()
        }
      }
    }
  })
  it('an agency with Ideogram off regenerates on Gemini 3 Pro where it would extend', () => {
    const rows = rowsOf({ kind: 'plan', id: 'campaign-launch' })
    const wide: ProtectBox[] = [{ role: 'subject', x: 100, y: 100, w: 300, h: 600 }, { role: 'product', x: 1200, y: 400, w: 200, h: 300 }]
    const all = methodModels({ routing: { resize: ['runway'] }, allow: { claude: true, makers: ['runway', 'google', 'ideogram'] } } as never)
    expect(all.extend?.label).toBe('Ideogram 4.5')
    expect(all.regenerate?.label).toBe('Gemini 3 Pro')
    const noIdeogram = methodModels({ routing: { resize: ['runway'] }, allow: { claude: true, makers: ['runway', 'google'] } } as never)
    expect(noIdeogram.extend).toBeUndefined()
    const row = rows.find((r) => r.format.id === 'meta-feed-image-1x1')!
    expect(methodFor(row, MASTER, wide, availableMethods(all)).method).toBe('extend')
    expect(methodFor(row, MASTER, wide, availableMethods(noIdeogram)).method).toBe('regenerate')
    // The tray and the tile name the method and the model, never a price.
    expect(methodWords('extend', all)).toBe('Extend · Ideogram 4.5')
    expect(methodWords('regenerate', all)).toBe('Regenerate · Gemini 3 Pro')
    expect(methodWords('crop', all)).toBe('Crop') // no "free" or "paid" either (UAT round 4 S2-4)
    expect(methodWords('extend', noIdeogram)).toBe('Extend · off for your agency')
  })
  it('crops when the subject fits, extends when it does not, regenerates when an extend leaves it small', () => {
    const rows = rowsOf({ kind: 'plan', id: 'campaign-launch' })
    const by = (id: string) => rows.find((r) => r.format.id === id)!
    expect(methodFor(by('meta-feed-image-4x5'), MASTER, SUBJECT).method).toBe('crop')
    const wide: ProtectBox[] = [{ role: 'subject', x: 100, y: 100, w: 300, h: 600 }, { role: 'product', x: 1200, y: 400, w: 200, h: 300 }]
    expect(methodFor(by('meta-feed-image-1x1'), MASTER, wide).method).toBe('extend')
    // 9:16 from a landscape master fills about a third: more than three extend steps of 35 %, whose mirrored seed stacked
    // four suns (UAT round 4 S1-1), so it is redrawn at 9:16; 4:5 (2.2x) is three steps and extends.
    expect(filled(MASTER, { w: 9, h: 16 })).toBeGreaterThan(SET_REGENERATE_BELOW)
    expect(extendFits(MASTER, { w: 9, h: 16 })).toBe(false)
    expect(extendSteps(MASTER, { w: 4, h: 5 })).toBe(3)
    expect(extendSteps(MASTER, { w: 21, h: 9 })).toBe(1)
    expect(methodFor(by('meta-reels-9x16'), MASTER, wide).method).toBe('regenerate')
    // Regenerate is the last resort: a shape the master would fill under a quarter of.
    const sliver = { ...by('meta-reels-9x16'), format: { ...by('meta-reels-9x16').format, delivery_px: { width: 500, height: 2000 } } }
    expect(filled(MASTER, { w: 500, h: 2000 })).toBeLessThan(SET_REGENERATE_BELOW)
    expect(methodFor(sliver, MASTER, wide).method).toBe('regenerate')
    expect(methodFor(by('iab-728x90'), MASTER, SUBJECT).method).toBe('layout')
    expect(methodFor(by('iab-300x250'), MASTER, SUBJECT).method).toBe('crop')
  })
  it('an Art Director set redraws every still size at its own shape (owner, 2026-12-06); films are unchanged', () => {
    for (const choice of planChoices()) {
      for (const row of rowsOf(choice)) {
        const m = setMethodFor(row, MASTER, SUBJECT)
        if (row.media === 'video') expect(m).toEqual(methodFor(row, MASTER, SUBJECT))
        else expect(m).toMatchObject({ method: 'regenerate', now: 'regenerate' })
      }
    }
    // An agency that cannot redraw: the rule table as before, nothing lost.
    const rows = rowsOf({ kind: 'plan', id: 'campaign-launch' })
    const banner = rows.find((r) => r.format.id === 'iab-728x90')!
    expect(setMethodFor(banner, MASTER, SUBJECT, new Set(['crop', 'layout'])).method).toBe('layout')
    expect(redrawWords(['Gemini 3 Pro'])).toBe('Gemini 3 Pro')
    expect(redrawWords(['Gemini 3 Pro', 'Seedream 5.5', 'Nano Banana 2.1'])).toBe('best of Gemini 3 Pro, Seedream 5.5 or Nano Banana 2.1')
  })
  it('reads the paid methods from the sheet: no Flash regenerate, extend and regenerate offered', () => {
    const m = availableMethods()
    expect(m.has('extend') && m.has('regenerate') && m.has('crop')).toBe(true)
  })
  it('films need the ad; from the ad, a same-shape length is a re-edit and another shape a reframe', () => {
    const film = rowsOf({ kind: 'pack', id: 'film' }, [30, 15])
    const ad = { w: 1920, h: 1080, media: 'video' as const }
    expect(methodFor(film.find((r) => r.format.id === 'film-16x9' && r.length_s === 15)!, ad, []).method).toBe('reedit')
    expect(methodFor(film.find((r) => r.format.id === 'film-9x16')!, ad, []).method).toBe('reframe')
    expect(methodFor(film[0], ad, [], undefined, 30).waits).toBe('The ad itself')
  })
  it('the Campaign launch plan is 17 stills and 7 films, every one in a lane', () => {
    const rows = rowsOf({ kind: 'plan', id: 'campaign-launch' })
    expect(rows.filter((r) => r.media === 'image')).toHaveLength(17)
    expect(rows.filter((r) => r.media === 'video')).toHaveLength(7)
    for (const p of PACKS) for (const f of p.formats) expect(['film', 'social', 'ooh', 'print', 'display']).toContain(channelOf(f))
  })
})

describe('the Campaign board', () => {
  it('lays tiles out at true proportion in lane order, none overlapping', () => {
    const rows = rowsOf({ kind: 'plan', id: 'campaign-launch' })
    const L = boardLayout(rows.map((r) => ({ id: r.key, channel: r.channel, aspect: { w: r.format.delivery_px.width, h: r.format.delivery_px.height } })))
    expect(L.lanes.map((l) => l.channel)).toEqual(['film', 'social', 'ooh', 'print', 'display'])
    const boxes = Object.entries(L.tiles)
    for (const [id, b] of boxes) {
      const r = rows.find((x) => x.key === id)!
      const s = tileSize({ w: r.format.delivery_px.width, h: r.format.delivery_px.height })
      if (s.w > 90) expect(b.w / b.h).toBeCloseTo(r.format.delivery_px.width / r.format.delivery_px.height, 1)
      expect(b.x + b.w).toBeLessThanOrEqual(L.w)
      for (const [id2, c] of boxes) if (id2 !== id) expect(b.x < c.x + c.w && c.x < b.x + b.w && b.y < c.y + c.h && c.y < b.y + b.h).toBe(false)
    }
  })
  it('is never narrower than its header (UAT 2026-11-18: two 6 s films, and "Export at full size" ran off)', () => {
    const L = boardLayout([{ id: 'a', channel: 'film', aspect: { w: 9, h: 16 } }, { id: 'b', channel: 'film', aspect: { w: 1, h: 1 } }])
    expect(L.w).toBe(MIN_BOARD_W)
  })
})

const SET: FormatSet = { id: 'fset_01K7C00000000000000000CF01', v: 1, field_v: {}, master: { kind: 'picture', id: 'pic_0001xx', asset: `sha256:${'5'.repeat(64)}`, w: 1536, h: 864 }, pack: { pack_id: 'campaign-launch', pack_version: 'x' }, protect: { boxes: SUBJECT } }
function size(over: Partial<Size> = {}): Size {
  return { id: 'size_01K7C00000000000000000CS01', v: 1, field_v: {}, set_id: SET.id, rank: 'a0', format: { pack_id: 'social', pack_version: 'x', format_id: 'meta-reels-9x16' }, aspect: { w: 1440, h: 2560 }, delivery: { width: 1440, height: 2560 },
    safe_area: { type: 'insets', top: 14, right: 6, bottom: 35, left: 6, unit: '%' }, method: 'crop', media: 'image', crop: { x: 525, y: 0, w: 486, h: 864 }, status: 'making', job_id: 'job_01K7C00000000000000000CJ01', ...over }
}
const doc = (sizes: Size[]): ProductionDocument => ({ format_sets: { [SET.id]: SET }, sizes: Object.fromEntries(sizes.map((s) => [s.id, s])), assets: {}, refs: { r1: { id: 'r1', role: 'logo', asset: `sha256:${'a'.repeat(64)}`, key: 'brand', variant: 'logo' } }, jobs: {}, project: { title: 'First Light' } } as unknown as ProductionDocument)

describe('landing and the Review agent', () => {
  it('a crop lands as the size\'s picture; one cutting the subject needs a look', () => {
    const d = doc([size()])
    const out = { sha256: `sha256:${'6'.repeat(64)}`, url: 'https://x/y', mime: 'image/png', w: 1152, h: 2048 }
    applySize(d, { jobId: 'job_01K7C00000000000000000CJ01', outputs: [out] } as never, 'size_01K7C00000000000000000CS01')
    const s = d.sizes['size_01K7C00000000000000000CS01']
    expect(s.asset).toBe(out.sha256)
    // The subject (y 120..480) runs into Reels' bottom 35% (y > 561)? No: it fits the height; x 690..850 in 525..1011 with 6% sides.
    expect(s.checks?.subject_safe?.result).toBe('pass')
    expect(s.status).toBe('ready')
    const cut = doc([size({ crop: { x: 0, y: 0, w: 486, h: 864 } })])
    applySize(cut, { jobId: 'job_01K7C00000000000000000CJ01', outputs: [out] } as never, 'size_01K7C00000000000000000CS01')
    expect(cut.sizes['size_01K7C00000000000000000CS01'].status).toBe('look')
  })
  it('a job the size no longer names lands nowhere', () => {
    const d = doc([size({ job_id: 'job_01K7C00000000000000000CJ02' })])
    expect(applySize(d, { jobId: 'job_01K7C00000000000000000CJ01', outputs: [{ sha256: 'x' }] } as never, 'size_01K7C00000000000000000CS01')).toBeUndefined()
  })
  it('an Ignore is kept while the result stands', () => {
    const s = size({ crop: { x: 0, y: 0, w: 486, h: 864 }, checks: { subject_safe: { result: 'flag', note: 'x', ignored: { by: 'human:p_a', at: '2026-10-16T00:00:00Z' } } } })
    const c = checksFor(s, SET, doc([s]))
    expect(c.subject_safe?.ignored).toBeTruthy()
    expect(flagged({ checks: c })).toBe(false)
    expect(protectedInside({ x: 0, y: 0, w: 486, h: 864 }, SUBJECT)).toBe(false)
  })
})

describe('changing what must stay after the sizes exist', () => {
  const sub = (id: string, o: Partial<Size>) => size({ id, asset: `sha256:${'9'.repeat(64)}`, status: 'ready', ...o })
  it('crops follow and go out again; paid sizes are marked out of date; locked and person-cropped sizes stay', async () => {
    const crop = sub('size_01K7C00000000000000000CS11', { method: 'crop', crop: { x: 0, y: 0, w: 486, h: 864 }, crop_by: 'rule' })
    const person = sub('size_01K7C00000000000000000CS12', { method: 'crop', crop: { x: 5, y: 0, w: 486, h: 864 }, crop_by: 'person' })
    const paid = sub('size_01K7C00000000000000000CS13', { method: 'regenerate' })
    const locked = sub('size_01K7C00000000000000000CS14', { method: 'crop', locked: true, crop: { x: 0, y: 0, w: 486, h: 864 }, crop_by: 'rule' })
    const store = new SnapshotDocumentStore(doc([crop, person, paid, locked]))
    const sent: string[] = []
    const deps = {
      doc: store, canvas: {}, relay: {}, runner: { submit: async () => { sent.push('x') } },
    } as unknown as Parameters<typeof setProtect>[0]
    const r = await setProtect(deps, SET.id, { boxes: SUBJECT }, 'human:p_a')
    const d = store.get()
    expect(r).toEqual({ again: 2, stale: 1, kept: 0 })
    expect(d.format_sets[SET.id].protect?.boxes).toEqual(SUBJECT)
    expect(d.sizes[paid.id].status).toBe('stale')
    expect(d.sizes[locked.id].status).toBe('ready')
    expect(d.sizes[person.id].crop).toEqual({ x: 5, y: 0, w: 486, h: 864 })
    expect(d.sizes[crop.id].crop_by).toBe('rule')
    // The crop now keeps the subject: it was cut by the old crop (x 0..486 vs the subject at 690..850).
    expect(d.sizes[crop.id].crop!.x + d.sizes[crop.id].crop!.w).toBeGreaterThanOrEqual(850)
  })
})

describe('jobs', () => {
  it('a size job keeps its set and size in its purpose', () => {
    const p = { for: 'size' as const, setId: SET.id, sizeId: 'size_01K7C00000000000000000CS01' }
    expect(purposeOf({ purpose: purposeWords(p), node: { kind: 'format_set', id: SET.id }, inputs: [] })).toEqual(p)
  })
  it('only a crop is a free request', () => {
    expect(isFreeRequest({ op: 'resize', input: { resize: { method: 'crop', masterSize: { w: 1, h: 1 } } } })).toBe(true)
    expect(isFreeRequest({ op: 'resize', input: { resize: { method: 'extend', masterSize: { w: 1, h: 1 } } } })).toBe(false)
    expect(isFreeRequest({ op: 'generate', input: {} })).toBe(false)
  })
})

describe('Export zip', () => {
  it('names files <project>_<format-id>_<w>x<h> and the manifest says Confirm with the media owner, with no cost', async () => {
    const sha = `sha256:${'7'.repeat(64)}`
    const ooh = size({ id: 'size_01K7C00000000000000000CS02', format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-48-sheet' }, delivery: { width: 7200, height: 3600 }, asset: sha, status: 'ready', locked: true })
    const d = doc([ooh])
    d.assets = { [sha]: { sha256: sha, kind: 'image', mime: 'image/png', w: 2048, h: 1024, origin: 'generated', locations: [] } }
    // A preview says so in its name (audit D9); a file at the delivery size does not.
    expect(fileName('First Light', ooh, 2048, 1024)).toBe('first-light_uk-48-sheet_2048x1024_preview.png')
    expect(fileName('First Light', ooh, 7200, 3600)).toBe('first-light_uk-48-sheet_7200x3600.png')
    const out = await exportSizes(d, SET.id, 'First Light')
    const files = unzipSync(new Uint8Array(await out.blob.arrayBuffer()))
    expect(Object.keys(files).sort()).toEqual(['first-light_uk-48-sheet_2048x1024_preview.png', 'manifest.json'])
    const text = strFromU8(files['manifest.json'])
    expect(JSON.parse(text).files[0]).toMatchObject({ format_id: 'uk-48-sheet', method: 'crop', preview: true, locked: true, confirm: 'Confirm with the media owner' })
    expect(text).not.toMatch(/cost|usd|\$|credit/i)
  })
  it('at full size: the upscaled file at the delivery size, labelled with the model and the scale', async () => {
    const sha = `sha256:${'7'.repeat(64)}`
    const big = `sha256:${'8'.repeat(64)}`
    const ooh = size({ id: 'size_01K7C00000000000000000CS02', format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-48-sheet' }, delivery: { width: 7200, height: 3600 }, asset: sha, plate: sha, status: 'ready', full: { from: sha, asset: big, scale: 4, job_id: 'job_01K7C00000000000000000UP01' } })
    const banner = size({ id: 'size_01K7C00000000000000000CS03', format: { pack_id: 'display', pack_version: 'x', format_id: 'iab-300x250' }, delivery: { width: 300, height: 250 }, asset: sha, status: 'ready', method: 'layout' })
    const d = doc([ooh, banner])
    d.assets = { [sha]: { sha256: sha, kind: 'image', mime: 'image/png', w: 2048, h: 1024, origin: 'generated', locations: [] }, [big]: { sha256: big, kind: 'image', mime: 'image/png', w: 7200, h: 3600, origin: 'generated', locations: [] } } as never
    const out = await exportSizes(d, SET.id, 'First Light', undefined, { model: 'Magnific Precision Upscaler v2' })
    const files = unzipSync(new Uint8Array(await out.blob.arrayBuffer()))
    expect(out.name).toBe('first-light_campaign_full-size.zip')
    expect(Object.keys(files)).toContain('first-light_uk-48-sheet_7200x3600.png')
    const m = JSON.parse(strFromU8(files['manifest.json']))
    expect(m.files.find((f: { format_id: string }) => f.format_id === 'uk-48-sheet')).toMatchObject({ delivery: 'upscaled', upscale: { model: 'Magnific Precision Upscaler v2', scale: 4 }, preview: false })
    expect(m.files.find((f: { format_id: string }) => f.format_id === 'iab-300x250')).toMatchObject({ delivery: 'exact', method: 'layout' })
    expect(JSON.stringify(m)).not.toMatch(/cost|usd|\$|credit/i)
  })
  it('at full size with a print spec: the CMYK PDF and the PNG master with the bleed, and the manifest says the spec', async () => {
    const sha = `sha256:${'7'.repeat(64)}`
    const big = `sha256:${'8'.repeat(64)}`
    const master = `sha256:${'a'.repeat(64)}`
    const pdf = `sha256:${'b'.repeat(64)}`
    const print = {
      master, pdf, spec: 'Global UK/IE 48-sheet: 1/10-scale artwork 609.6 x 304.8 mm, 3 mm bleed, 300 dpi, CMYK PDF FOGRA39', scale: 10, dpi: 300, bleed_mm: 3,
      colour: 'cmyk-fogra39', profile: 'FOGRA39L Coated (colord, CC0-1.0)', trim_px: { width: 7200, height: 3600 },
      bleed_px: { left: 35, top: 35, right: 36, bottom: 36 }, file_px: { width: 7271, height: 3671 },
    }
    const ooh = size({ id: 'size_01K7C00000000000000000CS02', format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-48-sheet' }, delivery: { width: 7200, height: 3600 }, asset: sha, plate: sha, status: 'ready', full: { from: sha, asset: big, scale: 4, job_id: 'job_01K7C00000000000000000UP01', print } })
    const d = doc([ooh])
    d.assets = {
      [sha]: { sha256: sha, kind: 'image', mime: 'image/png', w: 2048, h: 1024, origin: 'generated' },
      [big]: { sha256: big, kind: 'image', mime: 'image/png', w: 7200, h: 3600, origin: 'generated' },
      [master]: { sha256: master, kind: 'image', mime: 'image/png', w: 7271, h: 3671, origin: 'generated' },
      [pdf]: { sha256: pdf, kind: 'document', mime: 'application/pdf', origin: 'generated' },
    } as never
    const out = await exportSizes(d, SET.id, 'First Light', undefined, { model: 'Magnific Precision Upscaler v2' })
    const files = unzipSync(new Uint8Array(await out.blob.arrayBuffer()))
    expect(Object.keys(files).sort()).toEqual(['first-light_uk-48-sheet_7271x3671.pdf', 'first-light_uk-48-sheet_7271x3671.png', 'manifest.json'])
    expect(out.files).toBe(1)
    const f = JSON.parse(strFromU8(files['manifest.json'])).files[0]
    expect(f).toMatchObject({
      file: 'first-light_uk-48-sheet_7271x3671.png', preview: false, delivery: 'upscaled', file_px: { width: 7271, height: 3671 },
      print: {
        spec: print.spec, scale: '1:10', dpi: 300, trim_mm: { width: 609.6, height: 304.8 }, bleed_mm: 3,
        trim_px: { width: 7200, height: 3600 }, bleed_px: { left: 35, top: 35, right: 36, bottom: 36 }, file_px: { width: 7271, height: 3671 },
        pdf: { file: 'first-light_uk-48-sheet_7271x3671.pdf', colour: 'CMYK', condition: 'cmyk-fogra39' },
        png: { file: 'first-light_uk-48-sheet_7271x3671.png', colour: 'sRGB' },
      },
    })
  })
})

describe('print spec (features/print-ready-48-sheet.clan)', () => {
  it('the 48-sheet sends the pack\'s print spec and bleed; a format with none sends nothing', () => {
    const ooh = size({ format: { pack_id: 'ooh-uk-ie', pack_version: 'x', format_id: 'uk-48-sheet' }, delivery: { width: 7200, height: 3600 }, bleed_mm: 1 })
    // The bleed is the pack's now (3 mm, Global), not the copy the size took when it was made.
    expect(printSpecOf(ooh)).toEqual({ spec: expect.stringContaining('Global UK/IE 48-sheet'), scale: 10, dpi: 300, bleedMm: 3, colour: 'cmyk-fogra39' })
    expect(printSpecOf(size({ format: { pack_id: 'display', pack_version: 'x', format_id: 'iab-300x250' } }))).toBeNull()
    // The pack's delivery size is the 1/10-scale artwork at 300 dpi: 609.6 x 304.8 mm.
    const f = PACKS.flatMap((p) => p.formats).find((x) => x.id === 'uk-48-sheet')!
    expect(f.delivery_px).toEqual({ width: Math.round((f.width / f.print!.scale / 25.4) * f.print!.dpi), height: Math.round((f.height / f.print!.scale / 25.4) * f.print!.dpi) })
  })
})

describe('phase 4: paid sizes, plates and full size', () => {
  const PLATE = `sha256:${'7'.repeat(64)}`
  const out = { sha256: `sha256:${'6'.repeat(64)}`, url: 'https://x/y', mime: 'image/png', w: 1152, h: 2048 }
  it('a paid size lands with its plate, which Edit type draws on again', () => {
    const d = doc([size({ method: 'extend' })])
    const plate = { sha256: PLATE, kind: 'image', mime: 'image/png', origin: 'generated', locations: [], w: 1152, h: 2048 } as never
    applySize(d, { jobId: 'job_01K7C00000000000000000CJ01', op: 'resize', outputs: [out], resize: { method: 'extend', crop: { x: 0, y: 0, w: 1536, h: 864 }, previewPx: { width: 1152, height: 2048 } } } as never, 'size_01K7C00000000000000000CS01', plate)
    const s = d.sizes['size_01K7C00000000000000000CS01']
    expect(s.plate).toBe(PLATE)
    expect(d.assets[PLATE]).toBeTruthy()
    // The crop the size had is kept: a paid size's job says the whole master.
    expect(s.crop).toEqual({ x: 525, y: 0, w: 486, h: 864 })
  })
  it('an upscale lands as the size\'s full file only for the picture it was made for', () => {
    const d = doc([size({ asset: out.sha256, plate: PLATE, full: { from: out.sha256, job_id: 'job_01K7C00000000000000000UP01', scale: 4 } })])
    applySize(d, { jobId: 'job_01K7C00000000000000000UP01', op: 'upscale', outputs: [{ ...out, sha256: `sha256:${'8'.repeat(64)}` }] } as never, 'size_01K7C00000000000000000CS01')
    const s = d.sizes['size_01K7C00000000000000000CS01']
    expect(s.full?.asset).toBe(`sha256:${'8'.repeat(64)}`)
    expect(s.asset).toBe(out.sha256)
    expect(fullPlan(s)).toEqual({ kind: 'ready', scale: 4 })
    // A new picture (Redo, Edit type) puts it out of date: the next Export at full size upscales again.
    expect(fullPlan({ ...s, asset: `sha256:${'9'.repeat(64)}` })).toEqual({ kind: 'upscale', scale: 4 })
  })
  it('an upscale with a print package keeps it on the full file (features/print-ready-48-sheet.clan)', () => {
    const d = doc([size({ asset: out.sha256, plate: PLATE, full: { from: out.sha256, job_id: 'job_01K7C00000000000000000UP01', scale: 4 } })])
    const o = (c: string, mime: string) => ({ sha256: `sha256:${c.repeat(64)}`, url: 'https://x/y', mime })
    const print = {
      spec: 'Global UK/IE 48-sheet', scale: 10, dpi: 300, bleedMm: 3, colour: 'cmyk-fogra39', profile: 'FOGRA39L Coated (colord, CC0-1.0)',
      trimPx: { width: 7200, height: 3600 }, bleedPx: { left: 35, top: 35, right: 36, bottom: 36 }, filePx: { width: 7271, height: 3671 },
      master: { ...o('a', 'image/png'), w: 7271, h: 3671 }, pdf: o('b', 'application/pdf'),
    }
    applySize(d, { jobId: 'job_01K7C00000000000000000UP01', op: 'upscale', outputs: [{ ...out, sha256: `sha256:${'8'.repeat(64)}` }], print } as never, 'size_01K7C00000000000000000CS01')
    expect(d.sizes['size_01K7C00000000000000000CS01'].full?.print).toEqual({
      master: `sha256:${'a'.repeat(64)}`, pdf: `sha256:${'b'.repeat(64)}`, spec: 'Global UK/IE 48-sheet', scale: 10, dpi: 300, bleed_mm: 3,
      colour: 'cmyk-fogra39', profile: 'FOGRA39L Coated (colord, CC0-1.0)', trim_px: { width: 7200, height: 3600 },
      bleed_px: { left: 35, top: 35, right: 36, bottom: 36 }, file_px: { width: 7271, height: 3671 },
    })
  })
  it('Export at full size: x4, else x8, under Magnific\'s 25.3 MP (the relay\'s vectors)', () => {
    // The 48-sheet as the pack has it (audit D6): the plate goes at 1778 x 889 and Magnific returns 7112 x 3556.
    expect(deliveryScale([2048, 1024], [7200, 3600])).toBe(4)
    expect(deliveryInput([2048, 1024], [7200, 3600], 4)).toEqual([1778, 889])
    expect(deliveryScale([2048, 1024], [6096, 3048])).toBe(4)
    expect(deliveryInput([2048, 1024], [6096, 3048], 4)).toEqual([1524, 762])
    expect(deliveryScale([1024, 1024], [5000, 5000])).toBe(8)
    expect(deliveryScale([2048, 512], [14400, 3600])).toBe(8)
    expect(deliveryInput([2048, 512], [14400, 3600], 8)).toEqual([1257, 314])
    expect(deliveryScale([300, 250], [300, 250])).toBeNull()
    expect(deliveryScale([728, 90], [1456, 180])).toBeNull()
    expect(fullPlan(size({ asset: out.sha256, delivery: { width: 300, height: 250 } }))).toEqual({ kind: 'exact' })
    expect(fullPlan(size({ asset: out.sha256 }))).toEqual({ kind: 'preview' }) // no plate yet
    expect(fullPlan(size({ asset: out.sha256, plate: PLATE }))).toEqual({ kind: 'upscale', scale: 4 })
  })
  it('a layout is free like a crop; extend and regenerate are not', () => {
    const req = (method: string) => ({ op: 'resize', input: { resize: { method } } }) as never
    expect(isFreeRequest(req('layout'))).toBe(true)
    expect(isFreeRequest(req('extend'))).toBe(false)
    expect(isFreeRequest(req('regenerate'))).toBe(false)
  })
})

describe('one tile bar at a time, boards placed clear (owner bug 2026-10-16)', () => {
  it('picking a tile on another board closes the first; its flags close with it; clear closes all', () => {
    tilePick.clear()
    tilePick.pick('fset_a', 'size_1')
    tilePick.toggleFlags('fset_a', 'size_1')
    expect(tilePick.get()).toEqual({ setId: 'fset_a', sizeId: 'size_1', flags: true })
    tilePick.pick('fset_b', 'size_9')
    expect(tilePick.get()).toEqual({ setId: 'fset_b', sizeId: 'size_9', flags: false })
    tilePick.toggleFlags('fset_b', 'size_9')
    tilePick.toggleFlags('fset_b', 'size_9')
    expect(tilePick.get()?.flags).toBe(false)
    tilePick.clear()
    expect(tilePick.get()).toBeNull()
  })
  it('a click outside the tiles, bars, trays and menus clears it; the tile panned off screen too', () => {
    const at = (cls: string) => ({ closest: (sel: string) => (sel.split(', ').some((c) => c === `.${cls}`) ? {} : null) }) as unknown as Element
    expect(keepsPick(at('cb-tile'))).toBe(true)
    expect(keepsPick(at('cb-float'))).toBe(true)
    expect(keepsPick(at('excalidraw'))).toBe(false)
    expect(keepsPick(null)).toBe(false)
    expect(onScreen({ left: -300, top: 10, right: -20, bottom: 200 }, { w: 1200, h: 800 })).toBe(false)
    expect(onScreen({ left: 1100, top: 10, right: 1300, bottom: 200 }, { w: 1200, h: 800 })).toBe(true)
  })
  it('a second board from another master lands clear of the first and of every picture', () => {
    const el = (id: string, x: number, y: number, width: number, height: number, kind?: string) => ({ id, x, y, width, height, type: 'rectangle', isDeleted: false, customData: kind ? { kind, id } : undefined }) as never
    const first = el('b1', 600, 0, 1800, 1400, 'board')
    const masterA = el('m1', 0, 0, 500, 280)
    const masterB = el('m2', 0, 400, 500, 280)
    const box = placeBoard([first, masterA, masterB], masterB as never, 1800, 1400)
    const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; width: number; height: number }) => a.x < b.x + b.width && b.x < a.x + a.w && a.y < b.y + b.height && b.y < a.y + a.h
    for (const e of [first, masterA, masterB] as { x: number; y: number; width: number; height: number }[]) expect(overlap(box, e)).toBe(false)
    expect(box.y).toBe(400)
  })
})
