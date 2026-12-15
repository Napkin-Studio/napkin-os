// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What an app asks the OS bar to show (features/app-bar-actions.clan): the list
// the bar will take, and how it draws it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { BAR_LIMITS, actionsOf, barFrom, believePage, exportsOf, overflowButtons, pageWorking, statusOf } from '../src/shell/appBar.ts'
import { BarButtons, BarChips } from '../src/components/AppBarItems.tsx'

const btn = (id: string, extra = {}) => ({ kind: 'button', id, label: id, ...extra })

test('a good list comes through as it was sent', () => {
  const got = barFrom({ v: 1, items: [{ kind: 'button', id: 'go', label: 'Build', primary: true, title: 'Starts it' }, { kind: 'chip', label: '0 errors', tone: 'ok' }, { kind: 'status', label: 'Ready to lock', tone: 'ok' }] })
  assert.deepEqual(got, [
    { kind: 'button', id: 'go', label: 'Build', primary: true, disabled: false, title: 'Starts it' },
    { kind: 'chip', label: '0 errors', tone: 'ok', title: '' },
    { kind: 'status', label: 'Ready to lock', tone: 'ok', locked: false },
  ])
})

test('anything but version 1 with a list is empty', () => {
  for (const m of [null, 'x', {}, { v: 2, items: [btn('a')] }, { v: 1 }, { v: 1, items: 'a' }]) assert.deepEqual(barFrom(m), [])
})

test('a kind from the future, and a retired tab, are left out; the rest stay', () => {
  const got = barFrom({ v: 1, items: [{ kind: 'menu', id: 'm', label: 'Menu' }, { kind: 'tab', id: 't', label: 'Step', current: true }, btn('a')] })
  assert.deepEqual(got.map(i => i.kind), ['button'])
})

test('the status is the app\'s word for the state: one only, locked said, tone ok or warn or none', () => {
  const got = barFrom({ v: 1, items: [
    { kind: 'status', label: 'Locked', tone: 'ok', locked: true },
    { kind: 'status', label: 'Second', tone: 'warn' },
    { kind: 'status', label: '' },
  ] })
  assert.deepEqual(got, [{ kind: 'status', label: 'Locked', tone: 'ok', locked: true }])
  assert.deepEqual(statusOf(got), { kind: 'status', label: 'Locked', tone: 'ok', locked: true })
  assert.equal(statusOf(barFrom({ v: 1, items: [{ kind: 'status', label: 'Draft', tone: 'red' }] }))?.tone, null)
  assert.equal(statusOf([]), null)
})

test('labels and titles are text, trimmed and cut; markup is not markup', () => {
  const [b] = barFrom({ v: 1, items: [{ kind: 'button', id: 'x', label: '  <b>Hi</b>   there  '.padEnd(80, 'z'), title: 7 }] })
  assert.ok(b.kind === 'button' && b.label.length === BAR_LIMITS.label && b.label.startsWith('<b>Hi</b> there'))
  assert.equal((b as { title: string }).title, '')
  const html = renderToStaticMarkup(createElement('span', null, b.label))
  assert.ok(html.includes('&lt;b&gt;'), 'drawn as text')
})

test('an item with no label, or a button with no usable or a repeated id, is left out', () => {
  const got = barFrom({ v: 1, items: [btn('a'), btn('a'), { kind: 'button', label: 'No id' }, { kind: 'button', id: 7, label: 'Number' }, { kind: 'button', id: 'x'.repeat(80), label: 'Long' }, { kind: 'button', id: 'b', label: '' }, btn('c')] })
  assert.deepEqual(got.map(i => (i.kind === 'button' ? i.id : '')), ['a', 'c'])
})

test('a bar takes at most 10 buttons and 4 chips', () => {
  const items = [
    ...Array.from({ length: 13 }, (_, i) => btn(`b${i}`)),
    ...Array.from({ length: 9 }, (_, i) => ({ kind: 'chip', label: `c${i}` })),
  ]
  const got = barFrom({ v: 1, items })
  assert.equal(got.filter(i => i.kind === 'button').length, 10)
  assert.equal(got.filter(i => i.kind === 'chip').length, 4)
})

const draw = (bar: ReturnType<typeof barFrom>) => renderToStaticMarkup(createElement('div', null, createElement(BarChips, { bar }), createElement(BarButtons, { bar })))

test('a bar with nothing asked for draws nothing', () => {
  assert.equal(draw([]), '<div></div>')
  assert.deepEqual(overflowButtons([]), [])
})

test('buttons and chips are drawn: two buttons shown, the rest for More', () => {
  const bar = barFrom({ v: 1, items: [
    { kind: 'button', id: 'one', label: 'One', primary: true }, { kind: 'button', id: 'two', label: 'Two' },
    { kind: 'button', id: 'three', label: 'Three' }, { kind: 'button', id: 'four', label: 'Four', disabled: true },
    { kind: 'chip', label: '2 to supply', tone: 'warn' },
  ] })
  const html = draw(bar)
  assert.ok(html.includes('ch-chip ch-chip-warn') && html.includes('2 to supply'))
  assert.ok(html.includes('ch-btn ch-btn-primary') && html.includes('>One</button>') && html.includes('>Two</button>'))
  assert.ok(!html.includes('>Three</button>'))
  assert.deepEqual(overflowButtons(bar).map(b => b.id), ['three'], 'a disabled button is not carried into More')
})

test('a button may carry a menu: drawn with ▾, its choices unique in the bar, carried into More when past the two', () => {
  const bar = barFrom({ v: 1, items: [
    { kind: 'button', id: 'redo', label: 'Redo', menu: [{ id: 'rewrite', label: 'Rewrite from the facts' }, { id: 'rewrite', label: 'Again' }, { id: 'extract', label: 'Read the ask again', title: 'From the start' }] },
    { kind: 'button', id: 'save', label: 'Save · PDF', primary: true, menu: [{ id: 'pdf', label: 'PDF' }, { id: 'html', label: 'HTML file' }] },
    { kind: 'button', id: 'more', label: 'More', menu: [{ id: 'clan', label: 'Napkin file (.clan)' }] },
  ] })
  const redo = bar[0] as Extract<(typeof bar)[number], { kind: 'button' }>
  assert.deepEqual(redo.menu?.map(m => m.id), ['rewrite', 'extract'], 'a repeated id is left out')
  const html = draw(bar)
  assert.ok(html.includes('aria-haspopup="menu"') && html.includes('Save · PDF<span class="ch-btn-car" aria-hidden="true"> ▾</span>'))
  assert.deepEqual(overflowButtons(bar).map(b => b.id), ['clan'])
})

// Brief Maker's finished state (owner, 2026-11-23): the sheet was on screen with Save and Draft it again, and the bar
// still said "Working · step 4/4", because the host's last-heard run record (kept up to ten minutes) said running.
test('a page that says it runs no agents is believed over the host’s stale working record', () => {
  const run = { state: 'working', label: 'Working: judge (4 of 4)' }
  const crew = { working: 'working', agent: 'judge', progress: [4, 4] as const, people: [] }
  assert.equal(pageWorking(barFrom({ v: 1, items: [{ kind: 'run', working: false }] })), false)
  assert.equal(pageWorking(barFrom({ v: 1, items: [{ kind: 'run', working: 'no' }] })), null, 'only a boolean counts')
  const done = barFrom({ v: 1, items: [{ kind: 'run', working: false }, btn('pdf')] })
  const got = believePage(done, run, crew)
  assert.equal(got.run?.state, 'idle', 'the medallion and the desk stop working')
  assert.equal(got.crew?.working, null, 'the bar drops its Working chip')
  assert.equal(got.crew?.progress, null)
  assert.deepEqual(got.crew?.people, [], 'the rest of the crew is as it was')
  // Silent, or working: the host's record stands (a redraft in place, another app).
  for (const bar of [barFrom({ v: 1, items: [btn('pdf')] }), barFrom({ v: 1, items: [{ kind: 'run', working: true }] })]) {
    assert.deepEqual(believePage(bar, run, crew), { run, crew })
  }
  assert.equal(barFrom({ v: 1, items: [{ kind: 'run', working: false }, { kind: 'run', working: true }] }).length, 1, 'one run item')
})

test('a button that changes in place says so (stays), and only a true stays counts (A7)', () => {
  const got = barFrom({ v: 1, items: [btn('pdf'), btn('redraft', { label: 'Draft it again', stays: true }), btn('x', { stays: 'yes' })] })
  assert.equal((got[1] as { stays?: boolean }).stays, true)
  assert.equal('stays' in got[0], false)
  assert.equal('stays' in got[2], false, 'a non-boolean is ignored')
  assert.equal((overflowButtons([...got, btn('a'), btn('b')] as never).find(b => b.id === 'redraft') as { stays?: boolean } | undefined)?.stays, undefined,
    'redraft is the second button, not past the two shown')
})

// The OS frame (features/os-bar-portals.clan; docs/os-frame/BUILD-PLAN.md §4): exports for Share ▾, actions for ⋯.
test('export and action items: sanitised like buttons, and sorted into Share ▾ and ⋯', () => {
  const bar = barFrom({ v: 1, items: [
    { kind: 'export', id: 'pdf', label: 'Save · PDF', primary: true, title: 'The page as it prints' },
    { kind: 'export', id: 'client', label: 'Client copy · PDF', client: true, disabled: true },
    { kind: 'export', id: 'html', label: 'Save · HTML' },
    { kind: 'export', id: 'gone', label: 'Old format', disabled: true },
    { kind: 'action', id: 'redraft', label: 'Draft it again', stays: true },
    { kind: 'action', id: 'refresh', label: 'Rewrite from the facts', group: 'Redo' },
    { kind: 'action', id: 'synth', label: 'Work out the findings again', group: 'Redo' },
    { kind: 'action', id: 'pdf', label: 'Same id twice' },
    { kind: 'export', id: 'x', label: '' },
  ] })
  assert.deepEqual(bar.map(i => ('id' in i ? i.id : i.kind)), ['pdf', 'client', 'html', 'gone', 'redraft', 'refresh', 'synth'], 'a repeated id and an empty label are left out')
  const ex = exportsOf(bar)
  assert.equal(ex.primary?.id, 'pdf')
  assert.equal(ex.client?.id, 'client', 'the client copy is found even while it waits (disabled)')
  assert.deepEqual(ex.other.map(e => e.id), ['html'], 'a disabled other format is not offered')
  const acts = actionsOf(bar)
  assert.deepEqual(acts.map(g => [g.group, g.items.map(a => a.id)]), [['', ['redraft']], ['Redo', ['refresh', 'synth']]], 'ungrouped first, then each group')
  assert.equal(acts[0].items[0].stays, true)
  // Caps: eight of each.
  const many = barFrom({ v: 1, items: Array.from({ length: 10 }, (_, i) => ({ kind: 'action', id: `a${i}`, label: `A ${i}` })) })
  assert.equal(many.length, 8)
})

test('an older app\'s buttons still work: ⋯ shows them, menus flattened under the button\'s name, a disabled one left out', () => {
  const bar = barFrom({ v: 1, items: [
    { kind: 'button', id: 'save', label: 'Save · PDF', primary: true, menu: [{ id: 'export', label: 'PDF' }, { id: 'export-html', label: 'HTML file' }] },
    { kind: 'button', id: 'unlock', label: 'Unlock' },
    { kind: 'button', id: 'off', label: 'Not now', disabled: true },
  ] })
  assert.deepEqual(actionsOf(bar).map(g => [g.group, g.items.map(a => a.id)]), [['', ['unlock']], ['Save · PDF', ['export', 'export-html']]],
    'nothing an older app sends is lost, and a menu button\'s own id (which no app handles) is never posted')
})
