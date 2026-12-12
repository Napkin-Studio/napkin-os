// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A finding or a gap opened anywhere (an app's Booth, or the drawer of an app
// without one) is the source card's view (os-source-card: viewFinding,
// viewGap), never the old drawer view ("I worked this out from N facts", "The
// facts it rests on" rows). The card's Verify or reject… is a step of its own:
// the point and the Is this right? form. In the drawer a fact is the Booth's
// view too. UAT 2026-12-10, the owner's screenshot of a brief's Point
// (features/points-open-in-new-card.clan).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

function templates(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const t = join(dir, 'templates')
    if (existsSync(join(t, 'shared', 'clan-fields.html'))) return t
    dir = dirname(dir)
  }
  throw new Error('templates not found')
}
const CLF = readFileSync(join(templates(), 'shared', 'clan-fields.html'), 'utf8')

// ── just enough of a page (as briefSourcePath.test.ts) ────────────────────
type Handler = (e: unknown) => void
class El {
  html = ''
  parent: El | null
  kids = new Map<string, El>()
  on: Record<string, Handler[]> = {}
  attrs: Record<string, string> = {}
  hidden = true
  className = ''
  textContent = ''
  classList = { add() {}, remove() {}, contains: () => false, toggle() {} }
  constructor(parent: El | null = null) { this.parent = parent }
  get innerHTML() { return this.html }
  set innerHTML(v: string) { this.html = String(v); this.kids.clear() }
  scope(): string { return this.html || (this.parent ? this.parent.scope() : '') }
  querySelector(sel: string): El | null {
    const cls = /^\.([\w-]+)$/.exec(sel)
    const attr = /^\[([\w-]+)="([^"]*)"\]$/.exec(sel)
    const found = cls ? new RegExp(`class="[^"]*\\b${cls[1]}\\b`).test(this.scope())
      : attr ? this.scope().includes(`${attr[1]}="${attr[2]}"`) : false
    if (!found) return null
    if (!this.kids.has(sel)) this.kids.set(sel, new El(this))
    return this.kids.get(sel)!
  }
  querySelectorAll() { return [] }
  contains(n: unknown): boolean { for (let x = n as El | null; x; x = x.parent) if (x === this) return true; return false }
  addEventListener(t: string, h: Handler) { (this.on[t] ??= []).push(h) }
  appendChild(n: El) { n.parent = this; return n }
  focus() {}
  setAttribute(k: string, v: string) { this.attrs[k] = v }
  removeAttribute(k: string) { delete this.attrs[k] }
  getAttribute(k: string) { return this.attrs[k] ?? null }
}
/** A control inside `inside` carrying `attrs`: closest('[data-x]') finds it when it has data-x. */
function control(inside: El, attrs: Record<string, string>) {
  const b = new El(inside)
  b.attrs = attrs
  ;(b as unknown as { closest(s: string): El | null }).closest = (s: string) =>
    s.split(',').some(one => { const m = /^\[([\w-]+)\]$/.exec(one.trim()); return !!m && m[1] in attrs }) ? b : null
  return b
}

function loadFields(data: Record<string, unknown>) {
  const docOn: Record<string, Handler[]> = {}
  const made: El[] = []
  const document = {
    readyState: 'loading', body: new El(), documentElement: new El(),
    addEventListener(t: string, h: Handler) { (docOn[t] ??= []).push(h) },
    createElement: () => { const e = new El(); made.push(e); return e },
    querySelector: () => null, querySelectorAll: () => [],
  }
  const window: Record<string, unknown> = {
    __CLAN__: { data, manifest: { document_id: 'doc_1' } },
    parent: { postMessage() {} }, addEventListener() {}, dispatchEvent: () => true, open() { return {} },
  }
  const at = CLF.indexOf('var ClanFields=(function(){')
  const src = CLF.slice(at, CLF.indexOf('</script>', at))
  const fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ decisions: [] }) })
  const F = new Function('window', 'document', 'navigator', 'CustomEvent', 'NapkinRoles', 'fetch', 'URL',
    `${src}; return ClanFields;`)(window, document, { userAgent: 'test' }, class {}, undefined, fetch, { createObjectURL: () => '' })
  /** The drawer's body, once ClanFields has made it (an app without a Booth). */
  const drawer = () => deep(made.find(e => e.className === 'clf-drawer')?.querySelector('.clf-db'))
  return { F, docOn, drawer }
}
/** An app's Booth, stood in: whatever ClanFields opens takes this element. */
function booth(F: { setPanelHost(h: unknown): void }) {
  const el = new El()
  F.setPanelHost((ref: string | null, kind: string) => (ref == null || kind === 'path' ? null : { el, root: 'Brief' }))
  return {
    view: () => deep(el.querySelector('.clf-insp')!.querySelector('.clf-insp-b')),
    box: () => el.querySelector('.clf-insp')!,
  }
}
/** An element's markup with whatever was drawn into its children (richCard draws into .clf-rich). */
function deep(e: El | null | undefined): string { return e ? e.html + [...e.kids.values()].map(deep).join('') : '' }
function tap(docOn: Record<string, Handler[]>, target: El) { for (const h of docOn.click ?? []) h({ target, preventDefault() {} }) }

const DATA = {
  projection: {
    pins: {
      f_web: { key: 'barrier.explain', value: 'Non-drinkers feel obliged to explain themselves', unit: 'text', market: 'IE', sources: ['src_web'], quotes: { src_web: 'Many feel obliged to explain themselves.' }, confidence: 'medium' },
      f_book: { key: 'market.share', value: 0.23, unit: 'proportion', sources: ['src_book'], quotes: { src_book: 'Share stood at 23%.' }, confidence: 'high' },
    },
    sources: {
      src_web: { publisher: 'Drinks Industry Ireland', domain: 'drinksindustryireland.ie', tier: 'tertiary', uri: 'https://www.drinksindustryireland.ie/research' },
      src_book: { publisher: 'Kantar Worldpanel', tier: 'primary', title: 'Printed annual review' },
    },
    findings: {
      fi_now: { statement: 'January is the natural hook for a sign-up push.', cites: ['f_web', 'f_book'], status: 'proposed', confidence: 'medium', method: 'synthesis' },
      fi_was: { statement: 'December is the hook <b>.', cites: ['f_web'], status: 'superseded', confidence: 'low', superseded_by: { finding: 'fi_now', decision: 'd_9' } },
    },
  },
  selection: { gaps: [{ id: 'gap_1', wanted: 'The share of EVs sold this year', searched: 'EV share of new cars 2026', sources_tried: ['SIMI', 'CSO'] }] },
}

test('a finding opened in the Booth is the card\'s finding view, not the old rows', async () => {
  const { F } = loadFields(DATA)
  await F.reload()
  const b = booth(F)
  F.open('fi_now')
  const v = b.view()
  assert.match(v, /class="rv-head"/, 'the card\'s head')
  assert.match(v, /Finding \d+ of \d+/)
  assert.match(v, /Rests on/)
  assert.doesNotMatch(v, /The facts it rests on/, 'not the old view')
  assert.doesNotMatch(v, /I worked this out from/)
  assert.match(v, /data-clf-review="1" data-ref="fi_now">Verify or reject…/, 'its Verify or reject… opens the review step')
})

test('Verify or reject… is the point and the check alone', async () => {
  const { F, docOn } = loadFields(DATA)
  await F.reload()
  const b = booth(F)
  F.open('fi_now')
  tap(docOn, control(b.box(), { 'data-clf-sc': 'open', 'data-clf-review': '1', 'data-ref': 'fi_now' }))
  const v = b.view()
  assert.match(v, /data-clf-form="finding"/, 'the form')
  assert.match(v, /Yes, this is right/)
  assert.match(v, /January is the natural hook/)
  assert.doesNotMatch(v, /class="rv-head"|Rests on|The facts it rests on/, 'not the card, not the old view')
})

test('a gap opened in the Booth is the card\'s gap view', async () => {
  const { F } = loadFields(DATA)
  await F.reload()
  const b = booth(F)
  F.open('gap_1')
  const v = b.view()
  assert.match(v, /class="rv-head"/)
  assert.match(v, /Where we looked/)
  assert.match(v, /SIMI/)
  assert.doesNotMatch(v, /found nothing I could quote/, 'not the old view')
})

test('a replaced finding links to the one that replaced it, its words escaped', async () => {
  const { F } = loadFields(DATA)
  await F.reload()
  const b = booth(F)
  F.open('fi_was')
  const v = b.view()
  assert.match(v, /Replaced after a review/)
  assert.match(v, /data-clf-go="fi_now">January is the natural hook/)
  assert.doesNotMatch(v, /December is the hook <b>/, 'a statement is text, not markup')
})

test('without a Booth the drawer shows the same views: a finding, and a fact', async () => {
  const { F, drawer } = loadFields(DATA)
  await F.reload()
  F.open('fi_now')
  assert.match(drawer(), /class="rv-head"/)
  assert.doesNotMatch(drawer(), /The facts it rests on/)
  F.open('f_web')
  assert.match(drawer(), /class="clf-rv" data-card="f_web"/, 'the Booth\'s fact view')
  assert.match(drawer(), /Is this right\?/, 'its answers follow it')
  assert.doesNotMatch(drawer(), /I found this in/, 'not the old fact view')
})

test('UAT G5 (81): a fact whose source record this document lacks says so under The source; a value-keyed fact is labelled by its kind', async () => {
  const data = { projection: { pins: { f_txt: { key: 'competitor.dominant_code_zero_sugar_positioned_as_no_comp_f35b29', value: 'Zero sugar is positioned as no compromise.', unit: 'text', sources: ['src_gone'], confidence: 'medium' } }, findings: {} } }
  const { F } = loadFields(data)
  await F.reload()
  const b = booth(F)
  F.open('f_txt')
  const v = b.view()
  assert.match(v, /The source/)
  assert.match(v, /The research this came from keeps the details of its source/)
  assert.doesNotMatch(v, /f35b29|Dominant code/, 'the label is the kind, not the key')
  assert.match(v, /<span>Competitor<\/span>/)
})

test('UAT G5 (113): what Keep it private means is said without the program words', () => {
  const said = (CLF.match(/class="clf-ex">[^<]*/g) ?? []).join('\n')
  assert.match(said, /Napkin never learns from it/)
  assert.doesNotMatch(said, /\b(RAG|Bedrock|Runway|knowledge layers|evals?|goldens)\b/)
})
