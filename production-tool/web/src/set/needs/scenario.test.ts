// The whole of it offline, on a job shaped like the UAT run that got 0 of 20 right (features/producer-reads-all.clan): a site
// plan to scale, a detail plan with no scale, a render, a brief with a tender and a priced schedule that disagrees with the
// plan, Research, a note, and two things that cannot be read. Every name is made up. The Producer is a script: it answers what
// a model might, mistakes included (it forgets an exit, gets a size wrong, and says a bridge is there that is not). The
// engine is the real one. What is asserted is the promise: nothing linked is dropped, the list is complete, and the report
// never says a gap is met.
import { beforeAll, describe, expect, it } from 'vitest'
import type { ProductionDocument, SetFinding, SetPlanInput, SetPlanResult } from '../../contracts/types'
import type { BriefSource, OsMaterials } from '../../brief/os'
import { loadJson, makeAjv, SCHEMA } from '../../test/schemas'
import { applyPatch, planIn, planOf } from '../agent/diff'
import { loadSetEngine, type SetEngine } from '../engine'
import { newSet, type Proposal, type SetEntity } from '../model'
import { buildAll, type BuildDeps } from './build'
import { checkAll, tally } from './check'
import { inOrder, wordsOf } from './list'
import { readAll, type ReadDeps } from './read'
import { gather } from './sources'

const ex = loadJson<ProductionDocument>('examples/document.ad.json')
const SET = 'set_01K7A0000000000000000000ST'
const sha = (c: string) => `sha256:${c.repeat(64)}` as const
const id = (kind: string, n: string) => `${kind}_01K7A00000000000000000${n.padStart(4, '0')}`

const TENDER = ['[page 3]', 'The show site is 500 x 400 m.', 'No structure over 12 m high.', '[page 7]', 'A channel bridge for wheelchairs is required.', 'Public liability insurance of 10 million.'].join('\n')
const SCHEDULE = ['Structures, row 4: Food hall marquee 75 x 30 m | 1 | 41000', 'Structures, row 5: Bar marquee 40 x 15 m | 1 | 15500', 'Safety, row 9: Emergency exit | 6 | 850', 'Ground, row 12: Trackway road | 1200 | m²'].join('\n')

const files: OsMaterials = { asked: ['Lay out the Harbour Lanterns show.'], materials: [
  { id: 'tender.docx', name: 'Tender.docx', media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', text: TENDER, viewed: false },
  { id: 'schedule.xlsx', name: 'Schedule.xlsx', media_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', text: SCHEDULE, viewed: false },
  { id: 'bridge.pdf', name: 'Bridge drawings.pdf', media_type: 'application/pdf', text: '[page 1]\nBR-01', pages: 2, viewed: true },
  { id: 'old.doc', name: 'Method.doc', media_type: 'application/octet-stream', viewed: false },
] }
const os: BriefSource = {
  available: async () => true, list: async () => [], openUrl: () => '',
  read: async (documentId) => documentId === 'doc-brief'
    ? { documentId, title: 'Harbour Lanterns brief', appId: 'ie.napkin.brief-maker', dataSha256: sha('1'), version: 1, data: { background: { value: 'A winter light show by the harbour.' }, mandatories: ['Two visitor gates'], internal_fields: ['measurement'], measurement: 'Our margin is 30%.' } }
    : { documentId, title: 'Harbour visitors', appId: 'ie.napkin.campaign-research', dataSha256: sha('2'), version: 1, data: { campaign: {}, report: { headline: { text: 'Families arrive by foot.' } }, projection: { findings: { f1: { status: 'verified', statement: 'Most visitors come between five and seven.' } } } } },
  materials: async (d) => (d === 'doc-brief' ? files : { asked: [], materials: [] }),
  materialFile: async () => new Blob(['%PDF'], { type: 'application/pdf' }),
}

function project(): ProductionDocument {
  const d = structuredClone(ex)
  let n = 0
  const link = (from: { kind: string; id: string }, role: string) => { const l = { id: `link_${String(900 + n++).padStart(26, '0')}`, v: 1, field_v: {}, from, to: { kind: 'set', id: SET }, role }; (d.links as Record<string, unknown>)[l.id] = l }
  const ref = (i: string, c: string, role: string, label: string) => { d.refs[id('ref', i)] = { id: id('ref', i), v: 1, field_v: {}, key: `p${i.toLowerCase()}`, variant: 'main', role, asset: sha(c), label } as never; link({ kind: 'ref', id: id('ref', i) }, role) }
  ref('S', 'a', 'other', 'Overall layout')
  ref('F', 'b', 'layout', 'Food village plan 1:250')
  ref('R', 'c', 'style', 'Food hall at dusk')
  const brief = (i: string, title: string, doc: string, app: string, h: string, more: object) => {
    d.briefs ??= {}
    d.briefs[id('brief', i)] = { id: id('brief', i), v: 1, field_v: {}, title, source: { document_id: doc, app_id: app, data_sha256: sha(h), taken: 1, version: 1, at: '2026-12-01T00:00:00Z', how: 'link' }, spine: {}, ...more } as never
    link({ kind: 'brief', id: id('brief', i) }, 'brief')
  }
  brief('B', 'Harbour Lanterns brief', 'doc-brief', 'ie.napkin.brief-maker', '1', {})
  brief('E', 'Harbour visitors', 'doc-research', 'ie.napkin.campaign-research', '2', { research: { findings: [] } })
  d.texts = { [id('text', 'N')]: { id: id('text', 'N'), v: 1, field_v: {}, words: 'Keep the pier free of structures.' } } as never
  link({ kind: 'text', id: id('text', 'N') }, 'note')
  d.media = { [id('media', 'V')]: { id: id('media', 'V'), v: 1, field_v: {}, kind: 'video', file_name: 'walk.mp4', title: 'walk', asset: sha('d'), duration_s: 4, read: { state: 'read' } } } as never
  link({ kind: 'media', id: id('media', 'V') }, 'input')
  const set: SetEntity = { ...newSet('Harbour Lanterns'), id: SET }
  // 1,000 x 800 px of drawing over 500 x 400 m
  set.site.underlay = { ref: id('ref', 'S'), px: [1000, 800], m_per_px: 0.5, at: [0, 0], cal: { a: [0, 0], b: [100, 0], m: 50 } }
  d.sets = { [SET]: set as never }
  return d
}

const need = (what: string, stage: SetFinding['stage'], more: Partial<SetFinding> = {}): SetFinding => ({ what, stage, type: 'need', basis: 'stated', ...more })
// eight exits round the edge, as fractions of the whole drawing; each half of the cuts sees all eight on the whole
const EXITS: [number, number][] = [[0.05, 0.1], [0.5, 0.05], [0.95, 0.1], [0.95, 0.5], [0.95, 0.9], [0.5, 0.95], [0.05, 0.9], [0.05, 0.5]]
const SAYS: Record<string, SetFinding[]> = {
  'Overall layout': [
    need('Emergency exits', 'site', { basis: 'measured', kind: 'portal', count: 8, picture: 1, spots: EXITS }),
    need('Visitor gate', 'site', { basis: 'measured', kind: 'arch', count: 2, picture: 1, spots: [[0.3, 0.95], [0.7, 0.95]] }),
    need('Food hall marquee', 'structures', { basis: 'measured', kind: 'tent', picture: 1, box: [0.6, 0.6, 0.75, 0.675] }),
  ],
  'Food village plan 1:250': [need('Bar marquee', 'structures', { basis: 'measured', kind: 'tent', picture: 1, box: [0.2, 0.2, 0.4, 0.3] })],
  'Food hall at dusk': [need('Food hall marquee', 'structures', { basis: 'assumed', kind: 'tent', count: 2 })],
  'Tender.docx': [
    need('Show site', 'site', { w: 500, d: 400, where: 'page 3' }),
    { what: 'No structure over 12 m high', type: 'rule', stage: 'structures', basis: 'stated', h: 12, where: 'page 3' },
    need('Channel bridge for wheelchairs', 'site', { kind: 'bridge', count: 1, where: 'page 7' }),
    { what: 'Public liability insurance', type: 'cannot', stage: 'site', basis: 'stated', where: 'page 7' },
  ],
  'Schedule.xlsx': [
    need('Food hall marquee', 'structures', { kind: 'tent', count: 1, w: 75, d: 30, where: 'Structures, row 4' }),
    need('Bar marquee', 'structures', { kind: 'tent', count: 1, w: 40, d: 15, where: 'Structures, row 5' }),
    need('Emergency exit', 'site', { kind: 'portal', count: 6, where: 'Safety, row 9' }),
  ],
  'Harbour Lanterns brief': [need('Visitor gate', 'site', { count: 2, where: 'Mandatories' })],
}

describe('a job like the one that went wrong, offline', () => {
  let engine: SetEngine
  beforeAll(async () => { engine = await loadSetEngine() })

  it('reads the files of a brief a spin-off carried, whose own id Napkin cannot open', async () => {
    const doc = project()
    const b = doc.briefs![id('brief', 'B')]
    b.source = { ...b.source, document_id: '5c1f0f0e-0000-4000-8000-00000000000b', how: 'spinoff' }
    // as the host answers: an id that is not a library path is refused
    const host: BriefSource = { ...os, read: async (i) => { if (!i.startsWith('doc-')) throw new Error('400'); return os.read(i) } }
    const set = doc.sets![SET] as unknown as SetEntity
    const names = async (paths: Record<string, string> | null) => (await gather(doc, set, { os: host, paths, blob: async () => undefined })).map((s) => s.name)
    expect(await names({ [b.source.document_id]: 'doc-brief' })).toEqual(expect.arrayContaining(['Tender.docx', 'Schedule.xlsx']))
    // not known yet: said, never passed over
    expect(await names(null)).toContain('Files attached to Harbour Lanterns brief')
  })

  it('drops nothing linked, lists every finding, builds in stages and never calls a gap met', async () => {
    const doc = project()
    const sent: SetPlanInput[] = []
    const ajv = makeAjv()
    const check = (def: string, v: unknown) => { if (!ajv.validate(`${SCHEMA('relay-api')}#/$defs/${def}`, v)) throw new Error(`not the contract's ${def}: ${JSON.stringify(ajv.errors!.slice(0, 4).map((e) => [e.instancePath, e.message, e.params]))}`) }
    let failBridgePdf = true
    const reader = async (input: SetPlanInput): Promise<SetPlanResult> => {
      sent.push(structuredClone(input))
      check('JobInput', { setPlan: input })
      if (input.step === 'merge') {
        const by = new Map<string, string[]>()
        for (const f of input.findings!) { const k = wordsOf(f.what).join(' '); by.set(k, [...(by.get(k) ?? []), f.id]) }
        return { words: '', by: 'claude', groups: [...by.values()].filter((x) => x.length > 1).map((ids) => ({ ids })) }
      }
      const name = input.reading!.name
      if (input.reading!.file && failBridgePdf) { failBridgePdf = false; throw Object.assign(new Error('too much'), { code: 'timeout' }) }
      return { words: '', by: 'claude', read: { about: name }, findings: SAYS[name] ?? [] }
    }
    const pictures: ReadDeps['picture'] = async (p, cut) => ({ asset: { sha256: sha(cut ? 'e' : 'f'), url: 'https://cdn.example/x.jpg', mime: 'image/jpeg' }, w: 1536, h: 1229, ...(p ? {} : {}) })
    const readDeps: ReadDeps = { send: reader, picture: pictures, pdf: async () => ({ sha256: sha('9'), url: 'https://cdn.example/x.pdf', mime: 'application/pdf' }) }

    // ── READ ──
    const set0 = doc.sets![SET] as unknown as SetEntity
    const sources = await gather(doc, set0, { os, blob: async () => undefined })
    const { needs, reading, found } = await readAll(sources, readDeps, {}, new AbortController().signal)
    const state = Object.fromEntries(reading.sources.map((s) => [s.name, s.state]))
    expect(state).toEqual({
      'Overall layout': 'read', 'Food village plan 1:250': 'read', 'Food hall at dusk': 'read', 'Harbour Lanterns brief': 'read', 'What was asked for in Harbour Lanterns brief': 'read',
      'Tender.docx': 'read', 'Schedule.xlsx': 'read', 'Research: Harbour visitors': 'read', 'Note: Keep the pier free of structures.': 'read',
      'Bridge drawings.pdf': 'not_read', 'Method.doc': 'not_read', 'walk.mp4': 'not_read',
    })
    expect(reading.sources.filter((s) => s.state !== 'read').every((s) => !!s.why)).toBe(true)
    const words = sent.map((i) => i.reading?.text ?? '').join('\n')
    expect(words).toContain(SCHEDULE); expect(words).toContain(TENDER); expect(words).toContain('A winter light show by the harbour.')
    expect(words).toContain('Most visitors come between five and seven.'); expect(words).toContain('Keep the pier free')
    expect(words).not.toContain('margin')   // marked Internal only
    // the drawing under the plan goes whole and in cuts, whatever role it was linked with
    const drawn = sent.filter((i) => i.reading?.name === 'Overall layout')
    expect(drawn.length).toBe(2); expect(drawn.every((i) => i.refs!.length === 3)).toBe(true)

    // ── THE LIST ──
    const lines = inOrder(needs)
    const line = (w: string, type = 'need') => lines.find((r) => r.type === type && r.what.toLowerCase().includes(w.toLowerCase()))!
    for (const f of found) expect(lines.some((r) => r.sources?.some((s) => s.name === f.source) && wordsOf(r.what).join(' ') === wordsOf(f.finding.what).join(' ')), `${f.finding.what} from ${f.source}`).toBe(true)
    const exits = line('exit')
    expect(exits).toMatchObject({ count: 8, basis: 'assumed' }); expect(exits.places).toHaveLength(8)
    expect(exits.places![0]).toEqual([-225, -160])
    const clash = lines.filter((r) => r.type === 'conflict')
    expect(clash).toHaveLength(1)   // the render's count of 2 marquees is no conflict: a view is not a count
    expect(clash[0]).toMatchObject({ about: exits.id }); expect(clash[0]!.options!.map((o) => o.count).sort()).toEqual([6, 8])
    expect(line('food hall')).toMatchObject({ w: 75, d: 30, count: 1, basis: 'stated' }); expect(line('food hall').at).toEqual([87.5, 55])
    expect(line('bar marquee').on).toMatch(/Food village plan.*30% across, 25% down/)
    expect(line('insurance', 'cannot')).toBeTruthy(); expect(line('12 m', 'rule')).toBeTruthy()

    // ── BUILD ──
    let set: SetEntity = { ...set0, requirements: needs, reading }
    const undo: string[] = [], built: SetPlanInput[] = []
    const make = (kind: string, at: [number, number], more: object = {}) => ({ ...engine.defaults(kind, at), ...more })
    let bridgeSaid = 0
    const producer = async (input: SetPlanInput): Promise<SetPlanResult> => {
      built.push(structuredClone(input))
      check('JobInput', { setPlan: input })
      if (input.step === 'check') return { words: '', by: 'claude', judged: input.requirements!.map((r) => ({ id: r.id, status: 'met', why: 'Everything is under 12 m.' })) }
      const p: Proposal & { base_version: number } = { base_version: input.base_version, add: [], set: {} }, meets: Record<string, string[]> = {}
      for (const r of input.requirements ?? []) {
        if (r.type !== 'need') continue
        const have = r.items ?? []
        if (r.what.includes('exit')) {
          // forgets the last one, and puts it right when the check says so
          const at = have.length ? r.places!.slice(7) : r.places!.slice(0, 7)
          at.forEach((q, i) => p.add!.push({ id: `exit_${have.length + i + 1}`, ...make('portal', q, { label: 'Exit' }) } as never))
          meets[r.id] = [...have, ...at.map((_q, i) => `exit_${have.length + i + 1}`)]
        } else if (/bridge/i.test(r.what)) { bridgeSaid++; meets[r.id] = ['the_bridge'] }   // says so; builds nothing
        else if (/food hall/i.test(r.what)) {
          if (have.length) p.set![have[0]!] = { w: 75, d: 30 }
          else p.add!.push({ id: 'food_hall', ...make('tent', r.at!, { w: 30, d: 15 }) } as never)
          meets[r.id] = ['food_hall']
        } else (r.places ?? [r.at ?? [0, 0]]).forEach((q, i) => { const x = `${r.id}_${i}`; p.add!.push({ id: x, ...make(r.kind ?? 'prop', q as [number, number], r.w ? { w: r.w, d: r.d } : {}) } as never); (meets[r.id] ??= []).push(x) })
      }
      return { words: 'All of it is in place, the bridge too.', by: 'claude', proposal: p as never, meets }
    }
    const deps: BuildDeps = {
      send: producer, now: async () => set, accept: (plan, patch) => engine.accept(planIn(plan), patch), build: (plan) => engine.compile(planIn(plan)),
      write: async (accepted, w) => { undo.push(w); const next = applyPatch(planOf(set), accepted); set = { ...set, v: set.v + 1, site: { ...set.site, ...next.site }, items: next.items, cameras: next.cameras }; return true },
      note: async (fn) => { const n = structuredClone(set.requirements!), b = [...(set.reading!.built ?? [])]; fn(n, b as never); set = { ...set, requirements: n, reading: { ...set.reading!, built: b as never } } },
      pictures: async () => [],
    }
    const stages: string[] = []
    const end = await buildAll(deps, new AbortController().signal, (p) => { if (stages.at(-1) !== p.stage) stages.push(p.stage) })
    expect(end.error).toBeUndefined()
    expect(end).toMatchObject({ stop: 'done' })
    expect([set.site.w, set.site.d]).toEqual([500, 400])
    expect(stages.slice(0, 2)).toEqual(['site', 'structures'])
    // its first pass, and the polishing left until every stage has had one: an undo step each
    expect(undo.filter((u) => u.includes('structures'))).toHaveLength(2)

    // ── THE REPORT ──
    const live = await engine.compile(planIn(planOf(set)))
    const states = checkAll(set, live)
    const at = (w: string, type?: string) => states.get(line(w, type).id)!
    expect(at('exit')).toMatchObject({ status: 'met' }); expect(Object.keys(set.items).filter((i) => i.startsWith('exit_'))).toHaveLength(8)
    expect(at('food hall').status).toBe('met'); expect(set.items.food_hall).toMatchObject({ w: 75, d: 30 })
    // It said the bridge was there, twice: a round that changes nothing is the last one. It is not there.
    expect(bridgeSaid).toBe(2); expect(at('bridge')).toMatchObject({ status: 'missing' })
    const t = tally(set, states)
    expect(t).toMatchObject({ missing: 1, conflicts: 1, cannot: 1 }); expect(t.met).toBe(t.of - 1)

    // ── AN EDIT CHANGES THE ANSWER ──
    const { exit_3: _gone, ...left } = set.items
    const cut = { ...set, items: left }
    const after = checkAll(cut, await engine.compile(planIn(planOf(cut))))
    expect(after.get(line('exit').id)).toMatchObject({ status: 'partly', why: expect.stringContaining('7 there, 8 needed') })
    expect(after.get(line('12 m', 'rule').id)).toMatchObject({ status: 'unknown', ask: true })

    // ── AGAIN: only what is missing is asked for ──
    const n = built.length
    await buildAll(deps, new AbortController().signal, () => {})
    expect(built.slice(n).flatMap((i) => i.requirements!.filter((r) => r.type === 'need').map((r) => r.what))).toEqual(Array(2).fill('Channel bridge for wheelchairs'))
  }, 60_000)

  it('a set saved with its list and what was read is valid', () => {
    const doc = project()
    const s = doc.sets![SET] as unknown as SetEntity
    s.requirements = { r_exit: { rank: 'a0', what: 'Emergency exits', type: 'need', stage: 'site', basis: 'measured', count: 8, places: [[1, 2]], items: ['exit_1'], judged: { status: 'unknown', plan: 'x' } } }
    s.reading = { at: '2026-12-22T10:00:00Z', key: 'k', sources: [{ name: 'Plan', kind: 'drawing', state: 'part', why: 'Too small.' }] as never, questions: ['How big is it?'], built: ['site'] }
    const ajv = makeAjv()
    expect(ajv.validate(`${SCHEMA('set')}#/$defs/set`, s) || ajv.errors).toBe(true)
  })
})
