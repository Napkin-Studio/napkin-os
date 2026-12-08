// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Person handoff's screens, rendered from data with no host (04-handoff-design.md §3):
// the banner "Assigned to Keith" with Reassign, Recall and the per-person status with
// links to copies; Done for an assignee only; the Assign dialog (several people, each
// role label grey beside the name, a note); the desk's Assigned to me under Pick up
// where you left off; Portals' second action per Make row; the People page's role.
// Placeholder names.

import './domFakes.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { LibraryItem } from '../src/host/types.ts'
import { HandoffBanner } from '../src/shell/handoff/HandoffBanner.tsx'
import { AssignDialog } from '../src/shell/handoff/AssignDialog.tsx'
import type { Handoff, Roster } from '../src/shell/handoff/model.ts'
import { Desk } from '../src/shell/nui/Desk.tsx'
import type { LandingData } from '../src/shell/landing/store.ts'
import { PortalsPanel } from '../src/frame/Portals.tsx'
import { portalsOf } from '../src/frame/portalsModel.ts'
import PeoplePage from '../src/shell/people/PeoplePage.tsx'

const noop = () => {}
const NOW = new Date('2026-12-09T10:00:00Z')
const roster: Roster = {
  roster: true, me: 'sam@wk',
  people: [
    { id: 'sam@wk', name: 'Sam Byrne', role: 'Lead' },
    { id: 'keith@wk', name: 'Keith Doyle', role: 'Creative' },
    { id: 'aoife@wk', name: 'Aoife Walsh', role: null },
  ],
}
const handoff: Handoff = {
  v: 1, enforce: 'none', state: 'assigned', by: 'human:sam@wk', at: '2026-12-07T10:00:00Z', note: 'Deck for Friday.',
  assignees: [
    { who: 'human:keith@wk', state: 'opened', opened_at: '2026-12-08T10:00:00Z', copies: [] },
    { who: 'human:aoife@wk', state: 'copy_made', opened_at: '2026-12-08T10:00:00Z', copies: [{ doc: 'doc-copy', at: '2026-12-08T11:00:00Z' }] },
  ],
}
const banner = (over: Partial<Parameters<typeof HandoffBanner>[0]> = {}) => renderToStaticMarkup(createElement(HandoffBanner, {
  handoff, copies: { 'doc-copy': 'Lúnasa deck' }, roster, me: 'sam@wk', now: NOW,
  onReassign: noop, onRecall: noop, onDone: noop, onOpenDocument: noop, ...over,
}))

test('the banner: Assigned to Keith and Aoife · by Sam, Reassign and Recall for anyone, no Done for the sender', () => {
  const html = banner()
  assert.match(html, /data-testid="handoff-text">Assigned to Keith and Aoife</)
  assert.match(html, /by Sam · 2 days ago/)
  assert.match(html, /Deck for Friday\./)
  assert.match(html, /data-testid="handoff-reassign"/)
  assert.match(html, /data-testid="handoff-recall"/)
  assert.doesNotMatch(html, /data-testid="handoff-done"/)
  assert.match(banner({ me: 'keith@wk' }), /data-testid="handoff-done"/, 'keith, who has not finished, may say Done')
  assert.doesNotMatch(banner({ me: 'aoife@wk' }), /data-testid="handoff-done"/, 'aoife made her copy')
})

test('the status panel: each person, a link to each copy, and Recall', () => {
  const html = banner({ statusOpen: true })
  assert.match(html, /data-testid="handoff-status"/)
  assert.match(html, /<b>Keith<\/b>: opened/)
  assert.match(html, /<b>Aoife<\/b>: copy made/)
  assert.match(html, /Lúnasa deck →/)
  assert.match(html, /Anyone can recall; copies already made stay\./)
})

test('no banner after a recall, nor on a document never assigned; an error still shows', () => {
  assert.equal(banner({ handoff: { ...handoff, state: 'recalled' } }), '')
  assert.equal(banner({ handoff: null }), '')
  assert.match(banner({ handoff: null, error: 'You are offline.' }), /data-testid="handoff-error"/)
})

test('the Assign dialog: several people to tick, each role label beside the name, a note, and Assign', () => {
  const html = renderToStaticMarkup(createElement(AssignDialog, {
    mode: { kind: 'assign' }, roster, initial: ['keith@wk'], onSubmit: noop, onClose: noop,
  }))
  assert.match(html, /Assign this document/)
  assert.equal((html.match(/data-testid="assign-person"/g) ?? []).length, 3)
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 3, 'several people can be chosen')
  assert.match(html, /Keith Doyle<\/span><span class="ho-role" data-testid="assign-role">Creative<\/span>/)
  assert.match(html, /Sam Byrne<small> \(you\)<\/small>/)
  assert.match(html, /<textarea/)
  assert.match(html, /data-testid="assign-submit">Assign</)
  const spin = renderToStaticMarkup(createElement(AssignDialog, {
    mode: { kind: 'spinoff', appId: 'ie.napkin.deck-maker', tool: 'Deck' }, roster, onSubmit: noop, onClose: noop,
  }))
  assert.match(spin, /Spin off and assign/)
  assert.match(spin, /disabled=""[^>]*data-testid="assign-submit">Make the Deck and assign/, 'nobody chosen yet: not yet')
})

const item = (path: string, over: Partial<LibraryItem> = {}): LibraryItem => ({
  path, app_id: 'ie.napkin.brief-maker', title: `Work ${path}`, updated_at: '2026-12-09T09:00:00Z',
  client: { id: 'cli_00000001', name: 'Client A' }, state: { needs_you: 0, locked: false }, run: null, ...over,
})
const desk = (items: LibraryItem[]) => {
  const data: LandingData = {
    clients: [{ id: 'cli_00000001', name: 'Client A', initials: 'CA', material: 'pearl', owner: 'human:t', created_at: '2025-03-01T00:00:00Z' }],
    items, unassigned: 0, person: { actor: 'human:keith@wk', id: 'keith@wk', name: 'Keith' }, apps: [],
  }
  return renderToStaticMarkup(createElement(Desk, {
    data, facts: {}, live: new Set(['brief']), first: 'Keith', onAdd: async () => null, onOpenClient: noop, onOpenTool: noop,
    onSoon: noop, onOpenDocument: noop, onSay: noop,
  }))
}

test('the desk: Assigned to me sits under Pick up where you left off, and only when something is', () => {
  const assigned = item('doc-a', { title: 'Lúnasa brief', handoff: { state: 'assigned', to: ['human:keith@wk'], assignees: [{ who: 'human:keith@wk', state: 'pending' }], by: 'human:sam@wk', at: '2026-12-09T09:00:00Z' } })
  const html = desk([assigned, item('doc-b')])
  const pick = html.indexOf('Pick up where you left off')
  const mine = html.indexOf('Assigned to me')
  const worth = html.indexOf('Worth a look')
  assert.ok(pick > 0 && mine > pick && worth > mine, 'under Pick up, before Worth a look')
  assert.match(html, /data-testid="assigned-row"[^]*Lúnasa brief[^]*Client A · from Sam/)
  assert.doesNotMatch(desk([item('doc-b')]), /Assigned to me/)
})

test('Portals: Make rows offer Spin off and assign beside New', () => {
  const p = portalsOf({
    tool: 'brief', locked: false, targets: [{ appId: 'ie.napkin.deck-maker', name: 'Deck Maker' }],
    onMake: noop, onMakeAssign: noop, onHistory: noop,
  })
  const html = renderToStaticMarkup(createElement(PortalsPanel, { portals: p, close: noop }))
  assert.match(html, />New<\/button>/)
  assert.match(html, /data-testid="portals-make-assign"[^>]*>Spin off and assign</)
})

test('the People page shows a role label, and a Role action beside Rename', () => {
  const html = renderToStaticMarkup(createElement(PeoplePage, {
    user: 'engineer@napkin', onClose: noop,
    initial: {
      people: [
        { id: 'engineer@napkin', name: 'Shrey', agency: 'napkin', admin: true, added_by: 'roster', added_at: '2026-10-05T09:00:00Z' },
        { id: 'keith@wk', name: 'Keith Doyle', agency: 'wk', admin: false, added_by: 'roster', added_at: '2026-10-05T09:00:00Z', role: 'Creative' },
      ],
      agencies: [],
    },
  }))
  assert.match(html, /data-testid="role-keith@wk"><br\/>Creative</)
  assert.match(html, /aria-label="Role for keith@wk"[^>]*>Role</)
})
