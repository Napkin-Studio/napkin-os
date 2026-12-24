// @vitest-environment happy-dom
// The size planner's choice (features/art-director.clan, owner 2026-12-06, decisions A and B): Fable takes effect only
// after its warning (Keep Opus / Use Fable), never silently; the browser remembers each person's last choice; the set's
// choice, the linked notes, documents and logo, and the linked reference pictures reach the plan step.

import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../jobs/assets', () => ({ assetRef: async (_r: unknown, sha: string) => ({ sha256: sha, url: `https://relay.test/${sha.slice(7, 15)}`, mime: 'image/png' }), logoRef: async () => { throw new Error('no logo') } }))
vi.mock('../lib/blobs', () => ({ getBlob: async () => undefined, putBlobAs: async () => undefined }))

import type { FormatSet, JobInput, Link, NamedRef, ProductionDocument, Size, SizePlanner } from '../contracts/types'
import { SnapshotDocumentStore } from '../doc/store'
import { withContext, CONTEXT_BUDGET } from '../jobs/context'
import { planPictures, planSizes, PLAN_PICTURES_MAX } from './make'
import { PlannerChoice } from './PlannerChoice'
import { defaultPlanner, FABLE_ON, FABLE_WARNING, rememberedPlanner, rememberPlanner, startingPlanner } from './planner'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLElement | undefined
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = undefined; host = undefined })
beforeEach(() => { try { localStorage.clear() } catch { /* none */ } })

function mount(start: SizePlanner = 'opus') {
  const seen: SizePlanner[] = []
  const Harness = () => {
    const [p, setP] = useState<SizePlanner>(start)
    return createElement(PlannerChoice, { value: p, onChange: (v: SizePlanner) => { setP(v); seen.push(v) } })
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(createElement(Harness)))
  return seen
}
const radio = (name: RegExp) => [...host!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => name.test(b.textContent ?? ''))!
const button = (name: string) => [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)
const click = (el: Element) => act(() => { (el as HTMLElement).click() })
const checked = () => [...host!.querySelectorAll('[role="radio"]')].find((b) => b.getAttribute('aria-checked') === 'true')?.textContent

describe('PlannerChoice', () => {
  it('shows the warning before Fable takes effect, and Keep Opus keeps Opus', () => {
    const seen = mount()
    expect(checked()).toBe('Opus 5.5 · EU')
    click(radio(/Fable/))
    // Not yet: the warning is asking, the choice is still Opus.
    expect(seen).toEqual([])
    expect(checked()).toBe('Opus 5.5 · EU')
    const ask = host!.querySelector('[role="alertdialog"]')!
    expect(ask.textContent).toContain(FABLE_WARNING)
    expect(FABLE_WARNING).toBe('Fable 5.2 runs on Amazon’s global route: the master picture, the brief and linked context may be processed outside the EU. Use Opus 5.5 for client work that must stay in the EU.')
    click(button('Keep Opus')!)
    expect(seen).toEqual([])
    expect(host!.querySelector('[role="alertdialog"]')).toBeNull()
    expect(checked()).toBe('Opus 5.5 · EU')
  })

  it('Use Fable makes it the planner and says so while it is on; Opus goes back at once', () => {
    const seen = mount()
    click(radio(/Fable/))
    click(button('Use Fable')!)
    expect(seen).toEqual(['fable'])
    expect(checked()).toBe('Fable 5.2 · global')
    expect(host!.textContent).toContain(FABLE_ON)
    click(radio(/Opus/))
    expect(seen).toEqual(['fable', 'opus'])
    expect(host!.textContent).not.toContain(FABLE_ON)
  })

  it('remembers each person’s last choice in this browser, else the agency default, else Opus', () => {
    expect(startingPlanner('human:p_a', undefined)).toBe('opus')
    expect(startingPlanner('human:p_a', { director: { sizePlanner: 'fable' } })).toBe('fable')
    rememberPlanner('human:p_a', 'opus')
    expect(startingPlanner('human:p_a', { director: { sizePlanner: 'fable' } })).toBe('opus')
    expect(rememberedPlanner('human:p_b')).toBeUndefined()
    expect(defaultPlanner({ director: {} })).toBe('opus')
  })
})

// ── the plan step's request ──────────────────────────────────────────────────────────────────────────────────────────

const sha = (c: string) => `sha256:${c.repeat(64)}`
const SET: FormatSet = { id: 'fset_01K7C00000000000000000CF01', v: 1, field_v: {}, master: { kind: 'ref', id: 'r_master', asset: sha('5'), w: 1536, h: 864 },
  pack: { pack_id: 'campaign-launch', pack_version: 'x' } }
const SIZE: Size = { id: 'size_01K7C00000000000000000CS01', v: 1, field_v: {}, set_id: SET.id, rank: 'a1', format: { pack_id: 'social', pack_version: 'x', format_id: 'meta-reels-9x16' },
  aspect: { w: 1440, h: 2560 }, delivery: { width: 1440, height: 2560 }, method: 'regenerate', media: 'image', status: 'making' }
const REF = (n: number, role: NamedRef['role'], over: Partial<NamedRef> = {}): NamedRef =>
  ({ id: `ref_01K7C00000000000000000RF0${n}`, v: 1, field_v: {}, key: `look${n}`, variant: 'a', role, asset: sha(String(n)), ...over }) as NamedRef
const LINK = (n: number, from: Link['from'], role: Link['role'] = 'product'): Link =>
  ({ id: `link_01K7C00000000000000000LK0${n}`, v: 1, field_v: {}, from, to: { kind: 'format_set', id: SET.id }, role }) as Link

function doc(over: Partial<ProductionDocument> = {}): ProductionDocument {
  return { format_sets: { [SET.id]: SET }, sizes: { [SIZE.id]: SIZE }, assets: {}, refs: {}, jobs: {}, frames: {}, links: {}, texts: {}, documents: {}, project: { title: 'First Light' }, ...over } as unknown as ProductionDocument
}

describe('what is linked to the set reaches the planner', () => {
  it('picks the linked reference pictures, own links first, at most four, never the master', () => {
    const refs = Object.fromEntries([1, 2, 3, 4, 6, 7].map((n) => [REF(n, n === 1 ? 'product' : 'location').id, REF(n, n === 1 ? 'product' : 'location', n === 2 ? { label: 'The harbour' } : {})]))
    const master = REF(5, 'other')
    refs[master.id] = master
    const links = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => { const l = LINK(n, { kind: 'ref', id: REF(n, 'other').id }); return [l.id, l] }))
    const d = doc({ refs, links } as never)
    const got = planPictures(d, SET.id)
    expect(got).toHaveLength(PLAN_PICTURES_MAX)
    expect(got.map((p) => p.sha)).not.toContain(sha('5'))
    expect(got[0]).toEqual({ sha: sha('1'), role: 'product', label: '@look1_a' })
    expect(got[1].label).toBe('The harbour')
  })

  it('sends the set’s planner and the pictures on the plan step', async () => {
    const ref = REF(1, 'product')
    const link = LINK(1, { kind: 'ref', id: ref.id })
    const store = new SnapshotDocumentStore(doc({ format_sets: { [SET.id]: { ...SET, planner: 'fable' } }, refs: { [ref.id]: ref }, links: { [link.id]: link } } as never))
    const sent: JobInput[] = []
    const deps = { doc: store, relay: {}, runner: { submit: async (_op: string, input: JobInput, _p: unknown, _c: never, jobId: string) => { sent.push(input); return jobId } } } as never
    await planSizes(deps, SET.id, [SIZE.id])
    expect(sent[0].resize?.planner).toBe('fable')
    expect(sent[0].resize?.pictures).toEqual([{ asset: { sha256: sha('1'), url: 'https://relay.test/11111111', mime: 'image/png' }, role: 'product', label: '@look1_a' }])
    // A set with no choice sends none: the relay takes the agency's default.
    const store2 = new SnapshotDocumentStore(doc())
    const sent2: JobInput[] = []
    await planSizes({ doc: store2, relay: {}, runner: { submit: async (_o: string, input: JobInput, _p: unknown, _c: never, id: string) => { sent2.push(input); return id } } } as never, SET.id, [SIZE.id])
    expect(sent2[0].resize?.planner).toBeUndefined()
    expect(sent2[0].resize?.pictures).toBeUndefined()
  })

  it('adds the linked notes, documents and the logo to the planner’s context, within its budget and kinds', () => {
    const text = { id: 'text_01K7C00000000000000000TX01', v: 1, field_v: {}, words: 'Keep the morning light; no city skyline.' }
    const document = { id: 'doc_01K7C000000000000000000D01', v: 1, field_v: {}, title: 'Media plan', file_name: 'plan.pdf', pages: 2, excerpt: 'Six sheets at bus stops near stations.' }
    const logo = REF(8, 'logo', { label: 'Harbour mark' })
    const links = { ...Object.fromEntries([LINK(1, { kind: 'text', id: text.id }, 'note'), LINK(2, { kind: 'document', id: document.id }, 'context')].map((l) => [l.id, l])) }
    const d = doc({ texts: { [text.id]: text }, documents: { [document.id]: document }, refs: { [logo.id]: logo }, links } as never)
    const node = { kind: 'format_set', id: SET.id } as const
    const input: JobInput = { resize: { step: 'plan', masterSize: { w: 1, h: 1 } } } as JobInput
    const out = withContext(d, 'resize', node, input).input.context ?? []
    expect(out.map((c) => c.kind)).toEqual(['brand_rule', 'note', 'document'])
    expect(out[0].text).toContain('Harbour mark')
    expect(out[1].text).toBe(text.words)
    expect(out[2].text).toBe(document.excerpt)
    expect(out.reduce((n, c) => n + (c.title?.length ?? 0) + c.text.length, 0)).toBeLessThanOrEqual(CONTEXT_BUDGET.resize[0])
    // A size made (not planned) reads none; an op that reads no linked notes (an edit of a picture) gets no note and no
    // logo; a frame reads the linked note (features/pt-context-budgets.clan) but never the planner's logo.
    expect(withContext(d, 'resize', node, { resize: { step: 'make', masterSize: { w: 1, h: 1 } } } as JobInput).input.context).toBeUndefined()
    expect((withContext(d, 'region_edit', node, {} as JobInput).input.context ?? []).map((c) => c.kind)).not.toContain('note')
    expect((withContext(d, 'frame', node, {} as JobInput).input.context ?? []).map((c) => c.title)).not.toContain('Logo')
  })
})
