// JobInput.context (features/pt-dex-context.clan): the project's brand rules and the documents linked into the node
// reach Dex; a view and the non-director ops carry none; the request stays within the contract's limits.
import { describe, expect, it } from 'vitest'
import type { JobInput, NamedRef, ProductionDocument } from '../contracts/types'
import { loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { brandRows, brandWork, brandWords, CONTEXT_BUDGET, CONTEXT_OPS, ITEMS_MAX, LINKED_NOTE, TEXT_MAX, TOTAL_MAX, withContext } from './context'
import { READS_WORDS } from './linkedText'
import { OP_READS } from '../contracts/load'

const ex = loadJson<ProductionDocument>('examples/document.ad.json')
const S15 = { kind: 'shot', id: 'shot_01K7A000000000000000000015' } as const
const SCRIPT = { kind: 'script', id: 'script_01K7A00000000000000000000Z' } as const
const PALETTE = 'ref_01K7A00000000000000000000V'
const TYPE = 'ref_01K7A00000000000000000000W'
const RULE = 'ref_01K7A00000000000000000000X'
const NOTES = 'doc_01K7A000000000000000000009'

const ajv = makeAjv()
const validInput = (input: JobInput) => {
  const ok = ajv.validate(`${SCHEMA('relay-api')}#/$defs/JobInput`, input)
  return ok ? true : ajv.errors
}

describe('input.context', () => {
  it('carries the project’s brand in the order a picture op reads it: the palette, the rules, the type, each with a row', () => {
    const { input, rows } = withContext(ex, 'frame', S15, { text: 'wide' })
    const brand = input.context!.filter((c) => c.kind !== 'document')
    expect(brand).toEqual([
      { kind: 'palette', title: expect.any(String), text: 'Accents: Lumen blue #0B5FFF, #F4F1EA' },
      { kind: 'brand_rule', title: '@' + refName(ex.refs[RULE]), text: 'Do: Leave one cap height of clear space around the logo.' },
      { kind: 'typography', title: expect.any(String), text: 'Lumen Sans (headlines)' },
    ])
    expect(rows.filter((r) => r.kind === 'brand').map((r) => [r.ref, r.used_as])).toEqual([[PALETTE, 'brand palette'], [RULE, 'brand rule'], [TYPE, 'brand typography']])
    expect(validInput(input)).toBe(true)
  })

  it('carries a document linked into the node by its excerpt, never one linked elsewhere', () => {
    const onScript = withContext(ex, 'shot_list', SCRIPT, {})
    expect(onScript.input.context!.filter((c) => c.kind === 'document')).toEqual([{ kind: 'document', title: 'Client notes', text: 'Keep it calm. No running.' }])
    expect(onScript.rows.find((r) => r.kind === 'document')).toMatchObject({ ref: NOTES, used_as: 'background document', link_id: expect.any(String) })
    // The brand book is linked into nothing: never sent.
    expect(JSON.stringify(onScript.input)).not.toContain('Lumen brand book')
  })

  it('a view and the ops with no director read none; an input that has context is left as it was', () => {
    // resize and cutdown read context on their plan step only; write reads it since features/claude-layer.clan.
    for (const op of ['view', 'upscale', 'resize', 'cutdown', 'stitch'] as const) {
      const input: JobInput = { text: 'x' }
      expect(withContext(ex, op, S15, input).input).toBe(input)
    }
    expect(withContext(ex, 'write', S15, { text: 'x' }).input.context?.length).toBeGreaterThan(0)
    const given: JobInput = { context: [{ kind: 'note', text: 'mine' }] }
    expect(withContext(ex, 'frame', S15, given).input).toBe(given)
    expect(CONTEXT_OPS).not.toContain('view')
  })

  it('a project with no brand and nothing linked sends exactly what it did', () => {
    const bare = structuredClone(ex)
    bare.refs = {}
    bare.links = {}
    const input: JobInput = { text: 'x' }
    const out = withContext(bare, 'generate', { kind: 'group', id: 'node_x' }, input)
    expect(out.input).toBe(input)
    expect(out.rows).toEqual([])
  })

  it('a big brand board stays within the contract: 16 items, 2,000 characters each, 8,000 in all', () => {
    const big = structuredClone(ex)
    for (let i = 0; i < 30; i++) {
      const id = `ref_01K7A0000000000000000R${String(i).padStart(4, '0')}`
      big.refs[id] = { id, v: 1, field_v: {}, key: `rule${i}`, variant: 'main', role: 'brand_rule', rule: { kind: 'dont', text: 'never '.repeat(400) } } as NamedRef
    }
    const { input, rows } = withContext(big, 'frame', S15, {})
    expect(TEXT_MAX).toBe(2000)
    expect(TOTAL_MAX).toBe(8000)
    expect(input.context!.length).toBeLessThanOrEqual(ITEMS_MAX)
    expect(input.context!.every((c) => c.text.length <= TEXT_MAX && (c.title ?? '').length <= 200)).toBe(true)
    expect(input.context!.reduce((n, c) => n + c.text.length + (c.title?.length ?? 0), 0)).toBeLessThanOrEqual(TOTAL_MAX)
    expect(rows.length).toBe(input.context!.length)
    expect(validInput(input)).toBe(true)
  })

  it('a brand ref with nothing to say sends nothing', () => {
    const r = (x: Partial<NamedRef>) => ({ id: 'ref_x', v: 1, field_v: {}, key: 'k', variant: 'v', ...x }) as NamedRef
    expect(brandWords(r({ role: 'palette', swatches: [] }))).toBeUndefined()
    expect(brandWords(r({ role: 'typography' }))).toBeUndefined()
    expect(brandWords(r({ role: 'brand_rule', rule: { kind: 'dont', text: ' ' } }))).toBeUndefined()
    expect(brandWords(r({ role: 'brand_rule', rule: { kind: 'tone', text: 'Warm, never jokey' } }))).toEqual({ kind: 'brand_rule', text: 'Tone: Warm, never jokey' })
    expect(brandWords(r({ role: 'palette', swatches: [{ hex: 'ff6f59', name: 'Coral' }] }))).toEqual({ kind: 'palette', text: 'Coral #FF6F59' })
    expect(brandWords(r({ role: 'character' }))).toBeUndefined()
  })
})

function refName(r: NamedRef) {
  return `${r.key}_${r.variant}`
}


// UAT round 3 R3-2: the palette turned every picture into a 3-colour poster. The brand goes per op and per job.
describe('the brand per job (pt-canvas-r3)', () => {
  const bare = () => {
    const d = structuredClone(ex)
    d.links = Object.fromEntries(Object.entries(d.links).filter(([, l]) => l.role !== 'brand'))
    return d
  }
  const NODE = { kind: 'group', id: 'node_x' } as const
  const kinds = (input: JobInput) => (input.context ?? []).map((c) => c.kind)

  it('a plain photo gets the brand rule only: no palette, no type', () => {
    const { input } = withContext(bare(), 'generate', NODE, { text: 'a cottage at midday, photo' })
    expect(kinds(input)).toEqual(['brand_rule'])
  })

  it('brand work gets the palette as accents and the type: an ad, a product, a Brand board linked', () => {
    for (const input of [{ text: 'a poster for the harbour picnic' }, { text: 'x', refs: [{ id: 'r', role: 'product', asset: { sha256: 'sha256:' + 'a'.repeat(64), url: 'https://x/a', mime: 'image/png' } }] }] as JobInput[]) {
      const out = withContext(bare(), 'generate', NODE, input).input
      expect(kinds(out)).toEqual(['palette', 'brand_rule', 'typography'])
      expect(out.context!.find((c) => c.kind === 'palette')!.text.startsWith('Accents: ')).toBe(true)
    }
    expect(kinds(withContext(ex, 'frame', S15, { text: 'wide' }).input)).toContain('palette') // its storyboard has a Brand board
  })

  it('a brief with no Brand board linked is another client\'s work: none of the project\'s brand goes, unless ticked (UAT round 4 S2-6)', () => {
    const brief = { title: 'Let Them Sleep (Quietboil)', spine: {} } as JobInput['brief']
    // The live repro: the project's only brand (Harbour) went on the Quietboil frames, an "ad" in the words too.
    expect(brandWork(bare(), NODE, { brief })).toBe(false)
    expect(brandWork(bare(), NODE, { brief, text: 'the end card of the ad' })).toBe(false)
    expect(withContext(bare(), 'frame', NODE, { brief, text: 'the end card of the ad' }).input.context).toBeUndefined()
    // Ticked in the tray, it goes.
    expect(kinds(withContext(bare(), 'frame', NODE, { brief, text: 'x' }, { add: [PALETTE] }).input)).toEqual(['palette'])
    // A Brand board linked into what the shot reads: the brief is that brand's work.
    expect(kinds(withContext(ex, 'frame', S15, { brief, text: 'wide' }).input)).toContain('palette')
  })

  it('a Fill of the sky reads no brand at all, unless it is brand work', () => {
    expect(withContext(bare(), 'region_edit', NODE, { text: 'more sky' }).input.context).toBeUndefined()
    expect(kinds(withContext(bare(), 'region_edit', NODE, { text: 'put our logo on the sign' }).input)).toEqual(['palette', 'brand_rule', 'typography'])
  })

  it('the tray’s ticks leave one out, put one in, and make the palette strict', () => {
    const d = bare()
    const rows = brandRows(d, 'generate', NODE, { text: 'a cottage' })
    expect(rows.map((r) => [r.ref, r.on, r.byDefault])).toEqual([[PALETTE, false, false], [RULE, true, true], [TYPE, false, false]])
    const out = withContext(d, 'generate', NODE, { text: 'a cottage' }, { leave: [RULE], add: [PALETTE], strict: true }).input
    expect(out.context).toEqual([{ kind: 'palette', title: expect.any(String), text: 'Strict: Lumen blue #0B5FFF, #F4F1EA' }])
    // A selected note a Brand board links into makes it brand work (R2-5).
    expect(brandRows(d, 'generate', NODE, { text: 'a cottage' }, { work: true }).every((r) => r.on)).toBe(true)
  })

  it('a note a Brand board links into turns the brand on for the node it feeds', () => {
    const d = bare()
    const noteLink = Object.values(ex.links).find((l) => l.from.kind === 'text' || (l.from as { kind: string }).kind === 'note')
    expect(noteLink).toBeTruthy()
    const board = Object.values(ex.links).find((l) => l.role === 'brand')!.from
    d.links.lnk_brand_note = { id: 'lnk_brand_note', v: 1, field_v: {}, from: board, to: noteLink!.from, role: 'brand' } as never
    const fed = noteLink!.to
    expect(brandWork(d, fed, {})).toBe(true)
  })
})

// features/pt-context-budgets.clan: one table (common opReads), whole excerpts, linked notes as context.
describe('what each job reads of what is linked', () => {
  it('reads its budget and kinds from common opReads, the relay\'s table', () => {
    for (const [op, r] of Object.entries(OP_READS)) expect(CONTEXT_BUDGET[op]).toEqual([r!.context.chars, r!.context.kinds])
    expect(CONTEXT_BUDGET.frame[0]).toBe(2400)
    expect(CONTEXT_BUDGET.clip[1]).toEqual(['imagery', 'brand_rule', 'palette', 'note', 'media', 'document'])
    expect([...CONTEXT_OPS].sort()).toEqual(Object.keys(OP_READS).filter((k) => k !== 'edit_plan').sort())
    // Every op a linked note goes with keeps the note kind, or the relay would drop it.
    for (const op of READS_WORDS) expect(CONTEXT_BUDGET[op][1]).toContain('note')
  })

  it('sends a document\'s whole excerpt, up to the reader\'s 2,000 characters', () => {
    const d = structuredClone(ex)
    const whole = 'Lumen lamps run for ten years on one battery. '.repeat(41).trim()
    expect(whole.length).toBeGreaterThan(1800)
    d.documents![NOTES]!.excerpt = whole
    const doc = withContext(d, 'shot_list', SCRIPT, {}).input.context!.find((c) => c.kind === 'document')!
    expect(doc.text).toBe(whole)
    expect(validInput(withContext(d, 'shot_list', SCRIPT, {}).input)).toBe(true)
  })

  it('sends the notes linked into the node as linked notes on every op that reads them, never on input.text', () => {
    const d = structuredClone(ex)
    const TEXT = 'text_01K7A0000000000000000000T1'
    d.texts = { [TEXT]: { id: TEXT, v: 1, field_v: {}, node: 'el_t', words: 'Morning light; she never looks at the camera.' } } as never
    d.links = { ...d.links, link_01K7A0000000000000000000T1: { id: 'link_01K7A0000000000000000000T1', v: 1, field_v: {}, from: { kind: 'text', id: TEXT }, to: SCRIPT, role: 'note' } } as never
    for (const op of ['shot_list', 'write'] as const) {
      const out = withContext(d, op, SCRIPT, { text: 'Make it calm' })
      expect(out.input.text).toBe('Make it calm')
      expect(out.input.context).toContainEqual({ kind: 'note', title: LINKED_NOTE, text: 'Morning light; she never looks at the camera.' })
      expect(out.rows).toContainEqual(expect.objectContaining({ kind: 'text', ref: TEXT, used_as: 'note', included: true }))
      expect(validInput(out.input)).toBe(true)
    }
    // An op that reads no linked notes (an edit of a picture, a cut-down plan) sends none.
    for (const op of ['region_edit', 'frame_edit', 'clip_edit'] as const) {
      expect((withContext(d, op, SCRIPT, {}).input.context ?? []).some((c) => c.title === LINKED_NOTE)).toBe(false)
    }
  })
})
