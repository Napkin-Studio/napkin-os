// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The desk and one client's page as the approved mock draws them (gaps.md §1,
// §2, §10), rendered from data with no host: the greeting and the circles
// with their needs badges and lines, Find a client, Archived and ⋯, Show all
// past a page, Pick up (Everyone / Me) and Worth a look, the empty desk, the
// add form, and the client page's groups, Needs you and Brand Clans. What
// the old agency home and clients wheel said (counts, strips, state in words)
// is checked where it lives now. Placeholder names.

import './domFakes.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ClientRecord, LibraryItem } from '../src/host/types.ts'
import { AddForm, Desk } from '../src/shell/nui/Desk.tsx'
import { ClientView } from '../src/shell/nui/ClientView.tsx'
import { CLIENT_LOOKS, ago, clientLine, clientLook, deskClients, pickRows, stateWords, thinOf, worthItems, type DocFacts } from '../src/shell/nui/deskData.ts'
import { clientBrand, setClientAgency, slugOf } from '../src/shell/agency/clients.ts'
import { agencyNameOf } from '../src/shell/agency/palette.ts'
import { initialsOf } from '../src/shell/landing/model.ts'
import type { LandingData } from '../src/shell/landing/store.ts'

const name = (i: number) => `Client ${String.fromCharCode(65 + i)}`
const client = (i: number): ClientRecord => ({
  id: `cli_${String(i + 1).padStart(8, '0')}`, name: name(i), initials: initialsOf(name(i)), material: 'pearl', owner: 'human:t', created_at: '2025-03-01T00:00:00Z',
})
let seq = 0
const item = (c: ClientRecord | null, app: string, over: Partial<LibraryItem> = {}): LibraryItem => ({
  path: `doc-${++seq}`, app_id: app, title: `Work ${seq}`, updated_at: '2026-11-04T10:00:00Z',
  client: c ? { id: c.id, name: c.name } : null, state: { needs_you: 0, locked: false }, run: null, ...over,
})
const BRIEF = 'ie.napkin.brief-maker', RESEARCH = 'ie.napkin.campaign-research', DECK = 'ie.napkin.deck-maker'
const noop = () => {}
const count = (html: string, re: RegExp) => (html.match(re) || []).length
const LIVE = new Set(['brief', 'research', 'deck'])
const LIVE_P = new Set(['brief', 'research', 'prod', 'deck'])
const data = (clients: ClientRecord[], items: LibraryItem[] = []): LandingData => ({
  clients, items, unassigned: items.filter(i => !i.client).length, person: { actor: 'human:sam@studio-a', id: 'sam@studio-a', name: 'Sam Test' }, apps: [BRIEF, RESEARCH, DECK],
})
const desk = (d: LandingData, extra: Partial<Parameters<typeof Desk>[0]> = {}) => renderToStaticMarkup(createElement(Desk, {
  data: d, facts: {}, live: LIVE, first: 'Sam', onAdd: async () => null, onOpenClient: noop, onOpenTool: noop, onSoon: noop,
  onOpenDocument: noop, onSay: noop, onOpenFile: noop, onOffline: noop, ...extra,
}))

test('the desk: eyebrow, Clients., the greeting, Find a client and ⋯ always, one circle per client', () => {
  const [a, b, c] = [client(0), client(1), client(2)]
  const items = [
    item(a, BRIEF, { title: 'Spring brief', state: { needs_you: 3, locked: false } }),
    item(b, DECK, { title: 'Pitch', run: { state: 'working', label: 'Building: Layout' } }),
    item(null, BRIEF, { title: 'Loose one' }),
  ]
  const html = desk(data([a, b, c], items))
  assert.match(html, />YOUR DESK · 3 CLIENTS · 3 OPEN · 1 NEEDS YOU · 1 RUNNING</, 'the old agency home\'s counts line, in the eyebrow')
  assert.match(html, /data-testid="unassigned">1 piece of work is not attached to a client yet\./)
  assert.match(html, /<h1[^>]*>Clients<span class="period-dot"/)
  assert.match(html, /Good (morning|afternoon|evening), Sam\. Pick a client to open their work, or add a new one\./)
  assert.match(html, /placeholder="Find a client"/, 'search is always there, not only past a page')
  assert.match(html, /data-testid="desk-more"/)
  assert.equal(count(html, /data-testid="client-circle"/g), 3)
  // the badge is the calls, the line names the work (what the strips said, now on the circle)
  assert.match(html, /data-testid="needs-badge">3</)
  assert.match(html, /class="cl-line">Spring brief · 3 need you</)
  assert.match(html, /class="cl-line">Pitch · agents working</)
  assert.match(html, /class="cl-line">No work yet</)
  assert.match(html, /aria-label="Client A: Spring brief · 3 need you\. 3 need you\. Opens its tools"/)
  // urgent first (needs you, running, then the rest), one tab stop, each saying its ring's verb in words
  assert.ok(html.indexOf('Client A') < html.indexOf('Client B') && html.indexOf('Client B') < html.indexOf('Client C'))
  assert.match(html, /aria-label="Client B: Pitch · agents working, working\. Opens its tools" data-testid="client-circle" data-activity="work"/)
  assert.match(html, /aria-label="Client C: No work yet, idle\. Opens its tools"/)
  assert.equal(count(html, /class="cl-circle[^"]*"[^>]*tabindex="0"/g), 1)
  assert.equal(count(html, /class="cl-circle[^"]*"[^>]*tabindex="-1"/g), 2)
  // no legend: every state is in words on its circle
  assert.doesNotMatch(html, /Every state is also said in words/)
})

test('Pick up where you left off: the newest work with its client and state; Worth a look beside it', () => {
  const a = client(0)
  const items = [
    item(a, BRIEF, { title: 'Spring brief', state: { needs_you: 2, locked: false } }),
    item(a, RESEARCH, { title: 'Category scan', run: { state: 'working', label: 'Working', stage: 'research' } }),
    item(null, BRIEF, { title: 'Loose one', state: { needs_you: 0, locked: true } }),
    item(a, BRIEF, { title: 'Fourth' }),
  ]
  const html = desk(data([a], items))
  assert.equal(count(html, /data-testid="pick-row"/g), 3, 'three at most')
  assert.match(html, /<b>Spring brief<\/b><small>Client A · /)
  assert.match(html, /class="pk-st needs">2 calls</)
  assert.match(html, /class="pk-st ">Agents working</)
  assert.match(html, /<b>Loose one<\/b><small>No client · /, 'work with no client is still picked up')
  assert.match(html, /class="pk-st ">Done</)
  assert.match(html, /aria-pressed="true"[^>]*>Everyone</)
  assert.match(html, /data-testid="worth-a-look"/)
})

test('Me is what this person wrote last (the library\'s last_editor); an entry without one is not theirs', () => {
  const a = client(0)
  const items = [
    item(a, BRIEF, { title: 'Mine', last_editor: 'sam@studio-a' }),
    item(a, BRIEF, { title: 'Theirs', last_editor: 'aoife@studio-a' }),
    item(a, BRIEF, { title: 'Unknown' }),
  ]
  const now = new Date('2026-11-06T10:00:00Z')
  const me = pickRows(items, {}, 'me', 'sam@studio-a', now)
  assert.deepEqual(me.map(r => r.title), ['Mine'])
  assert.match(me[0].sub, /^Client A · edited by you 2 days ago$/)
  const all = pickRows(items, {}, 'all', 'sam@studio-a', now)
  assert.match(all[1].sub, /^Client A · Aoife, 2 days ago$/)
  assert.deepEqual(pickRows(items, {}, 'me', null, now), [], 'nobody signed in: nothing is Me')
})

test('Worth a look is what can be derived: thin findings, an upstream change, finished research; nothing about layers', () => {
  const a = client(0)
  const r = item(a, RESEARCH, { title: 'Category scan', run: { state: 'done', label: 'Done' } })
  const b = item(a, BRIEF, { title: 'Spring brief' })
  const f = (over: Partial<DocFacts>): DocFacts => ({ editor: null, calls: [], thin: [], upstreamChanged: null, locked: false, canLock: true, decisions: 0, ...over })
  const w = worthItems([b, r], { [b.path]: f({ thin: [{ text: 'Finding · Two clips only', kind: 'finding' }], upstreamChanged: { title: 'Category scan' } }) })
  assert.deepEqual(w.map(x => x.title), ['A thin finding is waiting', 'Category scan changed', 'Client A: Category scan is done'])
  assert.match(w[0].sub, /^Two clips only · Spring brief$/)
  assert.ok(!w.some(x => /tracker|layer/i.test(x.title)))
})

test('Worth a look counts thin findings and thin facts apart, each once (UAT 2026-11-12: 2 findings and 9 facts read "11 thin findings")', () => {
  const at = (code: string, address: string, label: string) => ({ code, text: 'x', blocks_lock: false, address, label })
  const facts = Array.from({ length: 9 }, (_, i) => at('low_certainty', `r1#facts[f_${i}]`, `Fact · ruling ${i}`))
  const thin = thinOf([
    at('unverified_finding', 'r1#findings[fi_1]', 'Finding · One'),
    at('low_certainty', 'r1#findings[fi_1]', 'Finding · One'), // the same finding, low certainty too: once
    at('unverified_finding', 'r1#findings[fi_2]', 'Finding · Two'),
    ...facts,
    at('open_contest', 'r1#selection.contested[ct_1]', 'Contest'),
  ] as never)
  assert.deepEqual(thin.map(t => t.kind), ['finding', 'finding', ...facts.map(() => 'fact')])
  const a = client(0)
  const r = item(a, RESEARCH, { title: 'UAT Oatly' })
  const f = (t: DocFacts['thin']): DocFacts => ({ editor: null, calls: [], thin: t, upstreamChanged: null, locked: false, canLock: true, decisions: 0 })
  const title = (t: DocFacts['thin']) => worthItems([r], { [r.path]: f(t) })[0].title
  assert.equal(title(thin), '2 thin findings and 9 thin facts are waiting')
  assert.equal(title([thin[2]]), 'A thin fact is waiting')
  assert.equal(title(thin.slice(2, 4)), '2 thin facts are waiting')
  assert.equal(title([thin[0], thin[2]]), '1 thin finding and 1 thin fact are waiting')
  assert.equal(title([{ text: 'Brief · Tone', kind: 'point' }, thin[2]]), '1 thin fact and 1 thin point are waiting')
})

test('the empty desk: the greeting says to add the first client, the row has only the add circle, no lower grid', () => {
  const html = desk(data([]))
  assert.match(html, />YOUR DESK · NO CLIENTS YET</)
  assert.match(html, /Add your first client to start their desk\./)
  assert.match(html, /class="cl-name">Add your first client</)
  assert.doesNotMatch(html, /client-circle/)
  assert.doesNotMatch(html, /p33-desk"/)
})

test('no clients but loose work: Pick up still lists it, so a film from a bare link can be found again', () => {
  const html = desk(data([], [item(null, 'ie.napkin.production', { title: 'Loose film' })]))
  assert.match(html, /Add your first client to start their desk\./)
  assert.match(html, /data-testid="unassigned">1 piece of work is not attached to a client yet\./)
  assert.match(html, /p33-desk"/)
  assert.match(html, /data-testid="pick-row"[^>]*>.*Loose film.*No client/)
})

test('a desk with clients but no work says so in each section', () => {
  const html = desk(data([client(0)]))
  assert.match(html, /Nothing to pick up yet\. Open a client to start the first piece of work\./)
  assert.match(html, /Nothing new since you last looked\./)
})

test('beyond eight clients: eight circles, then Show all', () => {
  const cs = Array.from({ length: 11 }, (_, i) => client(i))
  const html = desk(data(cs))
  assert.equal(count(html, /data-testid="client-circle"/g), 8)
  assert.match(html, /data-testid="show-all"[^>]*>\s*Show all 11/)
  for (const n of [20, 100]) {
    const many = Array.from({ length: n }, (_, i) => ({ ...client(0), id: `cli_${String(i + 1).padStart(8, '0')}`, name: `Client ${i}` }))
    assert.equal(count(desk(data(many)), /data-testid="client-circle"/g), 8, `${n} clients`)
  }
})

test('Archived · N is on the desk where the registry can be managed', () => {
  assert.doesNotMatch(desk(data([client(0)])), /archived-link/)
  const manage = { rename: async () => null, archive: async () => null, restore: async () => null, archived: async () => [], legacy: async () => [], adopt: async () => ({ words: '' }) }
  assert.match(desk(data([client(0)]), { manage }), /data-testid="archived-link"[^>]*>Archived · 0</)
})

test('the add form: Client name and Sector, sixty characters each, Add client and Cancel', () => {
  const html = renderToStaticMarkup(createElement(AddForm, { onAdd: async () => null, onClose: noop }))
  assert.match(html, /<label>Client name<input[^>]*placeholder="e\.g\. Larkfield Dairy"/)
  assert.doesNotMatch(html, /Kerrygold|Tesco|Guinness|Aldi|Lidl/i, 'the example is an invented brand, never a real one')
  assert.match(html, /<label>Sector<input[^>]*placeholder="e\.g\. Dairy · Export"/)
  assert.equal(count(html, /maxLength="60"|maxlength="60"/gi), 2)
  assert.match(html, />Add client</)
  assert.match(html, />Cancel</)
})

test('client looks: the admin registry by id or name slug, its display name; else a colour hashed from the id', () => {
  assert.equal(slugOf('McDonald\'s Ireland'), 'mcdonalds-ireland')
  assert.equal(slugOf('Diageo · Guinness 0.0'), 'diageo-guinness-0-0')
  setClientAgency('tia@tbwa')
  assert.deepEqual(clientLook('cli_00000009', 'McDonald\'s Ireland'), { cl: '#DA291C', ink: '#FFC72C' })
  assert.deepEqual(clientBrand({ id: 'x', name: 'Bord Bia · Origin Green' }), { base: '#1F6B3A', accent: '#CDE8B5' })
  const hashed = clientLook('cli_00000001', 'Nobody Known')
  assert.ok(CLIENT_LOOKS.includes(hashed))
  assert.deepEqual(clientLook('cli_00000001', 'Nobody Known'), hashed, 'the same client, the same colour')
  setClientAgency('sam@nowhere')
  assert.equal(clientBrand({ id: 'x', name: 'McDonald\'s Ireland' }), null, 'another agency, another registry')
  setClientAgency(null)
  assert.equal(agencyNameOf('tia@tbwa', 'Tbwa'), 'TBWA\\Dublin')
  assert.equal(agencyNameOf('sam@wk', 'Wk'), 'Wieden+Kennedy')
  assert.equal(agencyNameOf('ann@elsewhere', 'Elsewhere'), 'Elsewhere')
})

test('lines and states in words', () => {
  const a = client(0)
  assert.equal(clientLine([]), 'No work yet')
  assert.equal(clientLine([item(a, BRIEF, { title: 'X', state: { needs_you: 1, locked: false } })]), 'X · 1 needs you')
  assert.equal(clientLine([item(a, BRIEF, { title: 'X', state: { needs_you: 0, locked: true } })]), 'X · done')
  assert.equal(clientLine([item(a, BRIEF, { title: 'X', run: { state: 'failed', label: 'Failed' } })]), 'X · failed')
  assert.equal(stateWords(item(a, BRIEF, { run: { state: 'waiting', label: 'Asked' } })).text, 'Your answer')
  assert.equal(ago('2026-11-06T09:56:00Z', new Date('2026-11-06T10:00:00Z')), '4m ago')
  assert.equal(deskClients([a], [item(a, BRIEF, { state: { needs_you: 2, locked: false } }), item(a, BRIEF, { run: { state: 'waiting', label: 'x' } })])[0].badge, 3)
})

// ── the client page ─────────────────────────────────────────────────────────

const page = (items: LibraryItem[], extra: Partial<Parameters<typeof ClientView>[0]> = {}) => renderToStaticMarkup(createElement(ClientView, {
  client: client(0), items, facts: {}, live: LIVE, onOpenItem: noop, onNew: noop, onOpenTool: noop, onSoon: noop, ...extra,
}))

test('the client page: since, the name, a line naming the work, Needs you, work by tool with +, no wheel', () => {
  const a = client(0)
  const items = [
    item(a, BRIEF, { title: 'Spring brief', state: { needs_you: 2, locked: false } }),
    item(a, BRIEF, { title: 'Autumn brief' }),
    item(a, DECK, { title: 'Pitch' }),
    item(a, 'ie.napkin.other', { title: 'Odd one' }),
  ]
  const html = page(items)
  assert.match(html, />CLIENT · SINCE MAR 2025</)
  assert.match(html, /<h1[^>]*>Client A<span class="period-dot"/)
  assert.match(html, /Spring brief live · 2 calls need you/)
  assert.match(html, /data-testid="client-needs"/)
  assert.match(html, /class="cp-st needs">2 calls</)
  for (const g of ['brief', 'research', 'deck', 'other']) assert.match(html, new RegExp(`data-testid="group-${g}"`))
  assert.doesNotMatch(html, /data-testid="group-prod"/, 'Production once there is some')
  assert.match(html, /data-testid="group-research".*?Nothing here yet\./s)
  assert.match(html, /data-testid="new-brief"[^>]*>\+</)
  assert.match(html, /aria-label="New deck for Client A"/)
  assert.equal(count(html, /data-testid="work-item"/g), 5, 'each document in its group, the one that needs you also on top')
  // no wheel: each group's heading is its tool's door, one tab stop for them, named with its count
  assert.match(html, /aria-label="Brief Maker for Client A, 2 open, needs you \(1 of 5\)"/)
  assert.match(html, /data-testid="tool-brief"[^>]*tabindex="0"|tabindex="0"[^>]*data-testid="tool-brief"/)
  assert.match(html, /data-testid="tool-deck"[^>]*tabindex="-1"|tabindex="-1"[^>]*data-testid="tool-deck"/)
  assert.match(html, /role="group" aria-label="Tools for Client A"/)
  assert.match(html, /aria-label="Research Tool for Client A, none open, start one \(2 of 5\)"/)
  assert.match(html, /class="cp-st ">Draft</)
})

test('the client page lists Brief, Research, Ideation, Production, Deck; a Territories document (the tool was removed) is Other', () => {
  const a = client(0)
  const html = page([
    item(a, BRIEF, { title: 'B' }), item(a, DECK, { title: 'D' }), item(a, 'ie.napkin.territories', { title: 'Routes one' }),
  ], { live: LIVE_P })
  const ids = [...html.matchAll(/data-testid="group-(\w+)"/g)].map(m => m[1])
  assert.deepEqual(ids, ['brief', 'research', 'prod', 'deck', 'other'], 'Production is on: its section shows, before Decks; Ideation is not installed, so no section')
  assert.doesNotMatch(html, /data-testid="(group|tool|new)-territories"/)
  assert.match(html, /data-testid="group-other".*?Routes one/s)
  assert.match(html, /aria-label="Deck Maker for Client A, 1 open \(5 of 5\)"/)
})

test('Ideation: its section shows when installed, after Research; with none it says Nothing here yet and its + makes a new board', () => {
  const a = client(0)
  const live = new Set([...LIVE_P, 'ideation'])
  const none = page([], { live })
  const ids = [...none.matchAll(/data-testid="group-(\w+)"/g)].map(m => m[1])
  assert.deepEqual(ids, ['brief', 'research', 'ideation', 'prod'])
  assert.match(none, /data-testid="group-ideation".*?Nothing here yet\./s, 'a board may start empty: never "Start from a brief"')
  assert.match(none, /data-testid="new-ideation"[^>]*title="New board"/)
  assert.match(none, /data-testid="new-ideation"[^>]*aria-label="New board for Client A"/)
  assert.match(none, /aria-label="Ideation for Client A, none open, start one \(3 of 5\)"/)
  const two = page([item(a, 'ie.napkin.ideation', { title: 'Rail ideas' }), item(a, 'ie.napkin.ideation', { title: 'Summer ideas' })], { live })
  assert.match(two, /data-testid="group-ideation".*?Rail ideas.*?Summer ideas.*?data-testid="group-prod"/s)
  assert.match(two, /data-testid="tool-ideation"[^>]*>.*?Ideation<small>2<\/small>/s)
  assert.doesNotMatch(two, /data-testid="group-other"/, 'Ideation boards are not Other')
  // not installed, but a board is here (made before its app was removed): its section still lists it, Soon
  const soon = page([item(a, 'ie.napkin.ideation', { title: 'Old board' })], { live: LIVE })
  assert.match(soon, /data-testid="group-ideation".*?Old board/s)
  assert.match(soon, /data-testid="new-ideation"[^>]*aria-label="Ideation is coming soon"/)
})

test('a new client: No work yet, Briefs and Research each say Nothing here yet', () => {
  const html = page([])
  assert.match(html, /data-testid="client-line">No work yet</)
  assert.equal(count(html, /Nothing here yet\./g), 2)
  assert.match(html, /No work yet\. Start the first brief or research for Client A with its \+\./)
})

test('Brand Clans: the section and its + are there, nothing is invented, and a Brand Clan document is never listed as work', () => {
  const html = page([])
  assert.match(html, /aria-label="Brand Clans for Client A" data-testid="brand-clan"/)
  assert.match(html, /data-testid="brand-new"/)
  assert.match(html, /No Brand Clan yet<\/b> for Client A/)
  assert.doesNotMatch(html, /not started|arrives with the Brand Clan app/)
  const withKit = page([item(client(0), 'ie.napkin.brand', { title: 'Client A brand' })])
  assert.doesNotMatch(withKit, /Client A brand/, 'the Brand Clans are read from the host, not listed among the work')
  assert.doesNotMatch(withKit, /data-testid="work-item"/)
})

test('Rename and Archive live in the ⋯ menu, only where the registry can be managed; Production says Soon', () => {
  assert.doesNotMatch(page([]), /data-testid="client-more"/)
  assert.match(page([], { onRename: async () => null, onArchive: async () => null }), /aria-label="Options for Client A"/)
  const prod = page([item(client(0), 'ie.napkin.film', { title: 'Film' })], { live: LIVE })
  assert.doesNotMatch(prod, /group-ads/)
})

// UAT, 2026-11-12: the desk read ten documents at once on every load, and a document being opened waited 3 s
// behind them. It reads at most READING at a time, in order, and waits while a document's page loads (App.tsx).
test('desk: reads at most two documents at a time, in order', async () => {
  const { limiter, READING } = await import('../src/shell/nui/limiter')
  assert.equal(READING, 2)
  const run = limiter(READING)
  let now = 0, most = 0
  const order: number[] = []
  const gates: (() => void)[] = []
  const all = [0, 1, 2, 3, 4].map(i => run(() => new Promise<number>(res => {
    now++; most = Math.max(most, now); order.push(i)
    gates.push(() => { now--; res(i) })
  })))
  for (let k = 0; k < 5; k++) {
    await new Promise(r => setTimeout(r, 0))
    gates.shift()!()
  }
  assert.deepEqual(await Promise.all(all), [0, 1, 2, 3, 4])
  assert.equal(most, 2, 'never more than two in flight')
  assert.deepEqual(order, [0, 1, 2, 3, 4])
})

test('desk: its reads wait for the open document’s page', async () => {
  const { readFileSync } = await import('node:fs')
  const app = readFileSync('src/App.tsx', 'utf8')
  const rt = readFileSync('src/shell/AppRuntime.tsx', 'utf8')
  assert.match(rt, /onLoad=\{\(\) => \{[\s\S]*window\.dispatchEvent\(new Event\(DOC_LOADED\)\)/)
  assert.match(app, /const deskMayRead = !launchPending && !loading && \(!openDocPath \|\| docIn === openDocPath\)/)
  assert.match(app, /useDeskFacts\(landing\.data\?\.items \?\? null,\s*landing\.state === 'ready' && !\(device && !serverless\) && deskMayRead\)/)
})

test('the desk has no Production link of its own: Production opens from a client', () => {
  assert.doesNotMatch(desk(data([client(0)]), { live: LIVE_P }), /desk-production|p33-prod/)
})

test('with Production on, a client\'s page always has its Production section: the client\'s films and a + for a new one', () => {
  const a = client(0)
  const none = page([], { live: LIVE_P })
  assert.match(none, /data-testid="group-prod".*?Nothing here yet\./s)
  assert.match(none, /data-testid="new-prod"/)
  const some = page([item(a, 'ie.napkin.production', { title: 'Spring film' })], { live: LIVE_P })
  assert.match(some, /data-testid="group-prod".*?Spring film/s)
  assert.doesNotMatch(some, /data-testid="group-other"/, 'a film is not Other')
  assert.doesNotMatch(page([]), /data-testid="group-prod"/, 'not when this person has no Production')
})

// ── the desk route (features/catalog-push §6, os-layer §12.7) ────────────────
// One `GET /desk?paths=…` answers what the desk and the tool pages show, with no frame token and no frame opened.
// It must say exactly what the old per-document reads said; a path it cannot answer, and every path on a server
// without the route, is read the old way.

import type { DecisionsView, DeskAnswer, DeskFacts as DeskFactsAnswer, UpstreamView } from '../src/host/types.ts'
import { askDesk, deskData, deskDots, deskFacts, deskFactsOf, deskFilmBlank, followDesk } from '../src/shell/nui/deskRoute.ts'
import { factsOf } from '../src/shell/nui/deskRoute.ts'
import { lensDots } from '../src/shell/nui/lensDots.ts'
import { productionFilmBlank } from '../src/shell/nui/productionBlank.ts'
import { DESK_MAX, httpHost } from '../src/host/http.ts'

const tickOut = () => new Promise(r => setTimeout(r, 5))
const facts = (over: Partial<DeskFactsAnswer> = {}): DeskFactsAnswer => ({
  path: 'doc-a', version: 'sha256:1', fileCount: 9, board: { cards: 2, themes: 1, greenlit: 0 },
  lenses: { run: ['consumer', 'consumer', 'culture'], skipped: ['culture', 'media'] }, dataBlank: false,
  editor: { id: 'ana@napkin', kind: 'person', name: 'Ana', actor: 'human:ana@napkin', at: '2026-12-08T10:00:00Z' },
  calls: [], thin: [{ text: 'Sales up 40%', kind: 'finding' }], upstreamChanged: { title: null, path: 'doc-b' },
  locked: false, canLock: true, decisions: 3, ...over,
})

test('desk route: asks made in the same moment go out as one call; a host without the route is read the old way from then on', async () => {
  const calls: string[][] = []
  let answer: Record<string, DeskAnswer> | null = { 'doc-a': facts(), 'doc-b': { path: 'doc-b', error: 'gone' } }
  const h = { desk: async (paths: readonly string[]) => { calls.push([...paths]); return answer } }
  const [one, two] = await Promise.all([askDesk(h, ['doc-a']), askDesk(h, ['doc-b', 'doc-a'])])
  assert.deepEqual(calls, [['doc-a', 'doc-b']], 'one call, each path once')
  assert.equal(one, two)
  assert.deepEqual(await askDesk(h, []), {}, 'nothing to ask: no call')
  answer = null // a server older than the shell: 404
  assert.equal(await askDesk(h, ['doc-a']), null)
  assert.equal(await askDesk(h, ['doc-a']), null)
  assert.equal(calls.length, 2, 'not asked again')
  assert.equal(await askDesk({}, ['doc-a']), null, 'a host with no desk at all')
})

test('desk route: a failed read falls back for that read only; the next one asks again', async () => {
  let n = 0
  const h = { desk: async () => { n++; if (n === 1) throw new Error('desk: 500'); return { 'doc-a': facts() } } }
  assert.equal(await askDesk(h, ['doc-a']), null)
  assert.ok((await askDesk(h, ['doc-a']))?.['doc-a'])
})

test('desk route: the web host names at most 200 paths a call, and a 404 says the server has no route', async () => {
  const urls: string[] = []
  let status = 200
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input)
    if (url === '/api/session') return new Response(JSON.stringify({ tenant: 't1', sandbox_origin: null, quota: { used: 0, cap: 1 } }))
    urls.push(url)
    if (status !== 200) return new Response('not found', { status })
    const paths = decodeURIComponent(new URL(url, 'https://x').searchParams.get('paths') ?? '').split(',')
    return new Response(JSON.stringify({ docs: Object.fromEntries(paths.map(p => [p, { path: p, error: 'gone' }])) }))
  }) as typeof fetch
  const paths = Array.from({ length: DESK_MAX + 1 }, (_, i) => `doc-${i}`)
  const got = await httpHost.desk!([...paths, 'doc-0', 'a,b'])
  assert.equal(urls.length, 2)
  assert.ok(urls.every(u => u.startsWith('/api/t/t1/desk?paths=')))
  assert.equal(new URL(urls[0], 'https://x').searchParams.get('paths')!.split(',').length, DESK_MAX)
  assert.equal(Object.keys(got!).length, DESK_MAX + 1, 'each path once; one with a comma cannot be named')
  status = 404
  assert.equal(await httpHost.desk!(['doc-0']), null)
})

test('desk route: the desk facts are what factsOf made from the chain, with "You" worked out in the shell', () => {
  const view = {
    document_id: 'D', version: 'v', cites: {}, attention: [],
    decisions: [
      { decision: { id: 'd2', timestamp: '2026-12-08T10:00:00Z', actor: 'human:ana@napkin' }, who: { id: 'ana@napkin', kind: 'person', name: 'You', you: true }, superseded: false },
      { decision: { id: 'd1', timestamp: '2026-12-07T10:00:00Z', actor: 'agent:x' }, who: { id: 'x', kind: 'agent', name: 'Research agent' }, superseded: false },
    ],
    lock: { can_lock: true, blockers: 0, locked: false },
  } as unknown as DecisionsView
  const up = { document_id: 'D', carried: null, upstream: [{ document_id: 'B', direct: true, status: 'changed', title: '', path: 'doc-b' }] } as unknown as UpstreamView
  const old = factsOf(view, up)
  const fromDesk = deskFactsOf(facts({ thin: [], decisions: 2 }), 'human:ana@napkin')
  assert.deepEqual(fromDesk, old)
  assert.deepEqual(deskFactsOf(facts(), 'human:bo@napkin').editor, { name: 'Ana', you: false, at: '2026-12-08T10:00:00Z' }, 'another viewer')
  const agent = facts({ editor: { id: 'x', kind: 'agent', name: 'Research agent', actor: 'human:ana@napkin', at: 't' } })
  assert.equal(deskFactsOf(agent, 'human:ana@napkin').editor?.you, false, 'only a person is You')
  assert.deepEqual(deskFactsOf(facts({ upstreamChanged: { title: 'The brief', path: null } }), null).upstreamChanged, { title: 'The brief' })
  assert.equal(deskFactsOf(facts({ editor: null, upstreamChanged: null }), null).editor, null)
})

test('desk route: lens dots, board counts and a blank film read the same as from the data', () => {
  const yaml = 'selection:\n  lenses_run:\n    - lens: consumer\n    - lens: consumer\n    - lens: culture\n  lenses_skipped:\n    - lens: culture\n    - lens: media\n'
  assert.deepEqual(deskDots(facts()), lensDots(yaml))
  assert.deepEqual(deskDots(facts()), ['filled', 'filled', 'none'])
  const blank = '{"contract_version":"1","project":{"id":"p"},"assets":{}}'
  for (const [files, dataBlank] of [[10, true], [11, true], [9, false]] as const) {
    assert.equal(deskFilmBlank(facts({ fileCount: files, dataBlank })), productionFilmBlank(dataBlank ? blank : '{"shots":{"a":{}}}', files))
  }
})

test('desk route: an answer with a problem still has its data facts but no desk facts; an error has neither', () => {
  const problem: DeskAnswer = { path: 'doc-a', version: 'v', problem: 'the chain does not read', fileCount: 9, board: { cards: 1, themes: 0, greenlit: 0 }, lenses: { run: [], skipped: [] }, dataBlank: false }
  assert.equal(deskFacts(problem), null, 'skipped, as the old read skips a view with a problem')
  assert.deepEqual(deskData(problem)?.board, { cards: 1, themes: 0, greenlit: 0 })
  assert.equal(deskData({ path: 'doc-a', error: 'gone' }), null)
  assert.equal(deskFacts({ path: 'doc-a', error: 'gone' }), null)
  assert.equal(deskData(undefined), null)
})

test('desk route: a pushed change to a document the desk read makes it due again; resync makes all of them due', async () => {
  const handlers = new Map<string, (p: unknown) => void>()
  let watcher: ((l: boolean) => void) | null = null
  const h = {
    on: async (event: string, f: (p: unknown) => void) => { handlers.set(event, f); return () => { handlers.delete(event) } },
    onStream: async (cb: (l: boolean) => void) => { watcher = cb; cb(false); return () => { watcher = null } },
  }
  const due: (string[] | null)[] = []
  const stop = followDesk(h as never, () => ['doc-a', 'doc-b'], p => due.push(p))
  await tickOut()
  handlers.get('clan-library-changed')!({ seq: 1, gen: 1, docs: ['doc-z'] })
  handlers.get('clan-library-changed')!({ seq: 2, gen: 2, docs: ['doc-b', 'doc-z'] })
  handlers.get('resync')!({})
  watcher!(true); watcher!(false); watcher!(true)
  assert.deepEqual(due, [['doc-b'], null, null])
  stop()
  assert.equal(handlers.size, 0)
})

test('desk route: the desk and the tool pages ask it first and keep the old read as the fallback', async () => {
  const { readFileSync } = await import('node:fs')
  for (const f of ['useDeskFacts.ts', 'useDocCounts.ts', 'lenses.ts', 'useProductionBlank.ts']) {
    const src = readFileSync(`src/shell/nui/${f}`, 'utf8')
    assert.match(src, /askDesk\(host, /, `${f} asks the desk`)
    assert.match(src, /host\.docOps!?\(/, `${f} keeps the per-document read`)
  }
  const home = readFileSync('src/shell/landing/LandingHome.tsx', 'utf8')
  assert.match(home, /useDocCounts\(tool\?\.id === 'ideation' \? inTool : NONE, boardCount, a => a\.board\)/)
})
