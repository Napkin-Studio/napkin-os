// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The one OS bar (features/new-ui-shell.clan): every action the old bar and
// its More ▾ menu held keeps a visible home in the new bar or its slot menus,
// in each state of the shell: the desk, a document, a document in edit mode,
// a locked one (client review offered), client review itself, and the device.
// Owner rule: no feature that exists today may be removed or hidden, except
// what the owner removes by name (2026-11-11: All tools, Your agents, Install
// the app, Change password and Flat circles are gone; the agency pill goes to
// the desk; the account menu is on the avatar).

import './domFakes.ts'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import Toolbar, { AgencyPill, DocLine, LinkPicker } from '../src/components/Toolbar.tsx'
import { PortalsPanel } from '../src/frame/Portals.tsx'
import { portalsOf, RUNNING_WARNING } from '../src/frame/portalsModel.ts'
import { accountItems, deskItems, docMenuItems, linkList, linksOf, linksRead, madeFromOf, moreItems, portalsInput, pressPortals, shareItems, type DocBar } from '../src/components/barMenus.ts'
import { __test as dogfood } from '../src/dogfood/recorder.ts'
import { betaNoticeOpen, betaNoticeOpener, closeBetaNotice } from '../src/dogfood/notice.ts'
import { barFrom } from '../src/shell/appBar.ts'
import { PRODUCTION_APP_ID, productionDocUrl } from '../src/shell/landing/tools.ts'

const noop = () => {}
const doc = (over: Partial<DocBar> = {}): DocBar => ({
  title: 'Spring brief', tool: { name: 'Brief' }, toolKey: 'brief',
  onOpenFile: noop, onToggleSidebar: noop, sidebarOpen: false, onLineage: noop, onSave: noop,
  onKeepOffline: noop, onExport: noop, targets: [{ app_id: 'ie.napkin.deck-maker', name: 'Deck Maker', version: '1' }],
  onSpinoff: noop, onToggleEdit: noop, saved: createElement('span', { className: 'ch-saved' }, 'Saved'), ...over,
})
const bar = (props: Partial<Parameters<typeof Toolbar>[0]> = {}) => renderToStaticMarkup(createElement(Toolbar, {
  agency: 'Studio A', onAgency: noop, onHome: noop, needs: 0, onDecisions: noop, ...props,
}))
const labels = (items: { label: string }[]) => items.map(i => i.label)
// The bottom line (os-bar-portals): the plate, the state, the saved line, the chips, the agents at work, Decisions.
const line = (d: DocBar, needs = 0, extra: Partial<Parameters<typeof DocLine>[0]> = {}) => renderToStaticMarkup(createElement(DocLine, { doc: d, needs, onDecisions: noop, ...extra }))
// Portals as the bar builds it (it replaced the lineage chips, the linked chip and Continue in ▾; os-bar-portals).
const portals = (d: DocBar, openLinkList?: () => void) => portalsOf(portalsInput(d, openLinkList))
const panel = (d: DocBar, openLinkList?: () => void) => renderToStaticMarkup(createElement(PortalsPanel, { portals: portals(d, openLinkList), close: noop }))

const sam = { name: 'Sam Agent', initials: 'SA', line: 'Studio A', onOffline: noop, offlineCount: 2 }

test('the desk: medallion, the agency pill back to the desk, the client chip, your avatar (the theme in its menu), Decisions with the count', () => {
  dogfood({ on: true, consented: false })
  const html = bar({
    needs: 3, user: 'sam@studio-a', onSignOut: noop, account: sam,
    client: { name: 'Client A', mono: 'CA', look: { cl: '#DA291C', ink: '#FFC72C' }, switcher: [{ id: 'cli_1', name: 'Client A' }], onSwitch: noop },
    tools: createElement('button', { className: 'ch-btn' }, 'Offline'),
  })
  dogfood({ on: false, consented: false })
  assert.match(html, /data-where="desk"/)
  assert.match(html, /data-testid="medallion"/)
  assert.match(html, /<button type="button" class="name-pill pill-accent" id="header-name-pill" title="Studio A: back to the desk" aria-label="Back to the desk" data-testid="agency-pill">.*Studio A.*Napkin Studio/, 'the pill is a button back to the desk')
  assert.doesNotMatch(html, /id="header-name-pill"[^>]*aria-haspopup/, 'no menu opens from the agency pill')
  // Your avatar, before Decisions: a menu button with your initials. The theme is in its menu now (os-bar-portals).
  assert.match(html, /<button type="button" class="tb-me" id="tb-me" aria-haspopup="menu" aria-expanded="false" aria-label="Sam Agent: your account"[^>]*data-testid="account-button"><i class="cw" aria-hidden="true">SA<\/i><\/button>/)
  assert.ok(html.indexOf('id="tb-me"') < html.indexOf('id="tb-decisions-btn"'), 'before Decisions')
  assert.doesNotMatch(html, /Flat circles|flat-circles/, 'no Flat circles toggle')
  assert.match(html, /data-testid="client-chip"[^>]*>.*Client A/, 'on a client page: the chip, a switcher')
  assert.match(html, /id="p33-cswitch"[^>]*title="Switch client"/)
  assert.match(html, />Offline</, 'a caller\'s own tools still have a place')
  assert.doesNotMatch(html, /tb-beta|>Beta</, 'no Beta chip in the bar (owner, 2026-11-13)')
  assert.doesNotMatch(html, /id="tb-theme"/, 'no round theme button beside an avatar: the theme is the avatar menu\'s')
  assert.match(bar({ needs: 0 }), /id="tb-theme"[^>]*aria-label="Switch to (light|dark) mode"/, 'with no avatar (no accounts) the theme keeps its round button')
  // The avatar's menu is the Production Tool's (owner 2026-12-04): who you are, then Theme as Light · Dark · System
  // (its own row, not a menu item; topbarFit clicks it), then the items.
  const tsrc = readFileSync('src/components/Toolbar.tsx', 'utf8')
  assert.match(tsrc, /<div className="pp-me" data-testid="account-me">[\s\S]*?<hr \/>\s*<ThemeChoices \/>\s*\{acct\.length > 0 && <hr \/>\}\s*<Rows items=\{acct\}/, 'header, Theme, then the items')
  assert.match(tsrc, /\{ id: 'light', label: 'Light' \}, \{ id: 'dark', label: 'Dark' \}, \{ id: 'system', label: 'System' \}/)
  assert.match(html, /aria-label="Decisions: 3 need your call"/)
  assert.match(html, /data-testid="needs-count">3</)
  assert.doesNotMatch(html, />More </, 'no More ▾ on the desk: its actions are in the account and desk menus')
  // The avatar's menu (owner, 2026-11-11): who you are (its header), Offline copies with its count, Sign out last.
  const items = accountItems(sam, 'sam@studio-a', noop)
  assert.deepEqual(labels(items), ['Offline copies', 'Sign out'])
  assert.match(items[0].hint ?? '', /^2 on this device · /, 'Offline copies keeps its count line')
  assert.ok(items[1].apart, 'Sign out sits apart, last')
  for (const gone of ['All tools', 'Your agents', 'Install the app', 'Change password', 'Flat circles']) {
    assert.ok(!labels(items).includes(gone), `no ${gone}`)
  }
  assert.deepEqual(labels(accountItems({ ...sam, onOffline: undefined }, 'sam@studio-a', noop)), ['Sign out'])
  assert.deepEqual(labels(accountItems(undefined, null, noop)), [], 'no accounts, no Sign out')
  assert.deepEqual(labels(deskItems('sam@studio-a', noop)), ['Sign out'])
  assert.deepEqual(deskItems(null, noop), [], 'no accounts, no Sign out')
  // Open… (a .clan from this computer) sits in the desk's More too (open question answered 9 Nov 2026).
  assert.deepEqual(labels(deskItems('sam@studio-a', noop, noop)), ['Open…', 'Sign out'])
  assert.deepEqual(labels(deskItems(null, noop, noop)), ['Open…'])
  assert.doesNotMatch(html, /data-attention/, 'the desk never lights the medallion')
})

test('no client, no rule after the pill: nothing stands for a missing chip (owner, 2026-11-12)', () => {
  assert.doesNotMatch(bar(), /tb-vsep/)
  const withClient = bar({ client: { name: 'Client A', mono: 'CA', look: { cl: '#123456', ink: '#ffffff' } } as never })
  assert.match(withClient, /tb-vsep/)
})

test('the agency pill takes you to the desk; the avatar menu is a proper menu button', () => {
  let went = 0
  const pill = AgencyPill({ agency: 'Studio A', onDesk: () => { went++ } })
  ;(pill.props as { onClick: () => void }).onClick()
  assert.equal(went, 1, 'a click on the pill goes to the desk')
  // The bar hands the pill the desk route (onAgency), and the medallion too; App.tsx gives both the agency level.
  const src = readFileSync('src/components/Toolbar.tsx', 'utf8')
  assert.match(src, /<AgencyPill agency=\{agency\} logo=\{agencyLogo\} onDesk=\{onAgency \?\? onHome\} \/>/)
  const app = readFileSync('src/App.tsx', 'utf8')
  assert.match(app, /onHome=\{\(\) => leaveTo\(\{ level: 'agency' \}\)\}/, 'in a document the medallion goes to the desk')
  assert.match(app, /onAgency=\{\(\) => leaveTo\(\{ level: 'agency' \}\)\}/, 'in a document the pill goes to the desk')
  assert.match(app, /onAgency=\{toAgency\}\s+onHome=\{toAgency\}/, 'on the desk and client page both go to the desk')
  // The menu opens under the avatar, right-aligned; Escape closes it and gives focus back (Pop + popKit).
  assert.match(src, /<Pop anchor=\{pop\.open\.anchor\} align="right" onClose=\{pop\.close\} label="Your account" testid="account-menu">/)
  assert.match(readFileSync('src/shell/nui/popKit.ts', 'utf8'), /case 'Escape': e\.preventDefault\(\); e\.stopPropagation\(\); close\(\)/)
  assert.match(readFileSync('src/shell/nui/Pop.tsx', 'utf8'), /onListKey\(e, ref\.current, \(\) => onClose\(true\)\)/, 'Escape refocuses the button')
  // No account (no accounts on this server): no avatar.
  assert.doesNotMatch(bar({}), /tb-me/)
})

test('in a document the avatar is you; the crew beside it is everyone else', () => {
  const crew = { people: [{ name: 'Sam', initials: 'SA', you: true }, { name: 'Ana', initials: 'AN' }] }
  const html = bar({ account: sam, user: 'sam', onSignOut: noop, doc: doc({ crew }) })
  assert.match(html, /data-testid="account-button"/)
  assert.match(html, /data-testid="crew"[^>]*>(<i[^>]*>AN<\/i>)<\/span>/, 'the crew shows the others only')
  assert.doesNotMatch(bar({ account: sam, doc: doc({ crew: { people: [crew.people[0]] } }) }), /data-testid="crew"/, 'alone: just the avatar')
  assert.match(bar({ doc: doc({ crew }) }), /data-testid="crew"[^>]*>(<i[^>]*>SA<\/i>)(<i[^>]*>AN<\/i>)/, 'no account: the crew as before')
})

test('the removed pieces are gone from the shell: All tools, Your agents, Install, Change password, Flat circles, 3D circles', () => {
  for (const f of ['src/shell/nui/AccountModals.tsx', 'src/shell/agents/AgentGallery.tsx', 'src/orbs', 'src/shell/landing/useOrb.ts', 'src/shell/nui/use3D.ts']) {
    assert.ok(!existsSync(f), `${f} is gone`)
  }
  const app = readFileSync('src/App.tsx', 'utf8')
  for (const gone of ['AllToolsModal', 'CrewModal', 'onAllTools', 'onCrew', 'setFlatPref', 'napkin.circles.flat', 'useCanGL', 'allTools']) {
    assert.ok(!app.includes(gone), `App.tsx has no ${gone}`)
  }
  const desk = readFileSync('src/shell/nui/Desk.tsx', 'utf8')
  assert.doesNotMatch(desk, /orbs|use3D|installPressGate|<Circle /, 'the desk draws flat discs only')
})

test('a document: its tool icon and name with saved · valid under it, Portals and Share; the chips are on the bar; no state pill', () => {
  const items = barFrom({ v: 1, items: [
    { kind: 'button', id: 'a', label: 'Build', primary: true }, { kind: 'button', id: 'b', label: 'Check' }, { kind: 'button', id: 'c', label: 'Rerun' },
    { kind: 'chip', label: '0 errors', tone: 'ok' },
  ] })
  const html = bar({
    needs: 2, attention: true, decisionsOpen: true,
    doc: doc({ bar: items, isTemplate: true, trusted: true, validation: 'bad header', state: { label: 'Draft', tone: null, locked: false } }),
  })
  for (const want of ['class="tba-name tba-brief"', '>Spring brief<', 'data-testid="portals"', '>Portals</button>', 'data-testid="share"', '>Share <span', 'data-testid="doc-more"']) {
    assert.ok(html.includes(want), `bar shows ${want}`)
  }
  // The saved line, the file's own word and the tool's chips are the bottom line's now (os-bar-portals).
  const below = line(doc({ bar: items, isTemplate: true, trusted: true, validation: 'bad header', state: { label: 'Draft', tone: null, locked: false } }), 2)
  for (const want of ['>Saved<', '>Template<', '>Signed by Napkin<', 'Something’s wrong with this file', 'title="bad header"', '>0 errors<', '<b>Draft</b>']) {
    assert.ok(below.includes(want), `the bottom line shows ${want}`)
    assert.ok(!html.includes(want), `the top bar no longer shows ${want}`)
  }
  assert.match(below, /data-testid="plate" data-tool="brief"/, 'the plate names the tool')
  assert.ok(!html.includes('>Build<') && !html.includes('>Check<'), 'no app buttons on the bar: they are in ⋯ (os-bar-portals)')
  assert.ok(!html.includes('Continue in'), 'Continue in is gone: Portals took its place')
  assert.ok(!html.includes('data-testid="state-pill"') && !html.includes('>Draft<'), 'no state pill in the bar (mock phase 26)')
  assert.doesNotMatch(html, /aria-haspopup="menu"[^>]*data-testid="doc-name"/, 'the name is not a menu: ⋯ is the document menu')
  assert.match(html, /data-testid="doc-more"[^>]*aria-haspopup="menu"/, '⋯ opens it')
  assert.match(html, /data-attention="true"/, 'the app you are in needs you: the medallion says so')
  assert.doesNotMatch(html, /data-testid="decisions"/, 'Decisions is the bottom line\'s in a document')
  assert.match(line(doc(), 2, { decisionsOpen: true }), /data-testid="decisions"[^>]*aria-expanded="true"/)
  const more = labels(moreItems(doc({ bar: items }), 'sam@studio-a', noop))
  assert.deepEqual(more, ['Rerun', 'Edit', 'Open…', 'Save as…', 'Present offline', 'Export', 'Where it came from', 'Show the file’s details', 'Sign out'])
  // ⋯ holds them now: the app's own (an older app's buttons, every one), then the document's; Sign out is the account's.
  const menu = labels(docMenuItems(doc({ bar: items, onRename: noop }), noop))
  assert.deepEqual(menu, ['Build', 'Check', 'Rerun', 'Rename', 'Open a file…', 'File details', 'Edit', 'Present offline'])
  assert.ok(!menu.some(l => l.startsWith('Portals') || l.startsWith('Continue in')), 'Portals is not in the document menu')
  // "Where it came from" opens the Decisions drawer on its Lineage tab: Portals' Full history is its home now.
  let opened = 0
  const lineageDoc = doc({ bar: items, onLineage: () => { opened++ } })
  moreItems(lineageDoc).find(i => i.label === 'Where it came from')!.run()
  portals(lineageDoc).history.run()
  assert.equal(opened, 2, 'both open the Lineage tab')
  assert.equal(portals(lineageDoc).history.label, 'Full history')
  // Start fresh keeps its home, as Portals' last row until the plate's card holds it.
  assert.equal(portals(doc({ onStartFresh: noop })).fresh?.label, 'New brief for this client', 'Start fresh, in Portals')
  const p = portals(doc())
  assert.deepEqual(p.make.map(m => m.name), ['Deck'])
  assert.match(p.make[0].hint, /A board deck from this/)
  assert.equal(p.makeTitle, 'Make from this brief')
  assert.equal(p.link, null, 'nothing to link: no Link row')
  assert.deepEqual(p.madeFrom, [], 'made from nothing: no Made from')
  assert.equal(p.empty, 'Nothing is linked to this brief yet.')
  // Ideation (ideation-board): offered from a brief or research because its maker accepts them (the host reads the
  // installed apps' manifests), in its own words.
  const idea = { app_id: 'ie.napkin.ideation', name: 'Ideation', version: '1.0.0' }
  const fromBrief = portals(doc({ targets: [idea], toolKey: 'brief' }))
  assert.deepEqual(fromBrief.make.map(m => m.name), ['Ideation'])
  assert.equal(fromBrief.make[0].hint, 'Ideas on a board, from this brief')
  const ideaFromResearch = portals(doc({ targets: [idea], toolKey: 'research', tool: { name: 'Research Tool' } }))
  assert.equal(ideaFromResearch.make[0].hint, 'Ideas on a board, from these findings')
  assert.equal(ideaFromResearch.makeTitle, 'Make from this research')
})

test('Portals › Made from: Update on a draft when the source changed; a locked one keeps what it had; the panel draws every group', () => {
  let updated = 0
  const opened: string[] = []
  const changed = doc({ madeFrom: { title: 'Lúnasa research', path: 'store/r1', appId: 'ie.napkin.campaign-research', changed: true, decisionsSince: 2 },
    onUpdateFromUpstream: () => { updated++ }, onOpenDocument: p => { opened.push(p) } })
  const p = portals(changed)
  assert.equal(p.label, 'Portals · Research changed', 'the button says what changed')
  assert.equal(p.tone, 'amber', 'a draft can take it: amber')
  const row = p.madeFrom[0]
  assert.equal(row.toolName, 'Research')
  assert.equal(row.sub, 'Changed since this brief was made: 2 new decisions')
  assert.equal(row.note, 'Updating takes the newer version; your own work here stays.')
  assert.deepEqual(labels(row.actions), ['Open', 'Update this brief'])
  row.actions.forEach(a => a.run())
  assert.equal(updated, 1)
  assert.deepEqual(opened, ['store/r1'])
  // Current: the source is listed, nothing to run.
  const current = portals(doc({ madeFrom: { title: 'Lúnasa research', changed: false, locked: true }, onUpdateFromUpstream: noop }))
  assert.equal(current.label, 'Portals')
  assert.equal(current.madeFrom[0].sub, 'Locked · no change')
  assert.deepEqual(current.madeFrom[0].actions, [])
  // Locked (no update handler): it says so, quietly, and offers no Update.
  const kept = portals(doc({ locked: true, madeFrom: { title: 'Lúnasa research', path: 'store/r1', changed: true, decisionsSince: 1 }, onOpenDocument: noop }))
  assert.equal(kept.tone, 'quiet')
  assert.equal(kept.madeFrom[0].sub, 'Changed since this brief was locked: 1 new decision')
  assert.equal(kept.madeFrom[0].note, 'A locked version keeps what it was made from.')
  assert.deepEqual(labels(kept.madeFrom[0].actions), ['Open'])
  // Drawn: the groups, in the mock's words.
  const html = panel(doc({ ...changed, madeInto: [{ documentId: 'd1', title: 'Q3 deck', path: 'store/d1', appId: 'ie.napkin.deck-maker' }], onStartFresh: noop }))
  for (const want of ['<h4>Made from</h4>', '<h4>Made into</h4>', 'Make from this brief <span>· each opens a new document</span>', '>Full history<', 'Update this brief', 'New brief for this client']) {
    assert.ok(html.includes(want), `Portals draws ${want}`)
  }
  assert.match(html, /class="fr-chip fr-t-research"/, 'each tool carries its small plate')
  // Option A, Rings (owner 2026-12-04): each chip sits in its tool's portal ring; a document not made yet, an empty one.
  assert.match(html, /<span class="fr-ring fr-t-research" aria-hidden="true"><i class="fr-chip fr-t-research"/, 'Made from: the chip inside its ring')
  assert.match(html, /<span class="fr-ring fr-t-deck" aria-hidden="true"><i class="fr-chip fr-t-deck"/, 'Made into: the chip inside its ring')
  assert.match(html, /data-testid="portals-make"><span class="fr-tool fr-tool-big"><span class="fr-ring fr-t-\w+ fr-ring-new"/, 'Make: an empty, dashed ring')
  const css = readFileSync('src/frame/frame.css', 'utf8')
  assert.match(css, /\.fr-pop:has\(> \.fr-portals\)[^{]*\{ animation: fr-iris/, 'the panel opens as an iris')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.fr-pop, \.fr-ring::before, \.fr-pv svg \{ animation: none/, 'and is still under reduced motion')
})

test('Portals on a brief: Production is a target like the others, and picking it spins the brief off (features/production-spinoff.clan)', () => {
  const picked: string[] = []
  const targets = [
    { app_id: 'ie.napkin.deck-maker', name: 'Deck Maker', version: '1' },
    { app_id: PRODUCTION_APP_ID, name: 'Production', version: '1.0.0' },
  ]
  const p = portals(doc({ targets, onSpinoff: (id: string) => { picked.push(id) } }))
  assert.deepEqual(p.make.map(m => m.name), ['Production', 'Deck'], 'the frame\'s order: Deck last')
  assert.match(p.make[0].hint, /Films and stills from this brief/)
  p.make[0].run()
  assert.deepEqual(picked, ['ie.napkin.production'])
  // the old ?brief= hop is gone: no separate "Production Tool" item, no query to the tool
  assert.deepEqual(portals(doc()).make.map(m => m.name), ['Deck'])
  const app = readFileSync('src/App.tsx', 'utf8')
  assert.doesNotMatch(app, /\?brief=|filmFromBriefHref|onStartFilm/)
  // Production's pick is the plain spin-off; the project it makes opens in the tool by its id (no bridge route).
  assert.doesNotMatch(app, /spinoffToProduction/)
  assert.match(app, /open\.manifest\.app\?\.app_id === PRODUCTION_APP_ID/)
  assert.match(app, /window\.location\.assign\(productionDocUrl\(open\.path\)\)/)
  assert.equal(productionDocUrl('doc-1a2b'), '/production/d/doc-1a2b')
  assert.match(app, /filter\(a => a\.app_id !== PRODUCTION_APP_ID\)/)
  // Production is offered only where the server serves the tool, never on the device (no relay there)
  assert.match(app, /productionTarget=\{production && !device\}/)
  const host = readFileSync('src/shell/AppHost.tsx', 'utf8')
  assert.match(host, /productionTarget \? offered : offered\.filter\(t => t\.app_id !== PRODUCTION_APP_ID\)/)
  for (const f of ['src/host/wasm.ts', 'src/host/tauri.ts', 'src/host/http.ts', 'src/host/types.ts'])
    assert.doesNotMatch(readFileSync(f, 'utf8'), /spinoffToProduction/, `${f} has no bridge call`)
  // One made already: the row says so and offers Another.
  const again = portals(doc({ targets, madeInto: [{ documentId: 'd1', title: 'Q3 deck', appId: 'ie.napkin.deck-maker' }] }))
  assert.deepEqual(again.make.map(m => [m.name, m.button, m.made]), [['Production', 'New', 0], ['Deck', 'Another', 1]])
})

test('the old More menu\'s every action still has a home in the new bar (inventory)', () => {
  // The old More ▾: each action's home is now ⋯, Share ▾, Portals or the avatar's menu (Sign out) (os-bar-portals).
  const OLD: [string, string][] = [['Edit', 'Edit'], ['Open…', 'Open a file…'], ['Save as…', 'Download a copy'], ['Present offline', 'Present offline'],
    ['Export', 'Download PDF'], ['Where it came from', 'Full history'], ['Show the file’s details', 'File details'], ['Sign out', 'Sign out']]
  const now = [...labels(docMenuItems(doc())), ...labels(shareItems(doc())), portals(doc()).history.label, ...labels(accountItems(undefined, 'sam', noop))]
  for (const [was, is] of OLD) assert.ok(now.includes(is), `${was} has a home (${is})`)
  assert.ok(labels(docMenuItems(doc({ sidebarOpen: true }))).includes('Hide the file details'))
  assert.ok(!labels(docMenuItems(doc({ onKeepOffline: undefined }))).includes('Present offline'), 'only where it makes sense, as before')
  assert.ok(labels(moreItems(doc(), 'sam', noop)).includes('Show the file’s details'), 'the inventory function is kept')
})

test('edit mode: Done editing on the bar (D4: the way out stays in sight), Edit leaves ⋯', () => {
  const html = bar({ doc: doc({ editMode: true }) })
  assert.match(html, />Done editing</)
  assert.ok(!labels(moreItems(doc({ editMode: true }))).includes('Edit'))
  assert.ok(!labels(docMenuItems(doc({ editMode: true }))).includes('Edit'))
  assert.ok(labels(docMenuItems(doc())).includes('Edit'))
})

test('a locked document: Client review is Share ▾ › Record the client’s answer, or Record another client answer once answered', () => {
  let started = 0
  const share = shareItems(doc({ onClientReview: () => { started++ } }))
  const row = share.find(i => i.label === 'Record the client’s answer')!
  assert.ok(row, 'in Share ▾')
  row.run()
  assert.equal(started, 1, 'it starts client review, as the bar button did')
  assert.ok(labels(shareItems(doc({ onClientReview: noop, clientAnswered: true }))).includes('Record another client answer'))
  assert.ok(!labels(shareItems(doc())).some(l => l.startsWith('Record')), 'only while client review is offered')
  assert.doesNotMatch(bar({ doc: doc({ onToggleEdit: undefined, onClientReview: noop }) }), />Client review<|>New client answer</, 'no longer a bar button')
})

test('client review: the bar is the mode\'s, with the tag and Cancel', () => {
  const html = bar({ doc: doc({ clientMode: { onCancel: noop } }) })
  assert.match(html, /data-where="client-review"/)
  assert.match(html, /Client review<\/span>/)
  assert.match(html, />Cancel</)
  assert.ok(!html.includes('>Share <'), 'the document\'s other actions wait')
})

test('on the device: no Saved, and nothing breaks with no accounts', () => {
  const html = bar({ doc: doc({ saved: undefined, onKeepOffline: undefined }) })
  assert.ok(!html.includes('>Saved<'))
  assert.ok(!labels(moreItems(doc({ onKeepOffline: undefined }))).includes('Sign out'))
})

test('the bar never draws tabs: they are an owner removal, and a tab an older app sends is dropped', () => {
  const items = barFrom({ v: 1, items: [{ kind: 'tab', id: 't', label: 'Step', current: true }] })
  assert.deepEqual(items, [])
  assert.ok(!bar({ doc: doc({ bar: items }) }).includes('ch-bar-tab'))
})

test('what lives outside the bar keeps its home in App.tsx: device banner, update toast, install prompt, drop veil, Offline dialog', () => {
  const app = readFileSync('src/App.tsx', 'utf8') // npm test runs in app/
  for (const want of ['<DeviceBanner', 'dv-update', '<InstallPrompt', 'dv-drop', '<OfflineDialog', 'setOfflineOpen(true)', '<Launcher', '<DeviceHome']) {
    assert.ok(app.includes(want), `App.tsx still has ${want}`)
  }
})

test('madeFromOf reads the direct parent the host holds, and nothing else', () => {
  assert.equal(madeFromOf(null), null)
  assert.equal(madeFromOf({ document_id: 'd', carried: null, upstream: [] }), null)
  const view = {
    document_id: 'd', carried: null,
    upstream: [
      { document_id: 'r', direct: true, in_store: true, title: 'Lúnasa research', status: 'changed' as const, decisions_since: 3 },
      { document_id: 'c', direct: false, in_store: true, title: 'Older', status: 'not_compared' as const },
    ],
  }
  assert.deepEqual(madeFromOf(view), { documentId: 'r', title: 'Lúnasa research', changed: true, decisionsSince: 3 })
  assert.equal(madeFromOf({ ...view, upstream: [{ ...view.upstream[0], in_store: false }] }), null)
  assert.equal(madeFromOf({ ...view, upstream: [{ ...view.upstream[0], path: 'store/r' }] })?.path, 'store/r', 'the chip opens it where the store can say')
})

test('one needs indicator: Decisions, last on the bottom line, is amber with the count; the state never repeats it', () => {
  const html = bar({ needs: 2, attention: true, doc: doc({ state: { label: 'Draft', tone: null, locked: false } }) })
  const below = line(doc({ state: { label: 'Draft', tone: null, locked: false } }), 2)
  assert.match(below, /class="fr-dec has-needs"/)
  assert.match(below, /data-testid="needs-count">2</)
  assert.doesNotMatch(below + html, /Needs you \(/)
  assert.doesNotMatch(line(doc(), 0), /has-needs|needs-count/, 'nothing needs a call: not amber, no count')
  // A run waiting on the person's answer counts as one call (gaps.md X8), never "0" in amber.
  const waiting = line(doc({ crew: { people: [], waiting: true } }), 0)
  assert.match(waiting, /has-needs/)
  assert.match(waiting, /data-testid="needs-count">1</)
  // The desk keeps Decisions in its top bar: it has no bottom line.
  assert.match(bar({ needs: 3 }), /class="tb-decisions-btn has-needs"/)
  // The medallion reacts only for the open app, and never on the desk.
  assert.match(html, /data-testid="medallion-mark" data-state="needs"/)
  assert.doesNotMatch(bar({ needs: 0, doc: doc() }), /data-state="needs"/)
  // The desk: asleep until the person engages (the mock's wakeMark), and its count never lights it.
  assert.match(bar({ needs: 5, attention: true }), /data-testid="medallion-mark" data-state="sleep"/, 'the desk count never lights it')
})

test('Share ▾: Download PDF first; the client copy once locked; Copy link where there is a server; Download a copy always; the crew says it is not built', () => {
  const clientEx = { kind: 'export' as const, id: 'client', label: 'Client copy · PDF', primary: false, client: true, disabled: false, title: '' }
  const pdfEx = { kind: 'export' as const, id: 'pdf', label: 'Save · PDF', primary: true, client: false, disabled: false, title: 'The page as it prints, on A4' }
  const htmlEx = { kind: 'export' as const, id: 'html', label: 'Save · HTML', primary: false, client: false, disabled: false, title: 'The sheet as a standalone web page' }
  const ran: string[] = []
  const on = shareItems({ onSave: noop, onExport: noop, onCopyLink: noop, locked: false, bar: [pdfEx, clientEx, htmlEx], onBarAction: id => { ran.push(id) } })
  assert.deepEqual(labels(on), ['Download PDF', 'Send the client copy', 'Copy link', 'Download a copy', 'Invite to the crew', 'Save · HTML'])
  assert.equal(on[5].head, 'Other formats', 'the tool\'s other formats, under their heading')
  on[0].run(); on[5].run()
  assert.deepEqual(ran, ['pdf', 'html'], 'Download PDF is the tool\'s own Save · PDF; its formats are its own')
  assert.match(on[1].hint ?? '', /Lock it first: the client sees the version you lock/)
  assert.ok(on[1].disabled && on[4].disabled, 'shown, never faked')
  // Locked: it runs the app's own client copy export (Confidential hides nothing from the client; owner, 2026-11-13).
  ran.length = 0
  const locked = shareItems({ onSave: noop, onExport: noop, locked: true, bar: [clientEx], onBarAction: id => { ran.push(id) } })[1]
  assert.ok(!locked.disabled, 'enabled on a locked document')
  assert.doesNotMatch(locked.hint ?? '', /confidential|not built/i)
  locked.run()
  assert.deepEqual(ran, ['client'], 'the brief’s own Client copy · PDF')
  const legacy = { kind: 'button' as const, id: 'client', label: 'Client copy · PDF', primary: false, disabled: false, title: '' }
  assert.ok(!shareItems({ onSave: noop, onExport: noop, locked: true, bar: [legacy], onBarAction: noop })[1].disabled, 'an older app\'s client button still fills it')
  assert.ok(shareItems({ onSave: noop, onExport: noop, locked: true, bar: [], onBarAction: noop })[1].disabled, 'a tool with no client copy says so')
  assert.deepEqual(labels(shareItems({ onSave: noop, onExport: noop })), ['Download PDF', 'Send the client copy', 'Download a copy', 'Invite to the crew'], 'no server: no link')
  // A tool that sends no PDF of its own: Download PDF is the shell's Export (it asks the app first, then prints the page).
  const exported: string[] = []
  shareItems({ onSave: noop, onExport: k => { exported.push(k) } })[0].run()
  assert.deepEqual(exported, ['pdf'])
  let saved = 0
  shareItems({ onSave: () => { saved++ }, onExport: noop }).find(i => i.label === 'Download a copy')!.run()
  assert.equal(saved, 1, 'the old Share (download a copy) and Save as… keep their home')
})

test('Portals holds what the lineage chips said; the crew is people only, and a job shows as the working chip', () => {
  const opened: string[] = []
  const d = doc({
    madeFrom: { title: 'Lúnasa research', path: 'store/r1', changed: true },
    madeInto: [{ documentId: 'd1', title: 'Q3 deck', path: 'store/d1', noun: 'deck' }, { documentId: 'd2', title: 'Q4 deck', path: 'store/d2', noun: 'deck' }],
    onOpenDocument: p => { opened.push(p) },
    crew: { people: [{ name: 'Sam', initials: 'SA', you: true }], working: 'writing' },
  })
  const html = bar({ doc: d })
  assert.doesNotMatch(html, /tba-line|lineage-from|lineage-into/, 'no lineage chips on the bar: Portals holds them')
  // What was made from it: every one, each opens (the old "→ 2 decks" opened only the first).
  const p = portals(d)
  assert.deepEqual(p.madeInto.map(r => [r.title, r.sub]), [['Q3 deck', 'Made from this brief'], ['Q4 deck', 'Made from this brief']])
  p.madeInto.forEach(r => r.open?.())
  p.madeFrom[0].open?.()
  assert.deepEqual(opened, ['store/d1', 'store/d2', 'store/r1'])
  // Agents at work: Portals says so first, before anything is made from it (red-team 2026-12-03, #28).
  assert.deepEqual(p.warnings, [RUNNING_WARNING])
  assert.match(html, /aria-label="In this document: Sam \(you\); an agent is writing"/)
  // the agent is never drawn in the bar (owner, 2026-11-09): the bottom line says one works (os-bar-portals)
  assert.doesNotMatch(html, /agent-working|class="nk-ag"/, 'nothing about the run on the top bar')
  assert.match(line(d), /class="fr-li fr-li-run"[^>]*data-testid="agent-working"><i class="fr-li-dot"[^>]*><\/i>Writing<\/span>/)
  const kd = doc({ crew: { people: [{ name: 'Sam', initials: 'SA', you: true }], working: 'reading', agent: 'knowledge', progress: [1, 4] } })
  assert.match(bar({ doc: kd }), /aria-label="In this document: Sam \(you\); the Knowledge agent is reading"/)
  assert.match(line(kd), />Reading · step 1\/4<\/span>/)
  assert.match(line(kd), /title="Knowledge agent is reading: Reading · step 1\/4"/, 'who is at work, on its title, as the job chip said it')
  const idle = doc({ crew: { people: [{ name: 'Sam', initials: 'SA', you: true }], working: null } })
  assert.doesNotMatch(line(idle), /agent-working/, 'no job: nothing said')
  assert.deepEqual(portals(doc()).warnings, [], 'nothing at work: no warning')
})

const HERE = { id: 'cli_aaaa0001', name: 'UAT 11121025' }
const target = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  app_id: 'ie.napkin.campaign-research', app_name: 'Research Tool', document_id: id, title,
  path: `store/${id}`, updated_at: '2026-11-09T10:00:00Z', attached: false, many: true, locked: false,
  client: HERE as { id: string; name: string } | null, ...over,
})

test('Portals › Link …: the way into the Link list, then Update and Unlink for what is linked (D1: linking keeps a home)', () => {
  const ran: string[] = []
  let listed = 0
  const d = doc({
    linkTargets: [target('r1', 'Irish summer treats'), target('r2', 'Oat milk', { attached: true })],
    onLink: id => { ran.push(`link:${id}`) },
    linked: [{ documentId: 'r2', title: 'Oat milk', dir: 'in', changed: true, taken: 1, appId: 'ie.napkin.campaign-research' }, { documentId: 'd9', title: 'Q3 deck', dir: 'out' }],
    onUpdateLinked: id => { ran.push(`update:${id}`) },
    onUnlink: id => { ran.push(`unlink:${id}`) },
  })
  const p = portals(d, () => { listed++ })
  assert.equal(p.link?.label, 'Link research…')
  assert.match(p.link?.hint ?? '', /^One that already exists: this client’s research first, and a search for any client’s/)
  p.link!.run()
  assert.equal(listed, 1, 'Link research… opens the Link list')
  const linkedIn = p.madeFrom.find(r => r.key === 'in:r2')!
  assert.equal(linkedIn.sub, 'Linked in later · v1 taken · changed since')
  assert.deepEqual(labels(linkedIn.actions), ['Update', 'Unlink'])
  linkedIn.actions.forEach(a => a.run())
  assert.deepEqual(ran, ['update:r2', 'unlink:r2'])
  assert.deepEqual(p.madeInto.map(r => [r.title, r.sub]), [['Q3 deck', 'Holds this brief']], 'linked into another: in Made into, to open')
  assert.equal(p.label, 'Portals · Research changed', 'a linked document that changed says so on the button')
  // Locked: offered, disabled, saying why.
  const locked = portals(doc({ linkTargets: [target('r1', 'Irish summer treats', { locked: true })], onLink: noop }), noop)
  assert.equal(locked.link?.disabled, true)
  assert.match(locked.link?.hint ?? '', /locked/)
  assert.equal(portals(doc({ linkTargets: [], onLink: noop }), noop).link, null, 'nothing to link: no Link row')
  assert.match(panel(d, noop), /data-testid="portals-link"[^>]*><b>Link research…<\/b>/)
})

test('Portals: one button for any number of links, says when one changed, and lists each with what can be done', () => {
  const ran: string[] = []
  const linked: DocBar['linked'] = [
    { documentId: 'r1', title: 'Oatly · Ireland and Great Britain', path: 'store/r1', dir: 'in', changed: true, taken: 1, noun: 'research', appId: 'ie.napkin.campaign-research' },
    { documentId: 'r2', title: 'Guinness 0.0 · Ireland', path: 'store/r2', dir: 'in', changed: false, taken: 2, noun: 'research' },
    { documentId: 'r3', title: 'Barista milk · cafés', path: 'store/r3', dir: 'in', taken: 1, noun: 'research' },
    { documentId: 'd1', title: 'Q3 deck', path: 'store/d1', dir: 'out', noun: 'deck' },
  ]
  for (const n of [1, 2, 4]) {
    const html = bar({ doc: doc({ linked: linked.slice(0, n), onOpenDocument: noop }) })
    assert.equal(html.match(/data-testid="portals"/g)?.length, 1, `${n} links: one Portals button`)
    assert.ok(!html.includes('Oatly'), 'no title on the bar: the name keeps its room')
  }
  assert.match(bar({ doc: doc({ linked: linked.slice(0, 2), onUpdateLinked: noop }) }), /class="fr-pv fr-pv-amber"[^>]*>.*Portals · Research changed<\/button>/, 'one changed: amber, and says what')
  assert.doesNotMatch(bar({ doc: doc({ linked: linked.slice(1, 3) }) }), /fr-pv-amber|changed</, 'none changed: Portals alone')

  const d = doc({
    linked, linkTargets: [target('r9', 'Oat drinks')], onLink: noop,
    onOpenDocument: p => { ran.push(`open:${p}`) }, onUpdateLinked: id => { ran.push(`update:${id}`) }, onUnlink: id => { ran.push(`unlink:${id}`) },
  })
  const p = portals(d, noop)
  const into = p.madeFrom.filter(r => r.key.startsWith('in:'))
  assert.deepEqual(into.map(r => [r.sub, labels(r.actions)]), [
    ['Linked in later · v1 taken · changed since', ['Update', 'Open', 'Unlink']],
    ['Linked in later · v2 taken · no change', ['Open', 'Unlink']],
    ['Linked in later · v1 taken · no change', ['Open', 'Unlink']],
  ], 'Update only when it changed')
  assert.deepEqual(p.madeInto.map(r => labels(r.actions)), [['Open']], 'linked into another: open it, unlink there')
  into[0].actions.forEach(a => a.run())
  assert.deepEqual(ran, ['update:r1', 'open:store/r1', 'unlink:r1'])
  // Locked: no Update or Unlink.
  assert.deepEqual(labels(portals(doc({ linked, onOpenDocument: noop })).madeFrom[0].actions), ['Open'])

  const html = panel(d, noop)
  assert.match(html, /<h4>Made from<\/h4>/)
  assert.match(html, /<h4>Made into<\/h4>/)
  assert.equal(html.match(/data-testid="portals-row" data-key="in:/g)?.length, 3)
  assert.match(html, /aria-label="Update Oatly · Ireland and Great Britain"/)
  assert.match(html, /data-testid="portals-link"[^>]*><b>Link research…<\/b>/)
})

test('the Link list: this client first and newest first, a search over every client, and all clients grouped', () => {
  const now = new Date('2026-11-12T12:00:00Z')
  const linked: string[] = []
  const d = doc({
    client: HERE,
    onLink: id => { linked.push(id) },
    linkTargets: [
      target('m1', 'Barista milk · cafés in Dublin', { updated_at: '2026-11-09T12:00:00Z', version: 3 }),
      target('m2', 'Oatly · Ireland and Great Britain', { updated_at: '2026-11-12T10:00:00Z', version: 1, attached: true }),
      target('m3', 'Oat drinks · UK supermarkets', { updated_at: '2026-11-11T12:00:00Z', version: 1 }),
      target('o1', 'Oat milk pricing · Germany', { client: { id: 'cli_bbbb0002', name: 'Alpro' } }),
      target('o2', 'Oat drinks · Ireland', { client: { id: 'cli_cccc0003', name: 'UAT Edge' } }),
      target('o3', 'Coffee culture', { client: { id: 'cli_bbbb0002', name: 'Alpro' } }),
      target('u1', 'An old oat study', { client: null }),
    ],
  })
  const l = linkList(d, '', now)
  assert.equal(l.noun, 'research')
  assert.equal(l.here, 'UAT 11121025')
  assert.equal(l.locked, null)
  assert.deepEqual(l.mine.map(r => r.target.document_id), ['m2', 'm3', 'm1'], 'this client only, newest first')
  assert.deepEqual(l.mine.map(r => r.sub), ['v1 · 2 hours ago', 'v1 · 1 day ago', 'v3 · 3 days ago'])
  assert.deepEqual(l.mine.map(r => r.state), ['linked', 'link', 'link'], 'linked already: LINKED, not Link')
  assert.deepEqual(l.others, [], 'other clients only by searching')
  l.mine.forEach(r => r.run())
  assert.deepEqual(linked, ['m3', 'm1'], 'Link runs onLink; a linked one does nothing')

  // Searching: other clients' research by title or by client name, each naming its client.
  const s = linkList(d, 'oat', now)
  assert.equal(s.mine.length, 3, 'this client stays listed')
  assert.deepEqual(s.others.map(r => [r.target.document_id, r.sub]), [['o1', 'Alpro'], ['o2', 'UAT Edge'], ['u1', 'Unknown client']])
  assert.deepEqual(linkList(d, 'alpro', now).others.map(r => r.target.document_id), ['o1', 'o3'], 'by client name')

  // All clients: grouped, this client first, unknown last; the search narrows each.
  assert.deepEqual(l.groups.map(g => [g.name, g.here, g.rows.map(r => r.target.document_id)]), [
    ['UAT 11121025', true, ['m2', 'm3', 'm1']],
    ['Alpro', false, ['o1', 'o3']],
    ['UAT Edge', false, ['o2']],
    ['Unknown client', false, ['u1']],
  ])
  assert.deepEqual(linkList(d, 'coffee', now).groups.map(g => g.name), ['Alpro'])

  // Locked: listed, Link disabled, the reason said once.
  const lk = linkList({ ...d, linkTargets: d.linkTargets!.map(t => ({ ...t, locked: true })) }, '', now)
  assert.match(lk.locked ?? '', /locked/)
  assert.deepEqual(lk.mine.map(r => r.state), ['linked', 'locked', 'locked'])
  linked.length = 0
  lk.mine.forEach(r => r.run())
  assert.deepEqual(linked, [], 'a locked document links nothing')

  // Drawn: the client view, a search, and all clients.
  const draw = (props: { startQuery?: string; startAll?: boolean }, over: Partial<DocBar> = {}) =>
    renderToStaticMarkup(createElement(LinkPicker, { doc: { ...d, ...over }, close: noop, ...props }))
  const mine = draw({})
  assert.match(mine, />Link research · UAT 11121025</)
  assert.equal(mine.match(/data-testid="link-row"/g)?.length, 3)
  assert.match(mine, /data-state="linked"[^]*?>Linked</)
  assert.match(mine, /placeholder="Search research for other clients"/)
  assert.match(mine, /data-testid="link-all"[^>]*>Show research for all clients</)
  assert.doesNotMatch(mine, /Other clients/)
  const found = draw({ startQuery: 'oat' })
  assert.match(found, />Other clients</)
  assert.match(found, /<b>Oat milk pricing · Germany<\/b><small>Alpro<\/small>/)
  const every = draw({ startAll: true })
  assert.match(every, />Link research · all clients</)
  assert.match(every, />UAT 11121025 · this client</)
  assert.ok(every.indexOf('UAT 11121025 · this client') < every.indexOf('>Alpro<'), 'this client first')
  assert.match(every, /data-testid="link-only-here"[^>]*>Only this client</)
  const shut = draw({}, { linkTargets: d.linkTargets!.map(t => ({ ...t, locked: true })) })
  assert.match(shut, /data-testid="link-locked"/)
  assert.match(shut, /aria-disabled="true"[^>]*>Link</)
})

// UAT round 4 (2026-11-12): "Link to an existing one" said there was nothing to link while a
// finished Research on the same client existed; a reload listed it (features/stale-token-and-menus.clan).
test('Portals reads what it lists again as it opens, and a failed read never empties it', () => {
  const asked: string[] = []
  let open = false
  const d = { onContinueOpen: () => { asked.push('read') } }
  const toggle = () => { open = !open }
  pressPortals(d, open, toggle)
  assert.deepEqual(asked, ['read'], 'opening reads /attach-targets again')
  assert.equal(open, true)
  pressPortals(d, open, toggle)
  assert.deepEqual(asked, ['read'], 'closing asks nothing')
  assert.equal(open, false)
  pressPortals({}, false, toggle)
  assert.equal(open, true, 'a bar with nothing to read still opens')

  const t = (id: string) => ({ app_id: 'ie.napkin.campaign-research', app_name: 'Research Tool', document_id: id, title: id, path: `store/${id}`, updated_at: '', attached: false, many: true, locked: false, client: null })
  const first = linksRead(null, 'brief-1', [], null)
  assert.deepEqual(first.targets, [], 'nothing yet')
  const later = linksRead(first, 'brief-1', [t('research-1')], null)
  assert.deepEqual(later.targets.map(x => x.document_id), ['research-1'], 'a research finished since is listed on the next read')
  assert.deepEqual(linksRead(later, 'brief-1', null, null).targets.map(x => x.document_id), ['research-1'], 'a read that failed keeps the list; it never says "nothing to link"')
  assert.deepEqual(linksRead(later, 'brief-2', null, null).targets, [], 'another document starts from nothing')
})

test('linksOf reads /related into Portals, both ways, and every document made from it', () => {
  assert.deepEqual(linksOf(null), { linked: [], madeInto: [] })
  const view = {
    document_id: 'b1',
    upstream: [
      { document_id: 'r0', title: 'Lúnasa research', how: 'made_from' as const, status: 'current' as const },
      { document_id: 'r1', title: 'Oat milk', path: 'store/r1', how: 'linked' as const, status: 'changed' as const, taken: 3 },
    ],
    downstream: [
      { document_id: 'd1', title: 'Q3 deck', path: 'store/d1', how: 'made_into' as const, noun: 'deck', app_id: 'ie.napkin.deck-maker' },
      { document_id: 'd2', title: 'Q4 deck', path: 'store/d2', how: 'made_into' as const, noun: 'deck' },
      { document_id: 'p1', title: 'Spring film', path: 'store/p1', how: 'linked_in' as const, noun: 'production' },
    ],
  }
  const { linked, madeInto } = linksOf(view)
  assert.deepEqual(madeInto.map(m => [m.documentId, m.path, m.appId ?? null]), [['d1', 'store/d1', 'ie.napkin.deck-maker'], ['d2', 'store/d2', null]], 'every one, not a count')
  assert.deepEqual(linked.map(l => [l.documentId, l.dir, !!l.changed]), [['r1', 'in', true], ['p1', 'out', false]])
  const p = portals(doc({ linked, madeInto, onOpenDocument: noop, onUpdateLinked: noop }))
  assert.equal(p.label, 'Portals · Linked changed', 'a linked document of no known tool is named by its noun')
  assert.deepEqual(p.madeFrom.map(r => r.sub), ['Linked in later · v3 taken · changed since'])
  assert.deepEqual(p.madeInto.map(r => [r.title, r.toolName, r.sub]), [['Q3 deck', 'Deck', 'Made from this brief'], ['Q4 deck', 'Deck', 'Made from this brief'], ['Spring film', 'Production', 'Holds this brief']])
})

test('UAT 5-tool run: a linked Brand Clan says the version it holds (v2), not how many times it was taken', () => {
  const view = {
    document_id: 'deck1',
    upstream: [
      { document_id: 'bc1', title: 'Brúach Kombucha · Original', path: 'store/bc1', how: 'linked' as const, status: 'current' as const, taken: 1, kit_version: 2, noun: 'brand clan' },
      { document_id: 'r1', title: 'Oat milk', path: 'store/r1', how: 'linked' as const, status: 'current' as const, taken: 3 },
    ],
    downstream: [],
  }
  const { linked } = linksOf(view)
  assert.deepEqual(portals(doc({ linked })).madeFrom.map(r => [r.toolName, r.sub]), [['Brand clan', 'Linked in later · v2 · no change'], ['Linked', 'Linked in later · v3 taken · no change']])
})

test('UAT 2026-12-11 (#39): a linked brief locked at v2 says “locked v2”, not how many times it was taken', () => {
  const view = {
    document_id: 'ideation1',
    upstream: [
      { document_id: 'b1', title: 'Copperell Refill brief', path: 'store/b1', how: 'linked' as const, status: 'current' as const, taken: 1, lock_number: 2, app_id: 'ie.napkin.brief-maker', noun: 'brief' },
      { document_id: 'r1', title: 'Oat milk', path: 'store/r1', how: 'linked' as const, status: 'current' as const, taken: 1, lock_number: null },
    ],
    downstream: [],
  }
  const { linked } = linksOf(view)
  assert.deepEqual(linked.map(l => l.lockNumber ?? null), [2, null])
  assert.deepEqual(portals(doc({ linked })).madeFrom.map(r => r.sub), ['Linked in later · locked v2 · no change', 'Linked in later · v1 taken · no change'])
})

test('the bar: who and where on the left, the document centred, then what you can do on the right (os-bar-portals)', () => {
  const html = bar({ doc: doc(), account: sam, client: { name: 'Client A', mono: 'CA', look: { cl: '#111111', ink: '#FFFFFF' }, onOpen: noop } })
  const dock = html.indexOf('dock-connected'), chip = html.indexOf('data-testid="client-chip"'), app = html.indexOf('id="tb-app"'), right = html.indexOf('class="tb-right"')
  assert.ok(dock > 0 && dock < chip && chip < app && app < right)
  assert.ok(html.indexOf('data-testid="medallion"') < app && html.indexOf('data-testid="doc-name"') > app && html.indexOf('data-testid="doc-name"') < right)
  const order = ['data-testid="portals"', 'data-testid="share"', 'data-testid="doc-more"', 'data-testid="account-button"'].map(k => html.indexOf(k))
  assert.ok(order.every((x, i) => x > right && (i === 0 || x > order[i - 1])), 'Portals, Share, ⋯, you, in that order')
  assert.match(line(doc()), /data-testid="decisions"/, 'Decisions is last on the bottom line')
  assert.match(html, /class="tb-locked tb-centred"/, 'the three-column bar that centres the name')
  assert.match(html, /title="Back to Client A"/, 'in a document the chip goes back to its client')
})

test('a long title never pushes the bar\'s tools off: the document slot shrinks and its name truncates (gaps.md B8)', () => {
  const css = readFileSync('src/shell/nui/shell.css', 'utf8')
  assert.match(css, /\.nui \.tb-locked > \* \{ flex-shrink: 0; \}/)
  assert.match(css, /\.nui \.tb-locked > \.tb-app \{ flex: 1 1 auto !important; min-width: 0; overflow: hidden !important; \}/)
  assert.match(css, /\.nui \.tb-app > \.tba-name \{ flex-shrink: 1;/)
  assert.match(css, /\.nui \.tb-locked\.tb-centred \{ display: grid !important; grid-template-columns: minmax\(max-content, 1fr\) minmax\(0, auto\) minmax\(max-content, 1fr\);/, 'the name\'s column is the one that gives way')
  const html = bar({ doc: doc({ title: 'A'.repeat(200), onToggleEdit: undefined, onClientReview: noop }) })
  assert.ok(html.indexOf('data-testid="share"') > html.indexOf('class="tb-right"'), 'Share sits with the tools, after the name')
})

test('no Beta chip and no thumbs in the bar; the notice is in the account menu (owner, 2026-11-13)', () => {
  dogfood({ on: true, consented: true })
  for (const html of [bar({ user: 'sam@studio-a', onSignOut: noop, account: sam }), bar({ user: 'sam@studio-a', onSignOut: noop, account: sam, doc: doc() })]) {
    assert.doesNotMatch(html, /tb-beta|>Beta</, 'no Beta chip')
    assert.doesNotMatch(html, /df-thumb|👍|👎/, 'no screen thumbs in the bar')
    assert.doesNotMatch(html, /records everything you do/, 'the notice is closed until chosen')
  }
  // The bar passes an opener only while recording, and the menu has the row only then.
  assert.equal(betaNoticeOpener(false), undefined)
  assert.deepEqual(labels(accountItems(sam, 'sam@studio-a', noop, betaNoticeOpener(false))), ['Offline copies', 'Sign out'], 'dogfood off: no row')
  const items = accountItems(sam, 'sam@studio-a', noop, betaNoticeOpener(true))
  assert.deepEqual(labels(items), ['Offline copies', 'About this beta', 'Sign out'])
  assert.equal(items[1].hint, 'What this beta records, and why')
  assert.ok(items[2].apart, 'Sign out sits apart, last')
  assert.ok(accountItems({ ...sam, onOffline: undefined }, 'sam@studio-a', noop, noop)[1].apart)

  // Choosing it opens the notice in the bar, to read again: Close, not I understand.
  items[1].run()
  assert.ok(betaNoticeOpen())
  const shown = bar({ user: 'sam@studio-a', onSignOut: noop, account: sam })
  assert.match(shown, /records everything you do/)
  assert.match(shown, />Close</)
  assert.doesNotMatch(shown, /I understand/)
  closeBetaNotice()
  assert.doesNotMatch(bar({ user: 'sam@studio-a', onSignOut: noop, account: sam }), /records everything you do/)
  dogfood({ on: false, consented: false })
})

// Slice 4 (os-bar-portals): the plate's card holds the tool's own rows; ⋯ and Portals stop repeating them, and only then.
test('the plate opens its card: All <nouns> and New move there from ⋯ and Portals, and stay where there is no card', () => {
  const card = { client: 'Copperell Home', current: 'b1', docs: [], ago: () => 'now', onOpen: noop, onNew: noop, onAll: noop }
  const toolPage = { label: 'All briefs for Copperell Home', run: noop }
  // No card (no client, no library): ⋯ and Portals keep them, and the plate opens the tool's page.
  assert.ok(labels(docMenuItems(doc({ onToolPage: toolPage }))).includes('All briefs for Copperell Home'))
  assert.equal(portals(doc({ onStartFresh: noop })).fresh?.label, 'New brief for this client')
  assert.match(line(doc({ onToolPage: toolPage })), /data-testid="plate"[^>]*title="All briefs for Copperell Home"/)
  // A card: they are its rows now.
  assert.ok(!labels(docMenuItems(doc({ onToolPage: toolPage, card }))).includes('All briefs for Copperell Home'), 'not in ⋯')
  assert.equal(portals(doc({ onStartFresh: noop, card })).fresh, null, 'not in Portals')
  assert.match(line(doc({ card })), /data-testid="plate"[^>]*aria-haspopup="dialog" aria-expanded="false"/, 'the plate opens the card')
  // Its source has the card's rows, How it works and the picker (Ideation's New from a brief or research…; the model is tests/toolCard.test.ts).
  const src = readFileSync('src/frame/ToolCard.tsx', 'utf8')
  for (const want of ['data-testid="card-new"', 'data-testid="card-all"', 'data-testid="card-how"', 'card.pickLabel', 'data-testid="how-it-works"']) assert.ok(src.includes(want), want)
})

test('the plate wears an amber dot when another of this client\'s documents in the tool needs you, and says why', () => {
  const card = (docs: { path: string; title: string; updatedAt: string; needsYou?: boolean }[]) =>
    ({ client: 'Copperell Home', current: 'b1', docs, ago: () => 'now', onOpen: noop, onNew: noop, onAll: noop })
  const at = '2026-12-01T10:00:00Z'
  const calm = line(doc({ card: card([{ path: 'b1', title: 'This one', updatedAt: at, needsYou: true }]) }))
  assert.doesNotMatch(calm, /fr-plate-dot/, 'the open brief\'s own need is on the line, not the plate')
  const waits = line(doc({ card: card([{ path: 'b1', title: 'This one', updatedAt: at }, { path: 'b2', title: 'Another', updatedAt: at, needsYou: true }]) }))
  assert.match(waits, /class="fr-plate-dot"/, 'the dot')
  assert.match(waits, /data-testid="plate"[^>]*aria-label="Brief: 1 other brief needs you"/, 'its words, for a screen reader')
  assert.match(waits, /data-testid="plate"[^>]*title="1 other brief needs you\. /, 'and on hover')
})

test('the client chip is the same in the studio and the Production Tool: one monogram rule, one colour (UAT 2026-12-04)', async () => {
  const shared = await import('../src/shell/agency/clients.ts')
  const desk = await import('../src/shell/nui/deskData.ts')
  const model = await import('../src/shell/landing/model.ts')
  assert.equal(shared.initialsOf('1wk'), '1W', 'one word: its first two characters, as the desk shows')
  assert.equal(shared.initialsOf('Halden Hardware'), 'HH')
  assert.equal(model.initialsOf, shared.initialsOf, 'the desk reads the shared rule')
  assert.equal(desk.clientLook, shared.clientLook, 'and the shared colour')
  assert.deepEqual(shared.clientLook('cli_838ff13f', '1wk'), shared.hashLook('cli_838ff13f'), 'no registry entry: the hashed colour')
  const chip = readFileSync('../production-tool/web/src/ui/shell/ShellBar.tsx', 'utf8')
  assert.match(chip, /import \{ clientLook, initialsOf \} from '@napkin\/app\/shell\/agency\/clients'/, 'Production imports the same two')
  assert.match(chip, /const mono = initialsOf\(client\.name\)/)
  assert.match(chip, /style=\{\{ background: look\.cl, color: look\.ink \}\}/, 'and wears the colour')
})

test('on the studio\'s glass the bottom line takes the strong tint, so its words read over a light page in dark mode (UAT 2026-12-04)', () => {
  const css = readFileSync('src/components/chrome.css', 'utf8')
  assert.match(css, /\.ch-doc-glass \.ch-footer\.fr-line \{ background: var\(--glass-strong\); \}/)
})
