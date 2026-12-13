// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Opening a document (features/doc-open-speed.clan): the loading sign stays
// over the frame until its page has loaded (or a safety timeout), only on the
// first load of each open; the side reads (links, related, Continue in,
// decisions, upstream, edit mode, the desk's reads) wait for that load, and the
// menus show their empty state meanwhile, never an error.

import './domFakes.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { FRAME_SAFETY_MS, FrameGate, type GateClock } from '../src/shell/frameGate.ts'
import { readLinks, readSpinoffTargets, readUpstream } from '../src/components/sideReads.ts'
import { portalsInput, type DocBar } from '../src/components/barMenus.ts'
import { portalsOf } from '../src/frame/portalsModel.ts'
import { LogoSpinnerVeil } from '../src/brand/LogoSpinner.tsx'
import { DecisionsDrawer } from '../src/shell/nui/DecisionsDrawer.tsx'

/** A clock the test moves by hand. */
function fakeClock() {
  let now = 0
  let timers: { at: number; fn: () => void; id: number; ms: number }[] = []
  let next = 1
  const clock: GateClock = {
    set: (fn, ms) => { const id = next++; timers.push({ at: now + ms, fn, id, ms }); return id },
    clear: id => { timers = timers.filter(t => t.id !== id) },
  }
  const advance = (ms: number) => {
    now += ms
    for (const t of timers.filter(t => t.at <= now)) { timers = timers.filter(x => x !== t); t.fn() }
  }
  return { clock, advance, pending: () => timers.length, lastMs: () => timers.at(-1)?.ms }
}

// ── the sign over the frame ─────────────────────────────────────────────────

test('the sign stays over the frame until its page has loaded', () => {
  const c = fakeClock()
  const gate = new FrameGate(c.clock)
  let heard = 0
  gate.subscribe(() => { heard++ })
  assert.equal(gate.isReady('doc-a'), false, 'nothing tracked yet: the first render waits')
  gate.track('doc-a')
  assert.equal(gate.isReady('doc-a'), false)
  c.advance(FRAME_SAFETY_MS - 1)
  assert.equal(gate.isReady('doc-a'), false, 'still waiting just before the safety timeout')
  gate.loaded('doc-a')
  assert.equal(gate.isReady('doc-a'), true, 'the load lets it go')
  assert.equal(c.pending(), 0, 'and the safety timer is cleared')
  assert.ok(heard >= 2, 'React hears both changes')
})

test('a page that never says it loaded is let go after the safety timeout (6 s)', () => {
  const c = fakeClock()
  const gate = new FrameGate(c.clock)
  gate.track('doc-a')
  assert.equal(FRAME_SAFETY_MS, 6000)
  assert.equal(c.lastMs(), 6000)
  c.advance(6000)
  assert.equal(gate.isReady('doc-a'), true)
})

test('a reload inside an open document shows no sign: only the first load of each open counts', () => {
  const c = fakeClock()
  const gate = new FrameGate(c.clock)
  gate.track('doc-a')
  gate.loaded('doc-a')
  // The page reloads (a new version), or the same document is opened again from its card.
  gate.track('doc-a')
  assert.equal(gate.isReady('doc-a'), true)
  assert.equal(c.pending(), 0, 'no new wait starts')
  gate.loaded('doc-a')
  assert.equal(gate.isReady('doc-a'), true)
})

test('another document in the same view (a spin-off) waits for its own page', () => {
  const c = fakeClock()
  const gate = new FrameGate(c.clock)
  gate.track('doc-a')
  gate.loaded('doc-a')
  gate.track('doc-b')
  assert.equal(gate.isReady('doc-b'), false)
  assert.equal(gate.isReady('doc-a'), false, 'the old document no longer counts')
  gate.loaded('doc-a')
  assert.equal(gate.isReady('doc-b'), false, 'a late load of the old page does not open the new one')
  gate.loaded('doc-b')
  assert.equal(gate.isReady('doc-b'), true)
})

test('a page that loaded before the shell tracked it is not waited for again; one with no page is not waited for at all', () => {
  const c = fakeClock()
  const gate = new FrameGate(c.clock)
  gate.loaded('doc-a')
  gate.track('doc-a')
  assert.equal(gate.isReady('doc-a'), true)
  gate.track('doc-b', false)
  assert.equal(gate.isReady('doc-b'), true)
  assert.equal(c.pending(), 0)
})

test('leaving the document stops its timer', () => {
  const c = fakeClock()
  const gate = new FrameGate(c.clock)
  gate.track('doc-a')
  gate.dispose()
  assert.equal(c.pending(), 0)
  assert.equal(gate.isReady('doc-a'), false)
  // StrictMode mounts twice: tracking again after dispose starts a fresh wait.
  gate.track('doc-a')
  assert.equal(c.pending(), 1)
})

test('the sign names the document, is announced politely and holds nothing focusable', () => {
  const html = renderToStaticMarkup(createElement(LogoSpinnerVeil, { label: 'Opening Spring brief…' }))
  assert.match(html, /Opening Spring brief…/)
  assert.match(html, /role="status"/)
  assert.match(html, /aria-live="polite"/)
  assert.doesNotMatch(html, /tabindex|<button|<a |<input|aria-modal/)
})

// ── the side reads wait ─────────────────────────────────────────────────────

function countingHost() {
  const asked: string[] = []
  const h = {
    spinoffTargets: async () => { asked.push('spinoff-targets'); return [{ app_id: 'ie.napkin.deck-maker', name: 'Deck Maker' }] },
    upstream: async () => { asked.push('upstream'); return { upstream: [] } as never },
    attachTargets: async () => { asked.push('attach-targets'); return [] },
    related: async () => { asked.push('related'); return { document_id: 'x', upstream: [], downstream: [] } as never },
  }
  return { h, asked }
}

test('the side reads do not start before the page has loaded', async () => {
  const { h, asked } = countingHost()
  const got: unknown[] = []
  assert.equal(readSpinoffTargets(h, false, t => got.push(t)), undefined)
  assert.equal(readUpstream(h, false, v => got.push(v)), undefined)
  assert.equal(readLinks(h, false, (t, r) => got.push([t, r])), undefined)
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(asked, [])
  assert.deepEqual(got, [])
})

test('the side reads start once the page has loaded, and a late answer after the document changed is dropped', async () => {
  const { h, asked } = countingHost()
  const got: unknown[] = []
  readSpinoffTargets(h, true, t => got.push(t))
  readUpstream(h, true, v => got.push(v))
  readLinks(h, true, (t, r) => got.push([t, r]))
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(asked.sort(), ['attach-targets', 'related', 'spinoff-targets', 'upstream'])
  assert.equal(got.length, 3)
  const late: unknown[] = []
  const stop = readSpinoffTargets(h, true, t => late.push(t))
  stop?.()
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(late, [])
})

test('a host that cannot answer gives the menus nothing, never an error', async () => {
  const no = () => Promise.reject(new Error('down'))
  const got: unknown[] = []
  readSpinoffTargets({ spinoffTargets: no }, true, t => got.push(t))
  readUpstream({ upstream: no }, true, v => got.push(v))
  readLinks({ attachTargets: no, related: no }, true, (t, r) => got.push([t, r]))
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(got, [[], null, [null, null]])
})

// ── the menus before the data ───────────────────────────────────────────────

test('before the reads, Portals shows its empty state and the Decisions drawer says it is reading', () => {
  // The DocBar AppHost builds while the page is still coming in: nothing read yet.
  const doc = {
    title: 'Spring brief', toolKey: 'brief', targets: [], linkTargets: [], linked: [], madeInto: [], madeFrom: null,
    onSpinoff: () => {}, onLineage: () => {}, locked: false, bar: [],
  } as unknown as DocBar
  const p = portalsOf(portalsInput(doc))
  assert.equal(p.label, 'Portals')
  assert.equal(p.tone, 'rest')
  assert.equal(p.link, null)
  assert.deepEqual(p.make, [])
  assert.match(p.empty ?? '', /^Nothing is linked to this brief yet\.$/)

  const html = renderToStaticMarkup(createElement(DecisionsDrawer, {
    title: 'Spring brief', view: 'graph', onView: () => {}, onClose: () => {},
    groups: [{ key: 'doc-a', title: 'Spring brief', noun: 'brief', calls: [], open: () => {} }],
    focus: { title: 'Spring brief', noun: 'brief', view: null, error: null, related: null, onShow: () => {}, onOpenPath: () => {} },
  } as never))
  assert.match(html, /dp-loading/)
  assert.doesNotMatch(html, /could not be read|role="alert"/)
})

// ── the wiring (no DOM here: the shell's own source says what it passes) ────

const src = (rel: string) => readFileSync(rel, 'utf8')

test('AppHost holds every side read on the gate and keeps the sign up until the page is in', () => {
  const host = src('src/shell/AppHost.tsx')
  assert.match(host, /const \[gate\] = useState\(\(\) => new FrameGate\(\)\)/)
  assert.match(host, /useEffect\(\(\) => \{ gate\.track\(docPath, hasPage\) \}, \[gate, docPath, hasPage\]\)/)
  assert.match(host, /useEffect\(\(\) => \(\) => gate\.dispose\(\), \[gate\]\)/)
  assert.match(host, /const frameReady = !hasPage \|\| pageIn/)
  assert.match(host, /useDecisions\(docPath, frameReady\)/)
  assert.match(host, /useSpinoffTargets\(docPath, frameReady\)/)
  // features/portals-update-feedback.clan: no error callback (refusals go to the Portals row); the gate is the fourth argument.
  assert.match(host, /useMadeFrom\(docPath, changed, stamp, frameReady\)/)
  // features/catalog-push: a targets stamp may follow.
  assert.match(host, /useLinks\(docPath, changed, stamp, frameReady(, `[^`]*`)?\)/)
  assert.match(host, /held=\{!frameReady\}\s*onLoaded=\{onFrameLoaded\}/)
  assert.match(host, /\{!frameReady && <LogoSpinnerVeil label=\{`Opening \$\{barTitle\}…`\} \/>\}/)
})

test('the hooks read nothing while held', () => {
  const ci = src('src/components/ContinueIn.tsx')
  assert.match(ci, /useEffect\(\(\) => readSpinoffTargets\(host, enabled, [^)]*\)\), \[docPath, enabled\]\)/)
  assert.match(ci, /readUpstream\(host, enabled,[\s\S]*?\[docPath, tick, stamp, enabled, settle\]\)/)
  assert.match(ci, /readLinks\(host, enabled,[\s\S]*?\[docPath, tick, stamp, enabled, targetsStamp, settle\]\)/)
  const dec = src('src/shell/decisions/useDecisions.ts')
  assert.match(dec, /useEffect\(\(\) => \{ if \(enabled\) reload\(\) \}, \[reload, enabled\]\)/)
  assert.match(dec, /if \(on\.current && isFor\(p, docPath\)\) reload\(\)/)
})

test('the frame says when its page is in, never for an empty srcdoc frame, and edit mode reaches the host after it', () => {
  const rt = src('src/shell/AppRuntime.tsx')
  assert.match(rt, /if \(host\.frameLoad === 'srcdoc' && !srcDoc\) return\s*\/\/[^\n]*\n\s*onLoaded\?\.\(\)\s*window\.dispatchEvent\(new Event\(DOC_LOADED\)\)/)
  assert.match(rt, /if \(heldRef\.current\) hostOwed\.current = true\s*else host\.setEditMode\(editMode\)/)
  assert.match(rt, /if \(held \|\| !hostOwed\.current\) return\s*hostOwed\.current = false\s*host\.setEditMode\(editModeRef\.current\)/)
})

test('the desk waits while a document opens or a link may name one, and its drawer waits with it', () => {
  const app = src('src/App.tsx')
  assert.match(app, /const deskMayRead = !launchPending && !loading && \(!openDocPath \|\| docIn === openDocPath\)/)
  assert.match(app, /\.catch\(\(\) => \{\}\)\.finally\(\(\) => setLaunchPending\(false\)\)/)
  assert.match(app, /mayRead=\{deskMayRead\}/)
  const drawer = src('src/shell/nui/DeskDrawer.tsx')
  assert.match(drawer, /if \(!mayRead \|\| !focusPath \|\| typeof host\.docOps !== 'function'\) return/)
  assert.match(drawer, /\}, \[focusPath, stamp, mayRead\]\)/)
})
