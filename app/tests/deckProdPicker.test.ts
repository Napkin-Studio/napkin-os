// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Deck Maker's Production picker panel (deck-prod-picker P6): the pure DeckProd block (tiles, reach and rights
// badges, the opt-in wording, the swap patch), the panel on a slide's Review aside, and the schema for production and
// review.production. Kept in its own file beside deckMaker.test.ts, as the panel is its own section of the page.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { parseYaml } from './deckMakerYaml'
import { validate, type Schema } from './schemaCheck'

let root = new URL('.', import.meta.url)
while (!existsSync(new URL('package.json', root))) root = new URL('..', root)
const dir = new URL('templates/deck-maker/', root)
const html = readFileSync(new URL('index.html', dir), 'utf8')
const schema = JSON.parse(readFileSync(new URL('schema.json', dir), 'utf8')) as Schema
const logicSrc = /<script id="deck-logic">([\s\S]*?)<\/script>/.exec(html)![1]
const sphereDir = new URL('templates/shared/agent-sphere/', root)
const engine = `(function (window) {\n${['finish.js', 'agent-view.js', 'extra.js', 'roles.js'].map(f => readFileSync(new URL(f, sphereDir), 'utf8')).join('\n')}\n})(globalThis);\n`
const logicRun = engine + logicSrc

type Badge = [string, string]
type Tile = { key: string; label: string; reach: Badge; rights: Badge; placeable: boolean }
type Slot = { id: string; slide: string; slot: string; chosen: Tile; by: string; candidates: Tile[]; pending: string; notReachable: boolean }
type View = { card: string; slots: Slot[]; fetchLine: string; lookLine: string; allowListEmpty: boolean }
const P = vm.runInNewContext(`${logicRun}; DeckProd`) as {
  prodView(data: unknown): View | null
  slideSlots(view: View | null, slide: string): Slot[]
  swapPatch(view: View | null, slot: string, key: string, by: string, at: string): Record<string, unknown> | null
}
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x))
type Fx = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const fixture = (name: string) => parseYaml(readFileSync(new URL(`example/states/${name}.yaml`, dir), 'utf8')) as Fx

const K = (n: number) => `size_01KB${String(n).padStart(22, '0')}`
const MASTER = 'fset_01KB0000000000000000000002#master'
const hostile = '<img src=x onerror=alert(1)>'

function production(sid: string, over: Fx = {}): Fx {
  return {
    card: 'Production: 2 picked, 1 not reachable',
    source: { kind: 'clan', name: 'lumen.clan' },
    picks: [
      { slot: `${sid}.picture`, key: MASTER, label: 'Key visual · campaign-launch v2', role: 'key_visual', from: 'embedded', by: 'rule', rights: 'generated', status: 'ready',
        eligible: [{ key: MASTER, label: 'Key visual · campaign-launch v2', role: 'key_visual', reach: 'embedded', rights: 'generated', status: 'ready', aspect: '1920:1080' },
                   { key: 'fset_01KB0000000000000000000001#master', label: 'Key visual · social v2', role: 'key_visual', reach: 'https', rights: 'reference_only', status: 'ready' }] },
      { slot: 's99.picture', key: K(2), label: 'uk-6-sheet · 2:3', role: 'size', from: 'not reachable', by: 'rule', rights: 'generated', status: 'ready',
        eligible: [{ key: K(2), label: 'uk-6-sheet · 2:3', role: 'size', reach: 'https', rights: 'generated', status: 'ready' },
                   { key: K(7), label: 'lumen-bus-panel · 4:5', role: 'size', reach: 'zip', rights: 'generated', status: 'ready' }] },
    ],
    not_reachable: [{ slot: 's99.picture', key: K(2), reason: 'not reachable — re-save or export in Production: https (example.invalid): not fetched' }],
    fetch: { on: false, allow_list_empty: true }, tie_break: { on: false }, look: { on: false },
    ...over,
  }
}

// ---------------------------------------------------------------------------- the pure block

test('no production, no panel; junk never throws', () => {
  assert.equal(P.prodView({}), null)
  assert.equal(P.prodView(null), null)
  for (const junk of [{ picks: 'x' }, { picks: [null, 1, { slot: 'nope', key: 'x' }, { slot: 's01.picture' }] }, { fetch: 3, look: 'y' }]) {
    const v = P.prodView({ production: junk })!
    assert.deepEqual(plain(v.slots), [])
  }
})

test('tiles carry a reach badge (embedded, https, zip, not reachable) and a rights badge', () => {
  const v = P.prodView({ production: production('s01') })!
  const [kv, six] = v.slots
  assert.deepEqual(plain(kv.chosen.reach), ['ok', 'In the file'])
  assert.deepEqual(plain(kv.chosen.rights), ['ok', 'Made in Production'])
  assert.deepEqual(plain(kv.candidates[0].reach), ['plain', 'Web link'])
  assert.deepEqual(plain(kv.candidates[0].rights), ['warn', 'Rights to supply'])
  assert.equal(kv.candidates[0].placeable, false)
  assert.deepEqual(plain(six.chosen.reach), ['warn', 'Not reachable'])
  assert.deepEqual(plain(six.candidates[0].reach), ['ok', 'Export zip'])
  assert.equal(six.notReachable, true)
  const fetched = P.prodView({ production: production('s01', { picks: [{ ...production('s01').picks[0], from: 'https' }] }) })!
  assert.deepEqual(plain(fetched.slots[0].chosen.reach), ['ok', 'Fetched from the web'])
  for (const r of ['idb_only', 's3_only', 'none']) {
    const p = production('s01')
    p.picks[0].eligible[1].reach = r
    assert.deepEqual(plain(P.prodView({ production: p })!.slots[0].candidates[0].reach), ['warn', 'Not reachable'], r)
  }
})

test('a picture linked from Production and one marked final get their own words', () => {
  const p = production('s01')
  const linked = P.prodView({ production: { ...p, picks: [{ ...p.picks[0], from: 'relay', by: 'final' }] } })!
  assert.deepEqual(plain(linked.slots[0].chosen.reach), ['ok', 'Linked from Production'])
  assert.equal(linked.slots[0].by, 'Marked final in Production')
  const asReach = production('s01')
  asReach.picks[0].eligible[1].reach = 'relay'
  assert.deepEqual(plain(P.prodView({ production: asReach })!.slots[0].candidates[0].reach), ['ok', 'Linked from Production'])
  // the engine's payload for a spun-off deck validates against the app's own schema
  assert.deepEqual(validate({ production: { ...production('s01'), source: { kind: 'upstream', name: 'production:doc-1' }, picks: [{ ...p.picks[0], from: 'relay', by: 'final' }] } }, schema), [])
})

test('fetch and the vision check are opt-in, and an empty allow-list is said plainly', () => {
  const off = P.prodView({ production: production('s01') })!
  assert.match(off.fetchLine, /off until you turn it on/)
  assert.match(off.fetchLine, /no picture site is approved until they are named/)
  assert.match(off.lookLine, /off until you turn it on.*never place or remove/)
  assert.match(off.lookLine, /an outside picture checker looks at them \(8 at most\), so they leave this workspace.*every build/, 'where the pictures go, in plain words; no price, no vendor name')
  const onEmpty = P.prodView({ production: production('s01', { fetch: { on: true, allow_list_empty: true, refused: 'fetch refused' } }) })!
  assert.match(onEmpty.fetchLine, /no picture site is approved yet, so nothing was fetched\. Your admin approves the sites once they are named\./)
  const onHosts = P.prodView({ production: production('s01', { fetch: { on: true, allow_list_empty: false }, look: { on: true } }) })!
  assert.match(onHosts.fetchLine, /only the picked pictures, only from approved sites/)
  assert.match(onHosts.lookLine, /only flags/)
})

test('a swap is a review.production patch, only to one of the slot\'s own candidates', () => {
  const v = P.prodView({ production: production('s01') })
  assert.deepEqual(plain(P.swapPatch(v, 's99.picture', K(7), 'You', 't')), { review: { production: { s99: { picture: { key: K(7), by: 'You', at: 't' } } } } })
  assert.equal(P.swapPatch(v, 's99.picture', K(9), 'You', 't'), null)     // not a candidate
  assert.equal(P.swapPatch(v, 's99.picture', K(2), 'You', 't'), null)     // the pick itself is not a swap
  assert.equal(P.swapPatch(v, 's98.picture', K(7), 'You', 't'), null)     // no such slot
  assert.equal(P.swapPatch(null, 's99.picture', K(7), 'You', 't'), null)
})

test('a recorded swap that the last build has not used yet shows as pending', () => {
  const v = P.prodView({ production: production('s01'), review: { production: { s99: { picture: { key: K(7), by: 'You', at: 't' } } } } })!
  assert.equal(v.slots[1].pending, K(7))
  assert.equal(P.slideSlots(v, 's99').length, 1)
  assert.equal(P.slideSlots(v, 's42').length, 0)
})

// ---------------------------------------------------------------------------- the panel on Review

type Extra = { fetch?: unknown; apiProxy?: (kind: string, payload: Fx) => Promise<unknown> }
function mount(data: Fx, extra: Extra = {}) {
  const writes: { obj: Fx; action: string }[] = []
  const handlers: Record<string, ((e: unknown) => void)[]> = {}
  const app = { innerHTML: '' }
  const toastEl = { textContent: '', classList: { add() {}, remove() {} }, _t: 0 }
  const els: Record<string, unknown> = { app, toast: toastEl }
  const doc = { getElementById: (id: string) => els[id] ?? null, addEventListener: (t: string, f: (e: unknown) => void) => { (handlers[t] ||= []).push(f) }, title: '' }
  const win = { __CLAN__: { data }, clan: { patchData: (obj: Fx, o: { action: string }) => { writes.push({ obj, action: o.action }); return Promise.resolve() },
                                          ...(extra.apiProxy ? { apiProxy: extra.apiProxy } : {}) }, addEventListener() {} }
  const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop()!
  const btoa = (b: string) => Buffer.from(b, 'binary').toString('base64')
  const ctx = vm.createContext({ window: win, document: doc, navigator: { userAgent: 'Mac' }, fetch: extra.fetch, btoa, Promise, setTimeout, clearTimeout, Date })
  vm.runInContext(logicRun, ctx)
  vm.runInContext(src, ctx)
  const click = (attrs: Record<string, string>) => handlers.click.forEach(h => h({ target: { closest: () => ({ dataset: attrs, id: '' }) } }))
  return { app, writes, click, toastEl }
}

test('a deck spun off from Production says its pictures came from Production, not that fetching links is off', () => {
  const f = fixture('review-ready')
  const sid = f.deck.order[0] as string
  f.production = { ...production(sid), source: { kind: 'upstream', name: 'production:doc-1', clan_sha256: 'a'.repeat(64) } }
  const m = mount(f)
  m.click({ slide: sid })
  const h = m.app.innerHTML
  assert.ok(h.includes('data-prod-fetch>The pictures stay in Production: each one was brought in for this build, checked to be the same picture'))
  assert.ok(!h.includes('Fetching pictures from the web is off'))
})

test('the Review aside shows the slide\'s Production tiles, their badges and a swap per candidate', () => {
  const f = fixture('review-ready')
  const sid = f.deck.order[0] as string
  f.production = production(sid)
  const m = mount(f)
  m.click({ slide: sid })
  const h = m.app.innerHTML
  assert.ok(h.includes('data-prod-panel'))
  assert.ok(h.includes('Production: 2 picked, 1 not reachable'))
  assert.equal((h.match(/data-prod-tile=/g) || []).length, 2)
  assert.ok(h.includes('<span class="chip ok">In the file</span>') && h.includes('<span class="chip warn">Rights to supply</span>'))
  assert.equal((h.match(/data-prod-swap="/g) || []).length, 1)
  assert.ok(h.includes('data-prod-fetch>Fetching pictures from the web is off until you turn it on'))
  m.click({ prodSwap: `${sid}.picture`, prodKey: 'fset_01KB0000000000000000000001#master' })
  assert.equal(m.writes.length, 1)
  assert.equal(m.writes[0].action, `swap production picture ${sid}.picture`)
  assert.deepEqual(plain(Object.keys(m.writes[0].obj)), ['review'])
  assert.equal(m.writes[0].obj.review.production[sid].picture.key, 'fset_01KB0000000000000000000001#master')
  m.click({ prodSwap: `${sid}.picture`, prodKey: K(9) })
  assert.equal(m.writes.length, 1, 'a key that is not a candidate writes nothing')
  assert.match(m.toastEl.textContent, /cannot go in this place on the slide/)
})

test('without production the Review aside is unchanged, and every word the engine wrote is escaped', () => {
  const f = fixture('review-ready')
  const sid = f.deck.order[0] as string
  const m = mount(f)
  m.click({ slide: sid })
  assert.ok(!m.app.innerHTML.includes('data-prod-panel'))
  const g = fixture('review-ready')
  g.production = production(sid, { card: hostile })
  g.production.picks[0].label = hostile
  g.production.picks[0].eligible[1].label = hostile
  const n = mount(g)
  n.click({ slide: sid })
  assert.equal(n.app.innerHTML.includes('<img'), false)
  assert.ok(n.app.innerHTML.includes('&lt;img'))
})

// ---------------------------------------------------------------------------- the schema

test('schema: production and review.production check what the engine and the app write', () => {
  assert.deepEqual(validate({ production: production('s01'), review: { production: { s99: { picture: { key: K(7), by: 'You', at: 't' } } } } }, schema), [])
  const bad = (o: unknown) => validate(o, schema).length > 0
  assert.ok(bad({ review: { production: { slide1: { picture: { key: K(7), by: 'You', at: 't' } } } } }))
  assert.ok(bad({ review: { production: { s01: { picture: { key: K(7) } } } } }))
  assert.ok(bad({ production: { picks: [{ slot: 's01.picture', key: K(1), from: 'somewhere', by: 'rule' }] } }))
  assert.ok(bad({ production: { picks: [{ slot: 's01.picture', key: K(1), from: 'zip', by: 'gemini' }] } }))
  assert.ok(bad({ production: { fetch: { on: 'yes' } } }))
  assert.ok(bad({ production: { location: 'https://example.invalid/out/x.png' } }))   // never a location
})

// ---------------------------------------------------------------------------- the Production file: attach, use, opt in

const P2 = vm.runInNewContext(`${logicRun}; DeckProd`) as {
  sourceView(data: unknown): { files: { name: string; inUse: boolean }[]; current: { name: string; fetch: boolean; look: boolean } | null; fetchNote: string; lookNote: string } | null
  sourcePatch(name: string, result: unknown, at: string): Fx | null
  optionPatch(which: string, on: boolean): Fx | null
  dropPatch(): Fx
}
const startData = (docs: string[], production?: Fx): Fx => ({
  inputs: { prompt: { client: 'Lumen', project: 'P', agency: '', text: 'A pitch' }, documents: docs.map(name => ({ name })), kind: 'agency', format: 'pitch',
            ...(production ? { production } : {}) },
})
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)) }

test('the Production file card shows only when a .clan or .zip is attached or in use', () => {
  assert.equal(P2.sourceView(startData(['brief.pdf'])), null)
  assert.equal(P2.sourceView({}), null)
  // UAT G1 11: a .zip is offered only when it was read as a Production export when attached (documents[].production)
  const zips = startData(['brief.pdf', 'lumen.clan', 'export.ZIP', 'junk.zip']) as { inputs: { documents: Fx[] } }
  zips.inputs.documents[2].production = true
  const v = P2.sourceView(zips)!
  assert.deepEqual(plain(v.files.map(f => f.name)), ['lumen.clan', 'export.ZIP'])
  assert.equal(P2.sourceView(startData(['brief.pdf', 'junk.zip'])), null, 'a junk zip alone shows no Production card')
  assert.equal(v.current, null)
  assert.ok(!mount(startData(['brief.pdf'])).app.innerHTML.includes('data-prod-source'))
  const h = mount(startData(['lumen.clan'])).app.innerHTML
  assert.ok(h.includes('data-prod-source') && h.includes('data-prod-use="lumen.clan"') && h.includes('Nothing is downloaded.'))
})

test('fetch and the vision check start off, and the card says what an empty allow-list means', () => {
  const cur = { name: 'lumen.clan', sha256: 'ab'.repeat(32), fetch: false, look: false, rows: 21, eligible: 12 }
  const off = P2.sourceView(startData(['lumen.clan'], cur))!
  assert.match(off.fetchNote, /^Off: .*Nothing is downloaded unless you turn this on, and only from approved sites/)
  assert.match(off.lookNote, /^Off: .*never place or remove/)
  for (const note of [off.lookNote, P2.sourceView(startData(['lumen.clan'], { ...cur, look: true }))!.lookNote]) {
    assert.match(note, /an outside picture checker looks at them/)
    assert.match(note, /runs on every build/)
  }
  const on = P2.sourceView(startData(['lumen.clan'], { ...cur, fetch: true }))!
  assert.match(on.fetchNote, /no picture site is approved yet/)
  const hosts = P2.sourceView({ ...startData(['lumen.clan'], { ...cur, fetch: true }), production: { fetch: { on: true, allow_list_empty: false } } })!
  assert.match(hosts.fetchNote, /only from approved sites/)
  const h = mount(startData(['lumen.clan'], cur)).app.innerHTML
  assert.ok(h.includes('Fetch picked links: Off') && h.includes('Picture check: Off') && h.includes('Using <b>lumen.clan</b>: 21 assets, 12 the deck could place.'))
  assert.ok(!h.includes('data-prod-use="lumen.clan"'))
})

test('the patches: use records the engine\'s hash with the opt-ins off; options and stop are merge patches', () => {
  assert.deepEqual(plain(P2.sourcePatch('lumen.clan', { sha256: 'ab'.repeat(32), rows: 21, eligible: 12 }, 't')),
    { inputs: { production: { name: 'lumen.clan', sha256: 'ab'.repeat(32), fetch: false, look: false, at: 't', rows: 21, eligible: 12 } }, review: { production: null } })
  assert.equal(P2.sourcePatch('brief.pdf', { sha256: 'ab'.repeat(32) }, 't'), null)
  assert.equal(P2.sourcePatch('lumen.clan', { sha256: 'nope' }, 't'), null)
  assert.deepEqual(plain(P2.optionPatch('fetch', true)), { inputs: { production: { fetch: true } } })
  assert.equal(P2.optionPatch('agent', true), null)
  assert.deepEqual(plain(P2.dropPatch()), { inputs: { production: null }, review: { production: null } })
})

test('Use for pictures reads the attached file from the host, sends it to the engine, then records it', async () => {
  const bytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3])
  const fetched: string[] = []
  const sent: Fx[] = []
  const m = mount(startData(['lumen.clan']), {
    fetch: (url: string) => { fetched.push(url); return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(bytes.buffer) }) },
    apiProxy: (kind: string, payload: Fx) => {
      sent.push({ kind, payload })
      return Promise.resolve({ api: 'napkin.middleware/1', task: 'attach_production', result: { sha256: 'cd'.repeat(32), rows: 21, eligible: 12 } })
    },
  })
  m.click({ prodUse: 'lumen.clan' })
  await flush()
  assert.deepEqual(fetched.filter(u => u.includes('/assets/')), ['clan://localhost/assets/lumen.clan'])   // the page also asks the host for the middleware
  assert.equal(sent[0].payload.task, 'attach_production')
  assert.equal(sent[0].payload.input.name, 'lumen.clan')
  assert.equal(Buffer.from(sent[0].payload.input.data_b64, 'base64').toString('hex'), Buffer.from(bytes).toString('hex'))
  assert.equal(m.writes.length, 1)
  assert.equal(m.writes[0].action, 'use production file lumen.clan')
  assert.equal(m.writes[0].obj.inputs.production.sha256, 'cd'.repeat(32))
  m.click({ prodOpt: 'fetch', prodOn: '1' })
  m.click({ prodDrop: '1' })
  assert.deepEqual(plain(m.writes[0].obj.review), { production: null })   // a file chosen anew starts with no swaps
  assert.deepEqual(plain(m.writes.slice(1).map(w => w.obj)), [{ inputs: { production: { fetch: true } } }, { inputs: { production: null }, review: { production: null } }])
})

test('a file too large to send, or one the engine refuses, writes nothing and says why', async () => {
  const big = mount(startData(['big.zip']), {
    fetch: () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve({ byteLength: 50_000_000 }) }),
    apiProxy: () => { throw new Error('never sent') },
  })
  big.click({ prodUse: 'big.zip' })
  await flush()
  assert.equal(big.writes.length, 0)
  assert.match(big.toastEl.textContent, /too large to send/)
  const refused = mount(startData(['x.clan']), {
    fetch: () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer) }),
    apiProxy: () => Promise.resolve({ error: { type: 'bad_production', message: 'not a Production file the deck can read' }, status: 400 }),
  })
  refused.click({ prodUse: 'x.clan' })
  await flush()
  assert.equal(refused.writes.length, 0)
  assert.match(refused.toastEl.textContent, /not a Production file/)
})

test('schema: inputs.production takes a .clan or .zip and the engine\'s hash only', () => {
  const ok = { inputs: { production: { name: 'lumen.clan', sha256: 'ab'.repeat(32), fetch: false, look: true, at: 't', rows: 1, eligible: 1 } } }
  assert.deepEqual(validate(ok, schema), [])
  const bad = (o: unknown) => validate(o, schema).length > 0
  assert.ok(bad({ inputs: { production: { name: 'brief.pdf', sha256: 'ab'.repeat(32) } } }))
  assert.ok(bad({ inputs: { production: { name: 'lumen.clan', sha256: 'sha256:nope' } } }))
  assert.ok(bad({ inputs: { production: { name: 'lumen.clan', sha256: 'ab'.repeat(32), url: 'https://x' } } }))
})
