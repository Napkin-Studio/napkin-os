// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A changed source lives in Portals, and Update shows its result there
// (features/portals-update-feedback.clan; mock https://claude.ai/artifact/EXLkixVKNVkLjb5skdqA4Y):
// each Update-able row's state, What changed in the story's words, Undo, an app's own row,
// and no banner anywhere for a changed or refused link.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { PortalsPanel } from '../src/frame/Portals.tsx'
import { agoOf, portalsOf, refusedWords, type PortalsInput, type RowUpdate } from '../src/frame/portalsModel.ts'
import { rowOfReply, settleUndone, updateSteps } from '../src/components/updateSteps.ts'
import { barFrom, portalRowsOf } from '../src/shell/appBar.ts'
import { whatChangedOf } from '../src/shell/whatChanged.ts'
import { openAt, takeOpenAt } from '../src/shell/openAt.ts'
import type { StoryRow, StoryView } from '../src/host/types.ts'

const noop = () => {}
const NOW = Date.UTC(2026, 11, 11, 13, 1, 23)
const research = { documentId: 'r1', title: 'Lúnasa research', path: 'docs/r1.clan', appId: 'ie.napkin.campaign-research', changed: true, decisionsSince: 3 }
const input = (over: Partial<PortalsInput> = {}): PortalsInput => ({
  tool: 'ideation', locked: false, targets: [], onMake: noop, onHistory: noop, onOpen: noop,
  source: research, onUpdateSource: noop, onUndoSource: noop, now: NOW, ...over,
})
const updated = (over: Partial<Extract<RowUpdate, { state: 'updated' }>> = {}): RowUpdate =>
  ({ state: 'updated', at: NOW - 2000, from: 2, to: 3, since: ['d3', 'd2', 'd1'], decisionsSince: 3, last: 'd0', decision: 'u1', undo: true, ...over })

test('a changed source: an amber row and chip, its Update keeps Portals open', () => {
  const p = portalsOf(input())
  assert.equal(p.label, 'Portals · Research changed')
  assert.equal(p.tone, 'amber')
  const row = p.madeFrom[0]
  assert.equal(row.tone, 'changed')
  const up = row.actions.find(a => a.tone === 'update')!
  assert.equal(up.label, 'Update this board')
  assert.equal(up.stays, true, 'its result is said in the row, so Portals stays open')
})

test('updating: the button reads Updating… and takes no second press', () => {
  const row = portalsOf(input({ updates: { source: { state: 'updating' } } })).madeFrom[0]
  const up = row.actions.find(a => a.tone === 'update')!
  assert.equal(up.label, 'Updating…')
  assert.equal(up.disabled, true)
  assert.equal(row.sub, 'Updating…')
})

test('updated: green, the version and when, the decisions since, Open, What changed and Undo; the chip back to plain Portals', () => {
  // The host now says current: the row stays to say what happened.
  const p = portalsOf(input({ source: { ...research, changed: false }, updates: { source: updated() } }))
  const row = p.madeFrom[0]
  assert.equal(row.tone, 'updated')
  assert.equal(row.sub, 'Updated to v3 · just now')
  assert.equal(row.note, '3 decisions since v2. The agents use it from their next run.')
  assert.deepEqual(row.actions.map(a => a.label), ['Open', 'Undo'])
  assert.equal(row.changes?.count, 3)
  assert.equal(row.changes?.openLabel, 'Open the research at these')
  assert.equal(p.label, 'Portals')
  assert.equal(p.tone, 'rest')
  const html = renderToStaticMarkup(createElement(PortalsPanel, { portals: p, close: noop }))
  assert.match(html, /fr-row-updated/)
  assert.match(html, /data-testid="portals-what-changed"[^>]*>What changed</)
  // Even while the host still reads it as changed (its next read not in yet), the chip is quiet.
  assert.equal(portalsOf(input({ updates: { source: updated() } })).label, 'Portals')
})

test('already: a calm row, no Update, the version held', () => {
  const row = portalsOf(input({ source: { ...research, changed: false }, updates: { source: { state: 'already', version: 3 } } })).madeFrom[0]
  assert.equal(row.sub, 'Already up to date · v3')
  assert.equal(row.tone, undefined)
  assert.deepEqual(row.actions.map(a => a.label), ['Open'])
})

test('refused: the host\'s words in the row, a locked document says how to take it; never a banner', () => {
  const linked = { id: 'r1', title: 'Lúnasa research', path: 'docs/r1.clan', appId: 'ie.napkin.campaign-research', dir: 'in' as const, changed: true, taken: 2 }
  const p = portalsOf(input({ source: null, linked: [linked], onUpdateLinked: noop, updates: { linked: { r1: { state: 'refused', message: '"Board" was locked by Sam at 12:00; a locked version keeps what it holds.' } } } }))
  // Its takes (2) are not the brief's version (UAT 2026-12-21 R23): no "v3" offered.
  assert.equal(p.madeFrom[0].refused, 'Locked. Unlock it from ⋯ to take the newer version.')
  assert.equal(refusedWords('Error: the network went away'), 'the network went away')
  const html = renderToStaticMarkup(createElement(PortalsPanel, { portals: p, close: noop }))
  assert.match(html, /data-testid="portals-refused"/)
  assert.doesNotMatch(html, /role="alert"/)
})

test('a changed link: an amber row that says how many decisions since; Undo after its Update', () => {
  const linked = { id: 'r1', title: 'Lúnasa research', path: 'docs/r1.clan', appId: 'ie.napkin.campaign-research', dir: 'in' as const, changed: true, taken: 1, decisionsSince: 2 }
  const p = portalsOf(input({ source: null, linked: [linked], onUpdateLinked: noop, onUndoLinked: noop }))
  assert.equal(p.madeFrom[0].tone, 'changed')
  assert.match(p.madeFrom[0].sub, /changed since: 2 decisions since/)
  assert.equal(p.label, 'Portals · Research changed')
  const after = portalsOf(input({ source: null, linked: [{ ...linked, changed: false, taken: 2 }], onUpdateLinked: noop, onUndoLinked: noop, updates: { linked: { r1: updated({ from: 1, to: 2 }) } } }))
  assert.equal(after.madeFrom[0].sub, 'Updated to v2 · just now')
  assert.ok(after.madeFrom[0].actions.some(a => a.label === 'Undo'))
  // Undo refused: the plain words, and no Undo button left.
  const gone = portalsOf(input({ source: null, linked: [linked], onUndoLinked: noop, updates: { linked: { r1: updated({ undoRefused: "You've worked on it since; Undo is gone" }) } } }))
  assert.equal(gone.madeFrom[0].refused, "You've worked on it since; Undo is gone")
  assert.ok(!gone.madeFrom[0].actions.some(a => a.label === 'Undo'))
})

test('made into: after an Update, what was made from this one before it says its own Portals offers it', () => {
  const madeInto = [{ id: 'd1', title: 'Board deck', appId: 'ie.napkin.deck-maker' }]
  assert.equal(portalsOf(input({ madeInto })).madeInto[0].sub, 'Made from this board')
  const row = portalsOf(input({ madeInto, updates: { source: updated() } })).madeInto[0]
  assert.equal(row.sub, 'Draft · made before this update. Its own Portals now offers it.')
  assert.equal(row.tone, 'changed')
})

test('an app\'s own row through its bar: the agency look, with Update, then what the app says once asked', () => {
  const bar = barFrom({ v: 1, items: [{ kind: 'portal', id: 'agency-look', label: 'Agency look', title: 'Your agency\'s look changed since this deck was built.', action: 'Update' }] })
  assert.deepEqual(portalRowsOf(bar), [{ id: 'agency-look', label: 'Agency look', title: 'Your agency\'s look changed since this deck was built.', action: 'Update' }])
  let pressed = ''
  const p = portalsOf(input({ tool: 'deck', source: null, appRows: portalRowsOf(bar), onAppRow: id => { pressed = id } }))
  assert.equal(p.label, 'Portals · Agency look changed')
  assert.equal(p.tone, 'amber')
  assert.equal(p.madeFrom[0].title, 'Agency look changed')
  p.madeFrom[0].actions[0].run()
  assert.equal(pressed, 'agency-look')
  const asked = portalsOf(input({ tool: 'deck', source: null, appRows: [{ id: 'agency-look', label: 'Agency look', title: 't', done: 'Asked: the next build takes it.' }], onAppRow: noop }))
  assert.equal(asked.madeFrom[0].sub, 'Asked: the next build takes it.')
  assert.deepEqual(asked.madeFrom[0].actions, [])
  assert.equal(asked.label, 'Portals')
})

test('a linked kit\'s Updated row says the kit\'s own versions; anything else its takes', () => {
  const kit = rowOfReply({ decision: 'u1', from: 1, to: 2, kit_from: 2, kit_version: 3, since: ['a', 'b'], undo: true }, NOW)
  assert.equal(kit.state === 'updated' && `${kit.from}→${kit.to}`, '2→3')
  const doc = rowOfReply({ decision: 'u1', from: 4, to: 5, since: [], undo: true }, NOW)
  assert.equal(doc.state === 'updated' && `${doc.from}→${doc.to}`, '4→5')
})

test('the hooks\' steps: Updating…, a second press ignored, then updated, already or refused; Undo back to changed or refused', async () => {
  const by: Record<string, RowUpdate | null> = {}
  let afters = 0
  const steps = updateSteps((k, u) => { by[k] = u }, k => by[k], () => { afters++ })
  let calls = 0
  let answer!: (r: object) => void
  steps.update('r1', () => { calls++; return new Promise(res => { answer = res }) })
  assert.deepEqual(by.r1, { state: 'updating' })
  steps.update('r1', () => { calls++; return Promise.resolve({}) })
  assert.equal(calls, 1, 'no double submit')
  answer({ decision: 'u1', from: 1, to: 2, since: ['a', 'b'], decisions_since: 2, last: 'z', undo: true })
  await new Promise(r => setTimeout(r, 0))
  assert.equal(by.r1?.state, 'updated')
  assert.equal(afters, 1)

  steps.undo('r1', () => Promise.reject(new Error("You've worked on it since; Undo is gone")))
  await new Promise(r => setTimeout(r, 0))
  assert.equal((by.r1 as Extract<RowUpdate, { state: 'updated' }>).undoRefused, "You've worked on it since; Undo is gone")
  by.r1 = rowOfReply({ decision: 'u1', since: [], undo: true })
  steps.undo('r1', () => Promise.resolve({}))
  await new Promise(r => setTimeout(r, 0))
  const putBack = by.r1 as Extract<RowUpdate, { state: 'updated' }>
  assert.equal(putBack.undoing && putBack.undone, true, 'put back: still "Undoing…" until the next read answers')
  assert.equal(afters, 2, 'and the reads are asked again')
  const settled = settleUndone({ r1: putBack, r2: updated() })
  assert.deepEqual(Object.keys(settled ?? {}), ['r2'], 'then the row reads changed again; another row keeps its state')
  assert.equal(settleUndone({ r2: updated() }), null, 'nothing undone: nothing to redraw')

  steps.update('r2', () => Promise.resolve({ already: true, taken: 3 }))
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(by.r2, { state: 'already', version: 3, takes: true })
  steps.update('r3', () => Promise.reject(new Error('that document is not linked; link it first')))
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(by.r3, { state: 'refused', message: 'that document is not linked; link it first' })
})

const row = (id: string, step: string, at: string, over: Partial<StoryRow> = {}): StoryRow => ({
  id, at, until: at, who: { kind: 'agent', id: 'a', name: 'Researcher' }, agent: 'research-agent', action: step, step, n: 1,
  tally: { [step]: 1 }, written: 0, parts: [], run: 0, ...over,
})
const story = (rows: StoryRow[]): StoryView => ({
  document_id: 'r1', version: 'v', lock: { locked: false } as StoryView['lock'], todo: [], rows, parts: [], parts_total: 0, linked: { from: [], used: [] },
})

test('What changed: newest first with HH:MM in the story\'s words, link and version records folded, and whether any added facts', () => {
  const w = whatChangedOf(story([
    row('d1', 'edit', '2026-12-11T12:40:00Z', { who: { kind: 'person', id: 'human:sam', name: 'Sam' }, action: 'edit' }),
    row('d2', 'used', '2026-12-11T12:50:00Z', { who: { kind: 'person', id: 'human:sam', name: 'Sam' }, action: 'used' }),
    row('d3', 'lock', '2026-12-11T12:55:00Z', { who: { kind: 'person', id: 'human:sam', name: 'Sam' }, action: 'lock' }),
  ]), 'research')
  assert.deepEqual(w.lines.map(l => [l.id, l.at]), [['d1', '12:40']])
  assert.ok(w.lines[0].text.startsWith('Sam '), w.lines[0].text)
  assert.equal(w.more, 2)
  assert.equal(w.noFacts, true)
  const facts = whatChangedOf(story([row('d4', 'research', '2026-12-11T13:00:00Z'), row('d5', 'draft', '2026-12-11T13:01:00Z')]), 'research')
  assert.deepEqual(facts.lines.map(l => l.id), ['d5', 'd4'], 'newest first')
  assert.equal(facts.noFacts, false)
  assert.deepEqual(whatChangedOf(null, 'research'), { lines: [], more: 0, noFacts: false, countOnly: true })
})

test('opening a source at a decision: held for that path, taken once', () => {
  let opened = ''
  openAt('docs/r1.clan', 'd5', p => { opened = p })
  assert.equal(opened, 'docs/r1.clan')
  assert.equal(takeOpenAt('docs/other.clan'), null)
  assert.equal(takeOpenAt('docs/r1.clan'), 'd5')
  assert.equal(takeOpenAt('docs/r1.clan'), null)
})

test('"just now", then minutes', () => {
  assert.equal(agoOf(NOW - 5000, NOW), 'just now')
  assert.equal(agoOf(NOW - 4 * 60000, NOW), '4 min ago')
})

test('the shell draws no banner for a changed link, a refused link or a refused update: Portals carries them', () => {
  const host = readFileSync('src/shell/AppHost.tsx', 'utf8')
  for (const gone of ['link-changed', 'link-error', 'Could not change the link', 'Could not update from', 'changedLinks']) {
    assert.ok(!host.includes(gone), `AppHost still has ${gone}`)
  }
})

test('a brief taken again is "Updated", never "Updated to v2": takes are not the brief\'s version (UAT 2026-12-21 R23)', () => {
  // The host counts this board's takes of the brief (from 1 to 2); the brief itself is still at its lock v1.
  const u = rowOfReply({ ok: true, from: 1, to: 2, decisions_since: 4, since: ['a', 'b', 'c', 'd'], undo: true, decision: 'u1' } as never, NOW - 2000)
  assert.equal(u.state === 'updated' && u.takes, true)
  const row = portalsOf(input({ source: { ...research, changed: false }, updates: { source: u } })).madeFrom[0]
  assert.equal(row.sub, 'Updated · just now')
  assert.equal(row.note, '4 decisions taken in since this was made from it. The agents use it from their next run.')
  const again = portalsOf(input({ source: { ...research, changed: false }, updates: { source: rowOfReply({ ok: true, from: 2, to: 3, decisions_since: 1, since: ['e'] } as never, NOW - 2000) } })).madeFrom[0]
  assert.equal(again.note, '1 decision taken in since the last update. The agents use it from their next run.')
  assert.equal(portalsOf(input({ source: { ...research, changed: false }, updates: { source: rowOfReply({ ok: true, already: true, taken: 2 } as never) } })).madeFrom[0].sub, 'Already up to date')
  // A kit still says its own versions.
  const kit = rowOfReply({ ok: true, kit_version: 3, kit_from: 2, decisions_since: 1, since: ['k'] } as never, NOW - 2000)
  assert.equal(portalsOf(input({ source: { ...research, changed: false }, updates: { source: kit } })).madeFrom[0].sub, 'Updated to v3 · just now')
  // A linked brief taken twice, not locked: "updated once", never "v2 taken".
  const linked = { id: 'b1', title: 'Festival brief', path: 'docs/b1.clan', appId: 'ie.napkin.brief-maker', dir: 'in' as const, changed: false, taken: 2 }
  assert.match(portalsOf(input({ source: null, linked: [linked] })).madeFrom[0].sub, /^Linked in later · updated once · no change$/)
  assert.match(portalsOf(input({ source: null, linked: [{ ...linked, lockNumber: 1 }] })).madeFrom[0].sub, /locked v1/)
})
