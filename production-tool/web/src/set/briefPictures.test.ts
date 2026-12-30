// The linked brief's own pictures as real Set refs (features/producer-whole-brief.clan, owner 2026-12-30): where they rank
// in what is sent, the role each goes as, how their bytes come from Napkin (checked by hash, kept, uploaded once), what is
// said when one cannot be had, and that Build from everything linked reads each once. Made-up pictures; no network.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetRef, BriefNode, BriefPicture, Link, ProductionDocument } from '../contracts/types'
import type { BriefSource, OsMaterial } from '../brief/os'
import { loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { sha256Of } from '../lib/hash'
import { setPlanRows } from '../ui/sendRows'
import { newSet } from './model'
import { newBrandClan } from '../brandClan/model'
import type { OsBrandClanRead } from '../brandClan/os'
import { briefPictureId, briefPictureRole, briefPictures, refsToSend, SET_REFS_MAX } from './refs'
import { clearBriefPictureTrouble, ensureBriefPicture, keepBriefPicture, keepKey, notSentWhy } from './briefPictures'
import { systemUpdate } from '../doc/store'
import { MAYA, modelStore } from '../test/model'
import { setPlanRefs } from './agent/jobs'
import { gather } from './needs/sources'

const SET = 'set_01K7A0000000000000000000ST'
const BRIEF = 'brief_01K7A0000000000000000000BP'
const sha = (c: string) => `sha256:${c.repeat(64)}`
let n = 0
const linkTo = (from: Link['from'], role: string): Link => ({ id: `link_${String(n++).padStart(26, '0')}`, v: 1, field_v: {}, from, to: { kind: 'set', id: SET }, role } as Link)

const CLAN: OsBrandClanRead = { documentId: 'doc-quay-clan', path: 'doc-quay-clan', name: 'Quay', version: 1, client: { id: 'cli_q', name: 'Quay' },
  data: { name: 'Quay', kit: { version: 2 }, visual: { colours: [], typography: [] }, voice: { tone: 'Plain.', rules: [] } } }
const bytesOf: Record<string, Blob> = {}
async function picture(word: string, type = 'image/png'): Promise<{ blob: Blob; sha: string }> {
  const blob = new Blob([`made-up picture: ${word}`], { type })
  const s = await sha256Of(blob)
  bytesOf[s] = blob
  return { blob, sha: s }
}

function doc(pictures: BriefPicture[], own = 1): ProductionDocument {
  const d = structuredClone(loadJson<ProductionDocument>('examples/document.ad.json'))
  d.sets = { [SET]: { ...newSet('Quay market'), id: SET } }
  for (let i = 0; i < own; i++) {
    const id = `ref_01K7A0000000000000000000R${i}`
    d.refs[id] = { id, v: 1, field_v: {}, key: `own${i}`, variant: 'front', role: 'texture', asset: sha(String(i)), label: `Own ${i}` } as never
    const l = linkTo({ kind: 'ref', id }, 'texture')
    d.links[l.id] = l
  }
  const b = { id: BRIEF, v: 1, field_v: {}, title: 'Quay brief', source: { document_id: 'doc-quay', app_id: 'ie.napkin.brief-maker', data_sha256: sha('b'), taken: 1, version: 1, at: '2026-12-30T00:00:00Z', how: 'link' }, spine: {}, pictures } as BriefNode
  d.briefs = { [BRIEF]: b }
  const bl = linkTo({ kind: 'brief', id: BRIEF }, 'brief')
  d.links[bl.id] = bl
  const clan = { ...newBrandClan(CLAN, 'pick'), id: 'bclan_01K7A0000000000000000000ZE', logo: { sha256: sha('f'), w: 10, h: 10 } }
  d.brand_clans = { [clan.id]: clan as never }
  const cl = linkTo({ kind: 'brand_clan', id: clan.id }, 'brand')
  d.links[cl.id] = cl
  return d
}

const pic = (s: string, label: string, more: Partial<BriefPicture> = {}): BriefPicture => ({ sha256: s, label, media_type: 'image/png', ...more })

function napkin(list: (OsMaterial & { bytes?: Blob })[]): BriefSource & { files: ReturnType<typeof vi.fn> } {
  const files = vi.fn(async (_doc: string, id: string) => list.find((m) => m.id === id)!.bytes!)
  return {
    available: async () => true, list: async () => [], openUrl: () => '',
    read: async () => ({ documentId: 'doc-quay', title: 'Quay brief', appId: 'ie.napkin.brief-maker', dataSha256: sha('b'), version: 1, data: { background: 'A market on the quay.' } }),
    materials: vi.fn(async () => ({ asked: [], materials: list.map(({ bytes: _b, ...m }) => m) })),
    materialFile: files, files,
  }
}

beforeEach(() => clearBriefPictureTrouble())

describe('where the brief\u2019s pictures go', () => {
  it('after the set\u2019s own pictures and before the logo, named ones first, inside the 8', () => {
    const d = doc([pic(sha('1a'), 'loose.png'), pic(sha('2b'), 'front.png', { caption: 'Timber stall front', role: 'material' }), pic(sha('3c'), 'mood.png', { role: 'mood' })])
    const { send, choices } = refsToSend(d, SET)
    expect(send.map((r) => r.name)).toEqual(['Own 0', 'Timber stall front', 'mood.png', 'loose.png', 'Quay logo (Brand Clan)'])
    expect(send.slice(1, 4).every((r) => r.from === 'brief')).toBe(true)
    expect(choices.filter((c) => c.fromBrief).map((c) => c.id)).toEqual([briefPictureId(BRIEF, sha('2b')), briefPictureId(BRIEF, sha('3c')), briefPictureId(BRIEF, sha('1a'))])
  })
  it('never push out the set\u2019s own pictures: the 8 fill with the set\u2019s first', () => {
    const d = doc(Array.from({ length: 6 }, (_, i) => pic(sha(`b${i}`), `b${i}.png`, { caption: `Brief ${i}` })), 7)
    const { send } = refsToSend(d, SET)
    expect(send).toHaveLength(SET_REFS_MAX)
    expect(send.filter((r) => !r.from).length).toBe(7)
  })
  it('go as a site map, colour, texture or style; never as artwork, a logo or a product', () => {
    expect(['site', 'Colour', 'texture', 'material', 'mood', 'artwork', 'logo', 'product', undefined].map(briefPictureRole))
      .toEqual(['site_map', 'colour', 'texture', 'texture', 'style', 'style', 'style', 'style', 'style'])
  })
  it('the send list shows them under From the brief, each with a tick', () => {
    const d = doc([pic(sha('2b'), 'front.png', { caption: 'Timber stall front' })])
    const row = setPlanRows(d, SET, { items: 0, checks: 0, scope: [], layout: true }).find((r) => r.key === 'refs')!
    expect(row.detail).toContain('from the brief: Timber stall front')
    expect(row.choices!.find((c) => c.id === briefPictureId(BRIEF, sha('2b')))!.label).toBe('From the brief: Timber stall front')
  })
  it('a picture the person also linked to the set goes once, as their ref', () => {
    const d = doc([pic(sha('0'), 'same.png', { caption: 'Same' })])
    expect(refsToSend(d, SET).send.filter((r) => r.sha === sha('0'))).toHaveLength(1)
    expect(briefPictures(d, SET)).toHaveLength(0)
  })
})

describe('their bytes, from Napkin', () => {
  it('are fetched once, checked by hash, kept, and uploaded like any ref with from: brief', async () => {
    const a = await picture('front'), b = await picture('mood')
    const d = doc([pic(a.sha, 'front.png', { caption: 'Timber stall front', role: 'material' }), pic(b.sha, 'mood.png')], 0)
    const os = napkin([{ id: 'm1', name: 'front.png', media_type: 'image/png', viewed: true, sha256: a.sha, bytes: a.blob }, { id: 'm2', name: 'mood.png', media_type: 'image/png', viewed: true, sha256: b.sha, bytes: b.blob }])
    const kept = new Map<string, Blob>()
    const upload = vi.fn(async (s: string): Promise<AssetRef> => {
      if (s.startsWith('sha256:ffff')) throw new Error('no logo bytes')
      if (!kept.has(s)) throw new Error('A picture is missing from this browser.')
      return { sha256: s as AssetRef['sha256'], url: `https://cdn.example/${s.slice(7, 12)}.png`, mime: 'image/png' }
    })
    const refs = await setPlanRefs(d, SET, upload, undefined, undefined, { os, blob: async (s) => kept.get(s), keep: async (s, x) => { kept.set(s, x) } })
    expect(refs.map((r) => [r.name, r.role, r.from])).toEqual([['Timber stall front', 'texture', 'brief'], ['mood.png', 'style', 'brief']])
    expect(os.materials).toHaveBeenCalledTimes(1)
    expect(os.files).toHaveBeenCalledTimes(2)
    const ajv = makeAjv()
    const input = { setPlan: { step: 'site', base_version: 0, plan: { site: { w: 40, d: 30 }, items: {} }, refs } }
    expect(ajv.validate(`${SCHEMA('relay-api')}#/$defs/JobInput`, input) || ajv.errors).toBe(true)
  })
  it('already in this browser: nothing is asked of Napkin', async () => {
    const a = await picture('here')
    const os = napkin([])
    await ensureBriefPicture(doc([]).briefs![BRIEF], pic(a.sha, 'here.png'), { os, blob: async () => a.blob })
    expect(os.materials).not.toHaveBeenCalled()
  })
  it('one that is not the picture the brief named is not sent, with why; the rest go', async () => {
    const a = await picture('good'), changed = await picture('changed since')
    const wrong = sha('9')
    const d = doc([pic(a.sha, 'good.png', { caption: 'Good' }), pic(wrong, 'old.png', { caption: 'Old' })], 0)
    const os = napkin([{ id: 'm1', name: 'good.png', media_type: 'image/png', viewed: true, sha256: a.sha, bytes: a.blob }, { id: 'm2', name: 'old.png', media_type: 'image/png', viewed: true, sha256: wrong, bytes: changed.blob }])
    const kept = new Map<string, Blob>()
    const upload = async (s: string): Promise<AssetRef> => {
      if (!kept.has(s)) throw new Error('missing')
      return { sha256: s as AssetRef['sha256'], url: 'https://cdn.example/x.png', mime: 'image/png' }
    }
    const refs = await setPlanRefs(d, SET, upload, undefined, undefined, { os, blob: async (s) => kept.get(s), keep: async (s, x) => { kept.set(s, x) } })
    expect(refs.map((r) => r.name)).toEqual(['Good'])
    expect(notSentWhy(briefPictureId(BRIEF, wrong))).toMatch(/not the one the brief named/)
    const row = setPlanRows(d, SET, { items: 0, checks: 0, scope: [], layout: true }).find((r) => r.key === 'refs')!
    expect(row.detail).toContain('Not sent last time: Old (The picture in Napkin is not the one the brief named')
  })
  it('with Napkin out of reach, says so', async () => {
    await expect(ensureBriefPicture(doc([]).briefs![BRIEF], pic(sha('7'), 'x.png'), { blob: async () => undefined })).rejects.toThrow(/Napkin could not be reached/)
  })
})

describe('Build from everything linked', () => {
  it('reads a brief picture once, by its hash, even when it is linked to the set too', async () => {
    const d = doc([pic(sha('0'), 'same.png', { caption: 'Same' })])
    const os = napkin([{ id: 'm1', name: 'same.png', caption: 'Same', media_type: 'image/png', viewed: true, sha256: sha('0') }, { id: 'm2', name: 'other.png', media_type: 'image/png', viewed: true, sha256: sha('8') }])
    const out = await gather(d, d.sets![SET] as never, { os, blob: async () => undefined })
    const pictures = out.filter((s) => s.kind === 'picture' || s.kind === 'drawing')
    expect(pictures.map((s) => s.name).filter((x) => /same|Own 0/i.test(x))).toEqual(['Own 0'])
    expect(pictures.some((s) => s.name === 'other.png')).toBe(true)
  })
  it('with Napkin out of reach, reads the whole copy the project keeps and says so', async () => {
    const d = doc([])
    d.briefs![BRIEF].whole = { parts: [{ path: 'background', label: 'Background', text: 'A market on the quay.' }, { path: 'budget_and_scope', label: 'Budget & scope', text: 'EUR 80,000 all in.' }] }
    const out = await gather(d, d.sets![SET] as never, { blob: async () => undefined })
    const brief = out.find((s) => s.kind === 'brief')!
    expect(brief.text).toBe('Background: A market on the quay.\nBudget & scope: EUR 80,000 all in.')
    expect(brief.why).toMatch(/Napkin could not be reached, so the copy the project keeps/)
  })
})

describe('Keep as a reference', () => {
  it('makes the picture one of the set\u2019s own references under its role, as one undo step; it then goes once, as the set\u2019s', async () => {
    const a = await picture('timber front')
    const s = modelStore()
    await s.create(MAYA, 'Quay')
    const base = doc([pic(a.sha, 'front.png', { caption: 'Timber stall front', role: 'material' })], 0)
    await systemUpdate(s, (d) => {
      d.sets = base.sets
      d.briefs = base.briefs
      for (const l of Object.values(base.links)) if (l.from.kind === 'brief') d.links[l.id] = l
    })
    await s.flush()
    const node = s.get().briefs![BRIEF]
    const os = napkin([])
    const id = await keepBriefPicture(s, SET, node, node.pictures![0], { os, blob: async () => a.blob })
    await s.flush()
    const ref = s.get().refs[id]!
    expect([ref.key, ref.variant, ref.role, ref.asset]).toEqual(['timberstallfront', 'brief', 'texture', a.sha])
    expect(Object.values(s.get().links).some((l) => l.from.id === id && l.to.id === SET && l.role === 'texture')).toBe(true)
    expect(briefPictures(s.get(), SET)).toHaveLength(0)
    expect(refsToSend(s.get(), SET).send.filter((r) => r.sha === a.sha).map((r) => r.from)).toEqual([undefined])
    expect(s.undoLabels().undo).toBe('keep the brief\u2019s picture Timber stall front as a reference'.replace('\u2019', "'"))
    expect((await s.undo()).done).toBe(true)
    expect(s.get().refs[id]).toBeUndefined()
    expect(briefPictures(s.get(), SET)).toHaveLength(1)
  })
  it('a picture that cannot be had is not kept, and nothing is written', async () => {
    const s = modelStore()
    await s.create(MAYA, 'Quay')
    const base = doc([pic(sha('7'), 'gone.png')], 0)
    await systemUpdate(s, (d) => { d.sets = base.sets; d.briefs = base.briefs })
    await expect(keepBriefPicture(s, SET, s.get().briefs![BRIEF], s.get().briefs![BRIEF].pictures![0], { blob: async () => undefined })).rejects.toThrow(/Napkin could not be reached/)
    expect(Object.keys(s.get().refs)).toHaveLength(0)
  })
  it('names it from its caption, never a name already taken', () => {
    const d = doc([], 0)
    expect(keepKey(d, pic(sha('1'), 'IMG_2041.JPG'))).toBe('img2041')
    expect(keepKey(d, pic(sha('1'), '12.png'))).toBe('briefpic')
    d.keys.k1 = { id: 'k1', v: 1, field_v: {}, key: 'quay', role: 'style' } as never
    expect(keepKey(d, pic(sha('1'), 'x.png', { caption: 'Quay' }))).toBe('quay2')
  })
})
