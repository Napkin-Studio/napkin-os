// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Portals' model (src/frame/portalsModel.ts; features/os-bar-portals.clan): the
// rows each document kind gets, in the approved mock's words and order.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { portalsOf, portalsWarnings, RUNNING_WARNING, type PortalsInput } from '../src/frame/portalsModel.ts'
import { TOOL_ORDER, docNoun, hintNoun, toolOfAppId } from '../src/frame/tools.ts'

const noop = () => {}
const T = {
  research: { appId: 'ie.napkin.campaign-research', name: 'Research Tool' },
  brief: { appId: 'ie.napkin.brief-maker', name: 'Brief Maker' },
  terr: { appId: 'ie.napkin.territories', name: 'Territories' },
  prod: { appId: 'ie.napkin.production', name: 'Production' },
  deck: { appId: 'ie.napkin.deck-maker', name: 'Deck Maker' },
}
const input = (over: Partial<PortalsInput> = {}): PortalsInput => ({ tool: 'brief', locked: false, targets: [], onMake: noop, onHistory: noop, ...over })

test('the tools: one order everywhere, Deck last, and each app id names its tool', () => {
  assert.deepEqual([...TOOL_ORDER], ['research', 'brief', 'ideation', 'territories', 'prod', 'deck'])
  assert.equal(toolOfAppId('ie.napkin.ideation'), 'ideation', 'Ideation has its own plate (ideation-board)')
  assert.deepEqual(docNoun('ideation'), { one: 'board', this: 'this board' })
  assert.equal(hintNoun('ideation'), 'routes', 'Deck and Production take its greenlit routes, as from Territories')
  assert.equal(toolOfAppId('ie.napkin.film'), 'prod', 'the retired Advertising Studio files under Production')
  assert.equal(toolOfAppId('ie.napkin.brand'), null)
  assert.deepEqual(docNoun('territories'), { one: 'set of routes', this: 'these routes' })
})

test('a brief: every tool that takes it gets its own row, in the frame\'s order, whatever order the host lists them', () => {
  const p = portalsOf(input({ targets: [T.deck, T.prod, T.terr, T.research] }))
  assert.deepEqual(p.make.map(m => m.name), ['Research', 'Territories', 'Production', 'Deck'])
  assert.deepEqual(p.make.map(m => m.hint), [
    'A follow-up question from its open questions', 'Routes for a campaign, from this brief', 'Films and stills from this brief', 'A board deck from this brief',
  ])
  assert.ok(p.make.every(m => m.button === 'New'))
})

test('Territories: Production and Deck take the greenlit routes, in its words', () => {
  const p = portalsOf(input({ tool: 'territories', targets: [T.deck, T.prod] }))
  assert.equal(p.makeTitle, 'Make from these routes')
  assert.deepEqual(p.make.map(m => [m.name, m.hint]), [['Production', 'Films and stills of the greenlit routes'], ['Deck', 'A board deck of the greenlit routes']])
})

test('a deck: nothing is made from it, so the panel ends after what it was made from', () => {
  const p = portalsOf(input({ tool: 'deck', gate: 'something', source: { title: 'Copperell Refill · Territories 3', appId: T.terr.appId, changed: false } }))
  assert.equal(p.makeTitle, null)
  assert.deepEqual(p.make, [])
  assert.deepEqual(p.warnings, [], 'no Make section: no warnings')
  assert.equal(p.madeFrom[0].toolName, 'Territories')
  assert.equal(p.empty, null)
})

test('warnings: agents at work first, then the app\'s own gate line, never the same news twice', () => {
  assert.deepEqual(portalsWarnings('Not brief-ready yet: 2 calls open.', true), [RUNNING_WARNING, 'Not brief-ready yet: 2 calls open.'])
  assert.deepEqual(portalsWarnings('The agents are still working on this brief.', true), ['The agents are still working on this brief.'])
  assert.deepEqual(portalsWarnings(null, false), [])
  const p = portalsOf(input({ targets: [T.deck], running: true, gate: 'Not ready to go on yet: one hold.' }))
  assert.deepEqual(p.warnings, [RUNNING_WARNING, 'Not ready to go on yet: one hold.'])
})

test('one already made from it: that tool\'s row says so and offers Another; the made one is listed to open', () => {
  const opened: string[] = []
  const p = portalsOf(input({
    targets: [T.terr, T.deck], onOpen: path => { opened.push(path) },
    madeInto: [{ id: 't1', title: 'Copperell Refill launch · Territories', path: 'store/t1', appId: T.terr.appId }],
  }))
  assert.deepEqual(p.make.map(m => [m.name, m.button, m.made]), [['Territories', 'Another', 1], ['Deck', 'New', 0]])
  assert.equal(p.madeInto[0].toolName, 'Territories')
  p.madeInto[0].open?.()
  assert.deepEqual(opened, ['store/t1'])
})

test('the button: quiet with nothing changed, amber when a draft can take a change, quiet again once locked', () => {
  const src = { title: 'GB refill sprays', appId: T.research.appId, changed: true }
  assert.deepEqual([portalsOf(input()).label, portalsOf(input()).tone], ['Portals', 'rest'])
  assert.deepEqual([portalsOf(input({ source: src, onUpdateSource: noop })).label, portalsOf(input({ source: src, onUpdateSource: noop })).tone], ['Portals · Research changed', 'amber'])
  const locked = portalsOf(input({ source: src, locked: true }))
  assert.deepEqual([locked.label, locked.tone], ['Portals · Research changed', 'quiet'])
})

test('Start fresh keeps a home in Portals, in each tool\'s noun', () => {
  assert.equal(portalsOf(input({ onStartFresh: noop })).fresh?.label, 'New brief for this client')
  assert.equal(portalsOf(input({ tool: 'research', onStartFresh: noop })).fresh?.label, 'New research for this client')
  assert.equal(portalsOf(input({ tool: 'territories', onStartFresh: noop })).fresh?.label, 'New Territories for this client')
  assert.equal(portalsOf(input()).fresh, null)
})

test('Link a <noun>…: the shell\'s list says where it looks; a tool that links elsewhere says so; locked says why', () => {
  const shell = portalsOf(input({ tool: 'prod', linkNoun: 'brief', onLinkList: noop }))
  assert.match(shell.link!.hint, /this client’s briefs first/)
  // Production links a brief from its own Assets › From Napkin, so the row names that place, not the shell's list.
  const prod = portalsOf(input({ tool: 'prod', linkNoun: 'brief', onLinkList: noop, linkHint: 'From Brief Maker, in Assets › From Napkin' }))
  assert.equal(prod.link!.hint, 'From Brief Maker, in Assets › From Napkin')
  assert.equal(prod.link!.disabled, false)
  const locked = portalsOf(input({ tool: 'prod', linkNoun: 'brief', onLinkList: noop, linkHint: 'elsewhere', linkLocked: 'Locked: nothing can be linked in now.' }))
  assert.equal(locked.link!.hint, 'Locked: nothing can be linked in now.')
  assert.equal(locked.link!.disabled, true)
})

test('a tool outside the shell (Production) reads Made from and Made into from the host\'s own answers', async () => {
  const { sourceOf, relatedOf } = await import('../src/frame/lineage.ts')
  assert.equal(sourceOf(null), null)
  assert.equal(sourceOf({ upstream: [{ document_id: 'x', direct: false, in_store: true, status: 'current' }] }), null, 'only the direct parent')
  const src = sourceOf({ upstream: [
    { document_id: 'far', direct: false, in_store: true, title: 'The brief', status: 'current' },
    { document_id: 't1', direct: true, in_store: true, title: 'Copperell Refill · Territories', app_id: 'ie.napkin.territories', path: 'ie-napkin-territories-1', locked: true, status: 'changed', decisions_since: 2 },
  ] })
  assert.deepEqual(src, { title: 'Copperell Refill · Territories', path: 'ie-napkin-territories-1', appId: 'ie.napkin.territories', changed: true, decisionsSince: 2, locked: true })
  const rel = relatedOf({
    upstream: [{ document_id: 'b1', title: 'The brief', app_id: 'ie.napkin.brief-maker', how: 'linked', status: 'changed', taken: 2 }, { document_id: 't1', how: 'made_from' }],
    downstream: [{ document_id: 'd1', title: 'Refill deck', app_id: 'ie.napkin.deck-maker', path: 'ie-napkin-deck-maker-1', how: 'made_into' }, { document_id: 'k1', how: 'linked_in' }],
  })
  assert.deepEqual(rel.madeInto, [{ id: 'd1', title: 'Refill deck', path: 'ie-napkin-deck-maker-1', appId: 'ie.napkin.deck-maker', noun: null }])
  assert.deepEqual(rel.linked.map(l => [l.id, l.dir, l.changed ?? null]), [['b1', 'in', true], ['k1', 'out', null]])
  // Portals then lists them as it does in the shell: the source first, every deck made from it below.
  const p = portalsOf(input({ tool: 'prod', source: src, madeInto: rel.madeInto, onOpen: noop }))
  assert.equal(p.madeFrom[0].title, 'Copperell Refill · Territories')
  assert.deepEqual(p.madeInto.map(r => r.title), ['Refill deck'])
})
