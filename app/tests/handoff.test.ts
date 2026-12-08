// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Person handoff, the floor (docs/analysis/multi-user-sync/04-handoff-design.md;
// 02-test-plan.md HO1 to HO8, HO13), the shell's half: the banner's words, the
// sender's status, when an open posts `opened` (once, never on a GET), the Assign
// picker with its role labels (display only), the desk's Assigned to me, Portals'
// Spin off and assign, the calls to napkin-web, and that the desk's last editor
// skips handoff steps. Placeholder names.

import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import type { DecisionBlock, LibraryItem } from '../src/host/types.ts'
import {
  assignedToMe, bannerOf, nameOf, namesOf, pickerRows, shouldMarkOpened, statusLine, statusRows,
  type Handoff, type Roster,
} from '../src/shell/handoff/model.ts'
import { HandoffError, OFFLINE, httpHandoffApi } from '../src/shell/handoff/api.ts'
import { forgetSession } from '../src/host/session.ts'
import { portalsOf, type PortalsInput } from '../src/frame/portalsModel.ts'
import { newestEdit } from '../src/shell/nui/deskData.ts'

const NOW = new Date('2026-12-09T10:00:00Z')
const SAM = 'human:sam@wk', KEITH = 'human:keith@wk', AOIFE = 'human:aoife@wk'

const roster: Roster = {
  roster: true,
  me: 'sam@wk',
  people: [
    { id: 'sam@wk', name: 'Sam Byrne', role: 'Lead' },
    { id: 'keith@wk', name: 'Keith Doyle', role: 'Creative' },
    { id: 'aoife@wk', name: 'Aoife Walsh', role: null },
  ],
}

const handoff = (over: Partial<Handoff> = {}): Handoff => ({
  v: 1, enforce: 'none', state: 'assigned', by: SAM, at: '2026-12-07T10:00:00Z', note: 'Deck for Friday.',
  assignees: [{ who: KEITH, state: 'pending', opened_at: null, copies: [] }], decision: 'd_1', ...over,
})

test('the banner: Assigned to Keith · by Sam · 2 days ago, with the note', () => {
  const b = bannerOf(handoff(), { roster, me: 'aoife@wk', now: NOW })!
  assert.equal(b.text, 'Assigned to Keith')
  assert.equal(b.sub, 'by Sam · 2 days ago')
  assert.equal(b.note, 'Deck for Friday.')
  assert.equal(b.kind, 'live')
  assert.equal(b.mine, false, 'aoife is not an assignee: no Done for her')
  assert.equal(bannerOf(handoff(), { roster, me: 'keith@wk', now: NOW })!.mine, true)
})

test('the banner names several people, says who left the roster, and is gone after a recall', () => {
  const two = handoff({ assignees: [
    { who: KEITH, state: 'opened', opened_at: 't', copies: [] },
    { who: 'human:maeve@wk', state: 'pending', opened_at: null, copies: [] },
  ] })
  const b = bannerOf(two, { roster, now: NOW })!
  assert.equal(b.text, 'Assigned to Keith and Maeve')
  assert.deepEqual(b.gone, ['Maeve is no longer on the roster'])
  assert.deepEqual(bannerOf(two, { roster: { ...roster, roster: false }, now: NOW })!.gone, [], 'no list kept: nobody is said to have left')
  assert.equal(bannerOf(handoff({ state: 'recalled' }), { now: NOW }), null, 'a recall reads as no handoff')
  assert.equal(bannerOf(null), null)
})

test('a completed handoff shows "Handed off · done" for a while, then nothing', () => {
  const done = handoff({ state: 'completed', by: AOIFE, at: '2026-12-08T10:00:00Z' })
  assert.equal(bannerOf(done, { now: NOW })!.text, 'Handed off · done')
  assert.equal(bannerOf(handoff({ state: 'completed', at: '2026-11-01T10:00:00Z' }), { now: NOW }), null)
})

test('the sender\'s status: each person and their copies, then anyone else\'s, then "made before recall"', () => {
  const h = handoff({
    assignees: [
      { who: KEITH, state: 'opened', opened_at: 't', copies: [] },
      { who: AOIFE, state: 'copy_made', opened_at: 't', copies: [{ doc: 'doc-a', at: 't' }] },
    ],
    also_copied: [{ doc: 'doc-s', at: 't', who: SAM }],
  })
  const rows = statusRows(h, { 'doc-a': 'Lúnasa deck' }, roster)
  assert.equal(statusLine(rows), 'Keith: opened · Aoife: copy made → · Sam: also copied →')
  assert.deepEqual(rows[1].copies, [{ doc: 'doc-a', title: 'Lúnasa deck' }])
  const recalled = statusRows({ ...h, state: 'recalled' }, {}, roster)
  assert.equal(recalled[1].words, 'copy made before recall')
})

test('an open posts `opened` only for an assignee who has not opened it in this handoff', () => {
  assert.equal(shouldMarkOpened(handoff(), 'keith@wk'), true)
  assert.equal(shouldMarkOpened(handoff(), 'human:keith@wk'), true)
  assert.equal(shouldMarkOpened(handoff(), 'aoife@wk'), false, 'a non-assignee writes nothing')
  assert.equal(shouldMarkOpened(handoff({ assignees: [{ who: KEITH, state: 'opened', opened_at: 't', copies: [] }] }), 'keith@wk'), false)
  assert.equal(shouldMarkOpened(handoff({ state: 'recalled' }), 'keith@wk'), false)
  assert.equal(shouldMarkOpened(null, 'keith@wk'), false)
})

test('the Assign picker: the roster by name, each role label in grey, the chosen ticked, you marked', () => {
  const rows = pickerRows(roster, ['keith@wk'])
  assert.deepEqual(rows.map(r => [r.name, r.role, r.chosen, r.you]), [
    ['Aoife Walsh', null, false, false],
    ['Keith Doyle', 'Creative', true, false],
    ['Sam Byrne', 'Lead', false, true],
  ])
  assert.deepEqual(pickerRows(null, []), [])
})

test('the role label decides nothing: the same handoff reads the same whatever the labels say', () => {
  const relabelled: Roster = { ...roster, people: roster.people.map(p => ({ ...p, role: 'Producer' })) }
  assert.deepEqual(bannerOf(handoff(), { roster, me: 'keith@wk', now: NOW }), bannerOf(handoff(), { roster: relabelled, me: 'keith@wk', now: NOW }))
  assert.deepEqual(statusRows(handoff(), {}, roster), statusRows(handoff(), {}, relabelled))
})

test('names: the roster\'s first name, else the sign-in name\'s', () => {
  assert.equal(nameOf(KEITH, roster), 'Keith')
  assert.equal(nameOf('human:maeve@wk'), 'Maeve')
  assert.equal(namesOf([KEITH, AOIFE, SAM], roster), 'Keith, Aoife and Sam')
})

const item = (path: string, over: Partial<LibraryItem> = {}): LibraryItem => ({
  path, app_id: 'ie.napkin.brief-maker', title: `Work ${path}`, updated_at: '2026-12-09T09:00:00Z',
  client: { id: 'cli_00000001', name: 'Client A' }, state: null, run: null, ...over,
})

test('Assigned to me: what is handed to me and not finished by me, newest first', () => {
  const items = [
    item('a', { handoff: { state: 'assigned', to: [KEITH], assignees: [{ who: KEITH, state: 'pending' }], by: SAM, at: '2026-12-08T10:00:00Z' } }),
    item('b', { handoff: { state: 'assigned', to: [KEITH, AOIFE], assignees: [{ who: KEITH, state: 'opened' }, { who: AOIFE, state: 'pending' }], by: SAM, at: '2026-12-09T09:00:00Z' } }),
    item('c', { handoff: { state: 'assigned', to: [KEITH], assignees: [{ who: KEITH, state: 'copy_made' }], by: SAM, at: '2026-12-09T09:30:00Z' } }),
    item('d', { handoff: { state: 'recalled', to: [KEITH], assignees: [{ who: KEITH, state: 'pending' }], by: SAM, at: '2026-12-09T09:40:00Z' } }),
    item('e', { handoff: { state: 'assigned', to: [AOIFE], assignees: [{ who: AOIFE, state: 'pending' }], by: SAM, at: '2026-12-09T09:50:00Z' } }),
    item('f'),
  ]
  const rows = assignedToMe(items, 'keith@wk', NOW)
  assert.deepEqual(rows.map(r => [r.path, r.state]), [['b', 'Opened'], ['a', 'New']])
  assert.equal(rows[1].sub, 'Client A · from Sam · 1 day ago')
  assert.deepEqual(assignedToMe(items, null, NOW), [])
})

test('Portals: each Make row gets Spin off and assign when the shell can assign, and only then', () => {
  const made: string[] = []
  const base: PortalsInput = { tool: 'brief', locked: false, targets: [{ appId: 'ie.napkin.deck-maker', name: 'Deck Maker' }], onMake: () => {}, onHistory: () => {} }
  assert.equal(portalsOf(base).make[0].assign, undefined, 'the desktop and the device: no second action')
  const p = portalsOf({ ...base, onMakeAssign: (appId, tool) => made.push(`${appId}:${tool}`) })
  assert.equal(p.make[0].assign?.label, 'Spin off and assign')
  p.make[0].assign!.run()
  assert.deepEqual(made, ['ie.napkin.deck-maker:Deck'])
})

test('the desk\'s last editor skips handoff steps: an opened or an assign is not an edit', () => {
  const block = (kind: string, name: string, ts: string): DecisionBlock => ({
    decision: { kind, agent: 'x', action: kind, rationale: '', timestamp: ts } as DecisionBlock['decision'],
    who: { kind: 'person', id: name, name }, targets: [], attention: [], superseded: false,
  })
  const decisions = [block('lease', 'Keith', '2026-12-09T09:00:00Z'), block('lease', 'Sam', '2026-12-08T09:00:00Z'), block('edit', 'Aoife', '2026-12-07T09:00:00Z')]
  assert.equal(newestEdit(decisions)?.who.name, 'Aoife')
  assert.equal(newestEdit(decisions.slice(0, 2)), undefined, 'only handoff steps: nobody edited it')
})

// ── The calls ────────────────────────────────────────────────────────────────

const TENANT = '00000000-0000-4000-8000-000000000000'
let sent: { url: string; method: string; body: unknown }[] = []

function serve(answer: (url: string, method: string) => Response | Promise<Response>) {
  sent = []
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/session') return new Response(JSON.stringify({ tenant: TENANT, sandbox_origin: null, quota: { used: 0, cap: 40 } }), { status: 200 })
    sent.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return answer(url, init?.method ?? 'GET')
  }) as typeof fetch
}

beforeEach(() => forgetSession())

test('the calls: each step to its route, `opened` a POST of its own, the person never named by the shell', async () => {
  serve(() => new Response(JSON.stringify({ ok: true, changed: true, handoff: null, version: 'v' }), { status: 200 }))
  await httpHandoffApi.assign('doc-1', ['keith@wk', 'aoife@wk'], '  Deck for Friday. ')
  await httpHandoffApi.opened('doc-1')
  await httpHandoffApi.recall('doc-1')
  await httpHandoffApi.spinoffAssign('doc-1', 'ie.napkin.deck-maker', ['keith@wk'])
  const b = `/api/t/${TENANT}/d/doc-1`
  assert.deepEqual(sent.map(s => [s.method, s.url]), [
    ['POST', `${b}/handoff/assign`], ['POST', `${b}/handoff/opened`], ['POST', `${b}/handoff/recall`], ['POST', `${b}/spinoff-assign`],
  ])
  assert.deepEqual(sent[0].body, { to: ['keith@wk', 'aoife@wk'], note: 'Deck for Friday.' })
  assert.ok(sent.every(s => !JSON.stringify(s.body ?? {}).includes('"by"')), 'who acted is the session, never the body')
})

test('offline, a step fails cleanly with words; a 409 says it changed just now', async () => {
  serve(() => { throw new TypeError('Failed to fetch') })
  await assert.rejects(httpHandoffApi.assign('doc-1', ['keith@wk']), (e: unknown) => e instanceof HandoffError && e.status === 0 && e.message === OFFLINE)
  serve(() => new Response(JSON.stringify({ ok: false, error: 'this document is already assigned: reassign or recall it' }), { status: 409 }))
  await assert.rejects(httpHandoffApi.assign('doc-1', ['keith@wk']), (e: unknown) => e instanceof HandoffError && e.status === 409)
})
