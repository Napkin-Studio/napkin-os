// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the tour content keeps the owner's shape, points
// only at hooks that exist as contracts, and carries no real client or person names.

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { STILLS, TOURS } from '../src/tour/content'
import { FRAME_HOOKS, KNOWN_ATTRS, PROD_HOOKS, SHELL_TESTIDS } from '../src/tour/hooks'
import type { Chapter, Step, TourId } from '../src/tour/types'

const ids = Object.keys(TOURS) as TourId[]
const steps = (id: TourId): { where: string; s: Step }[] => {
  const t = TOURS[id]
  return [
    ...t.quick.map((s, i) => ({ where: `${id} quick ${i + 1} (${s.id})`, s })),
    ...t.pro.flatMap((c: Chapter) => c.steps.map(s => ({ where: `${id} pro ${c.id}/${s.id}`, s }))),
  ]
}
const everyStep = ids.flatMap(steps)

// The real names of the mock's screenshots: none may reach the content, the stills script or any picture's words.
// The made-up cast is client Kestrel Oat, agency Wrenfield Creative, person Orla Fennick.
const DENIED = ['K1 Performance', 'Keith McCabe', 'Greystones', 'Brúach', 'Bruach', 'Become Yourself', 'One Week. Your Company',
  'Marl and Maker', 'Just Say OK', 'Produce Table']

test('six tours, with the owner\'s step counts', () => {
  assert.deepEqual(ids.sort(), ['brief', 'deck', 'ideation', 'prod', 'research', 'welcome'])
  const quick = Object.fromEntries(Object.values(TOURS).map(t => [t.id, t.quick.length]))
  assert.deepEqual(quick, { welcome: 11, brief: 11, research: 10, ideation: 9, deck: 10, prod: 11 })
  const pro = Object.fromEntries(Object.values(TOURS).map(t => [t.id, t.pro.length]))
  assert.deepEqual(pro, { welcome: 0, brief: 6, research: 4, ideation: 5, deck: 3, prod: 5 })
  assert.equal(TOURS.welcome.name, 'Napkin Studio')
})

test('every tool\'s quick tour has a Portals step and a way out (Share, or Export for Deck Maker)', () => {
  for (const id of ['brief', 'research', 'ideation', 'deck', 'prod'] as const) {
    const q = TOURS[id].quick
    assert.ok(q.some(s => /portals/.test(s.id)), `${id}: a Portals step`)
    // The mock's Deck tour has no Share step: a deck leaves by its own Export (deck.export) step.
    assert.ok(q.some(s => /^(send|share|export)$/.test(s.id)), `${id}: a Share or Export step`)
  }
  assert.ok(TOURS.welcome.quick.some(s => s.id === 'send' && s.target?.sel.includes('[data-testid="share"]')))
})

test('ids are kebab-case and unique within their tour or chapter', () => {
  for (const id of ids) {
    const t = TOURS[id]
    const lists: [string, readonly Step[]][] = [[`${id} quick`, t.quick], ...t.pro.map((c): [string, readonly Step[]] => [`${id} pro ${c.id}`, c.steps])]
    for (const [where, list] of lists) {
      const seen = new Set<string>()
      for (const s of list) {
        assert.match(s.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${where}: ${s.id}`)
        assert.ok(!seen.has(s.id), `${where}: duplicate step id ${s.id}`)
        seen.add(s.id)
      }
    }
    const chapters = t.pro.map(c => c.id)
    assert.equal(new Set(chapters).size, chapters.length, `${id}: chapter ids unique`)
    for (const c of t.pro) {
      assert.match(c.id, /^[a-z0-9]+(-[a-z0-9]+)*$/)
      assert.ok(c.title && c.desc && c.steps.length > 0, `${id}/${c.id}: title, desc and steps`)
    }
  }
})

test('every step has words; only the welcome card has no target', () => {
  for (const { where, s } of everyStep) {
    assert.ok(s.title.trim() && s.text.trim(), `${where}: title and text`)
    assert.ok(!/\s$/.test(s.text) && !/^\s/.test(s.text), `${where}: no stray space around the text`)
    if (s.card) assert.equal(where, 'welcome quick 1 (welcome)')
    else if (!s.target) assert.ok(s.still, `${where}: no target, so a picture`)
  }
  assert.equal(everyStep.filter(x => x.s.help).length, 1, 'one step points at the Help pill')
  assert.equal(TOURS.welcome.quick.at(-1)?.help, true)
})

test('every step with a picture has a rectangle inside 1280x800, and a bubble that fits', () => {
  for (const { where, s } of everyStep) {
    if (s.card) continue
    assert.ok(s.still, `${where}: a still`)
    assert.ok(STILLS[s.still], `${where}: still ${s.still} is in STILLS`)
    const r = s.r
    assert.ok(r, `${where}: a highlight rectangle`)
    assert.ok(r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.x + r.w <= 1280 && r.y + r.h <= 800, `${where}: r inside 1280x800 ${JSON.stringify(r)}`)
    assert.ok(s.b && s.b.x >= 0 && s.b.y >= 0 && s.b.x < 1280 && s.b.y < 800, `${where}: bubble corner on the still`)
    assert.ok((s.bw ?? 340) >= 200 && s.b.x + (s.bw ?? 340) <= 1300, `${where}: bubble width`)
  }
  assert.ok(TOURS.welcome.quick[0].still, 'the welcome card sits on the desk picture')
})

test('STILLS: every entry has a path, alt words and is used; there are 49', () => {
  const used = new Set(everyStep.map(x => x.s.still).filter(Boolean))
  assert.equal(Object.keys(STILLS).length, 49)
  for (const [id, st] of Object.entries(STILLS)) {
    assert.equal(st.src, `/tours/stills/${id}.jpg`)
    assert.ok(st.alt.length >= 10 && !/\.jpg|\.png/.test(st.alt), `${id}: alt in plain words`)
    assert.ok(used.has(id) || id === 'm-form', `${id} is used by a step`)
  }
})

// A selector is one of the registered hooks, a known contract attribute, a shell test id, or the new-document button.
// 'lock' is registered for Brief Maker only; Research and the welcome reach the lock through the [data-clf-lock] fallback.
const hookIds = (id: TourId): readonly string[] => id === 'prod' ? PROD_HOOKS : id === 'welcome' ? ['booth', 'lock'] : FRAME_HOOKS[({ brief: 'brief-maker', research: 'campaign-research', ideation: 'ideation', deck: 'deck-maker' } as const)[id]]

test('every selector is a registered hook, a known attribute or a shell test id, in the right place', () => {
  const tools = ['brief', 'research', 'ideation', 'deck', 'prod']
  for (const id of ids) {
    const hooks = hookIds(id)
    for (const { where, s } of steps(id)) {
      if (!s.target) continue
      assert.ok(s.target.sel.length > 0, `${where}: a selector`)
      if (s.target.union) assert.ok(s.target.sel.length > 1, `${where}: union needs several`)
      for (const sel of s.target.sel) {
        const m = [...sel.matchAll(/\[data-(tour|testid)="([^"]+)"\]/g)]
        const rest = sel.replace(/\[data-(tour|testid|tool)="[^"]+"\]/g, '').trim()
        if (m.length === 0) { assert.ok((KNOWN_ATTRS as readonly string[]).includes(sel.slice(1, -1)), `${where}: unknown selector ${sel}`); continue }
        assert.equal(rest, '', `${where}: unexpected selector text in ${sel}`)
        for (const [, kind, name] of m) {
          if (kind === 'testid') assert.ok((SHELL_TESTIDS as readonly string[]).includes(name) || name === 'tool-page', `${where}: ${name} is a shell test id`)
          else {
            assert.equal(s.target.in, id === 'prod' ? 'page' : 'frame', `${where}: a hook is in the ${id === 'prod' ? 'page' : 'frame'}`)
            assert.ok(hooks.includes(name) || name === 'lock', `${where}: ${name} is a hook of ${id}`)
          }
        }
        if (/data-tool=/.test(sel)) assert.ok(tools.some(t => sel.includes(`data-tool="${t}"`)))
      }
      if (s.target.in === 'frame') assert.ok(s.target.sel.every(x => x.includes('data-tour') || x.startsWith('[data-clan') || x.startsWith('[data-clf') || x.startsWith('[data-sp') || x.startsWith('[data-view')), `${where}: frame selectors`)
      else assert.ok(s.target.sel.every(x => x.includes('data-testid') || x.includes('data-tour')), `${where}: page selectors`)
    }
  }
})

test('every hook the registry lists is used by some tour', () => {
  const used = new Set<string>()
  for (const { s } of everyStep) for (const sel of s.target?.sel ?? []) for (const m of sel.matchAll(/data-tour="([^"]+)"/g)) used.add(m[1])
  const all = [...new Set([...Object.values(FRAME_HOOKS).flat(), ...PROD_HOOKS])]
  const unused = all.filter(h => !used.has(h))
  assert.deepEqual(unused, [], 'registered hooks no step points at')
})

test('the made-up cast only: no real client or person names anywhere in the content, stills, script or this folder', () => {
  const blob = JSON.stringify({ TOURS, STILLS })
  for (const name of DENIED) assert.ok(!blob.toLowerCase().includes(name.toLowerCase()), `content mentions ${name}`)
  // npm test runs from app/ (tests/run.mjs bundles each test into a folder under tests/).
  const dir = join(process.cwd(), 'src/tour/content')
  const files = [...readdirSync(dir).map(f => join(dir, f)), join(process.cwd(), 'uat/tourStills.uat.ts')]
  for (const f of files) {
    const text = readFileSync(f, 'utf8').toLowerCase()
    for (const name of DENIED) assert.ok(!text.includes(name.toLowerCase()), `${f.split('/').pop()} mentions ${name}`)
  }
})
