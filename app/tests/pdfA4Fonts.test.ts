// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// features/pdf-a4-fonts (UAT 2026-12-11): the apps' PDFs print on A4 in the apps' own fonts.
// Research and the brief's text-only PDF came out US Letter; research's first page held only
// "Brand Clan updated"; the brief's grid and text-only PDFs printed in DejaVu, because they
// asked for fonts the server does not have; and source links ran past the right edge.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

let root = new URL('.', import.meta.url)
while (!root.pathname.endsWith('/app/')) root = new URL('..', root)
const CR = readFileSync(new URL('templates/campaign-research/index.html', root), 'utf8')
const BM = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')

function fn(html: string, name: string): string {
  const at = html.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `${name} is in the page`)
  let depth = 0
  for (let i = html.indexOf('{', at); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}' && --depth === 0) return html.slice(at, i + 1)
  }
  throw new Error('unbalanced')
}

// A small stand-in for the cloned report: a chip holding only the notice, and the report's text.
type Node = { sel: string[]; text: string; removed?: boolean; parent?: Node; remove(): void; closest(s: string): Node | null; readonly textContent: string }
function node(sel: string[], text: string, parent?: Node): Node {
  const n: Node = {
    sel, text, parent,
    remove() { n.removed = true },
    closest(s: string) { for (let p = n.parent; p; p = p.parent) if (p.sel.includes(s)) return p; return null },
    get textContent() { return kids.filter(k => k.parent === n && !k.removed).map(k => k.textContent).join('') + n.text },
  }
  return n
}
const kids: Node[] = []

test('the research PDF names A4 and leaves the Brand Clan notice, and its empty chip, off the page', () => {
  const chip = node(['.bcchip-wrap'], '')
  const upd = node(['[data-bc-upd]'], 'Brand Clan updated', chip)
  const other = node(['[data-bc-upd]'], 'Brand Clan updated', node(['.bcchip-wrap'], 'Research for Acme'))
  kids.push(upd, other)
  const all = [chip, upd, other]
  const clone = {
    querySelectorAll: (q: string) => q === '[data-bc-upd]' ? [upd, other] : [],
    get innerHTML() { return all.filter(n => !n.removed).map(n => n.text).join('|') },
  }
  const env = {
    $: (id: string) => id === 'doc' ? { cloneNode: () => clone } : id === 'cr-style' ? { textContent: '@media print{@page{margin:16mm}}' } : null,
    document: { createElement: () => ({}) },
    researchTitle: () => 'Acme research', esc: (s: string) => s,
  }
  const build = new Function(...Object.keys(env), `${fn(CR, 'buildExportHTML')}\nreturn buildExportHTML;`)(...Object.values(env)) as () => string
  const out = build()
  assert.ok(upd.removed && other.removed, 'every notice goes')
  assert.ok(chip.removed, 'a chip left empty goes with it')
  assert.ok(!other.parent!.removed, 'a chip with words of its own stays')
  assert.doesNotMatch(out, /Brand Clan updated/)
  assert.match(out, /<style>@page\{size:A4\}/, 'A4, ahead of the app’s own @page margin')
  assert.ok(out.indexOf('@page{size:A4}') < out.indexOf('@page{margin:16mm}'))
})

test('the brief’s grid PDF prints in Geist with its insight and single thought in Newsreader, on A4', () => {
  const css = (new Function(`${fn(BM, 'gridCss')}\nreturn gridCss();`))() as string
  assert.match(css, /@page\{size:A4;margin:0\}/)
  assert.match(css, /body\{[^}]*font-family:'Geist',/)
  assert.match(css, /\.big\{font-family:'Newsreader',Georgia,serif;font-weight:600\}/)
  assert.doesNotMatch(css, /font-family:'Helvetica Neue'/, 'no font the server lacks comes first')
})

test('the brief’s text-only PDF names A4, Geist and Newsreader, and wraps long source links', () => {
  const plain = fn(BM, 'buildPlainExportHTML')
  assert.match(plain, /@page\{size:A4;margin:20mm\}/)
  assert.match(plain, /body\{font-family:'Geist',[^}]*overflow-wrap:anywhere/)
  assert.match(plain, /h1\{font-family:'Newsreader',Georgia,serif/)
  assert.match(plain, /\.f p\.spp\{font-family:'Newsreader'/)
  assert.match(plain, /\.srcs li,\.srcs a,a\{overflow-wrap:anywhere/)
  assert.doesNotMatch(plain, /Georgia,'Times New Roman'|ui-sans-serif|system-ui/, 'no font the server lacks')
})

test('the research PDF leaves out Everything recorded, the request thread, gates and jobs: the report travels (UAT 2026-12-11, #40)', () => {
  const removed: string[] = []
  const part = (id: string) => ({ id, remove() { removed.push(id) } })
  const clone = {
    querySelectorAll: (q: string) => (q === '#records,#start,#gates,#jobs' ? ['records', 'start', 'gates', 'jobs'].map(part) : []),
    innerHTML: '<section id="report">The report</section>',
  }
  const env = {
    $: (id: string) => id === 'doc' ? { cloneNode: () => clone } : id === 'cr-style' ? { textContent: '' } : null,
    document: { createElement: () => ({}) }, researchTitle: () => 'Acme research', esc: (s: string) => s,
  }
  const out = (new Function(...Object.keys(env), `${fn(CR, 'buildExportHTML')}\nreturn buildExportHTML;`)(...Object.values(env)) as () => string)()
  assert.deepEqual(removed, ['records', 'start', 'gates', 'jobs'])
  assert.match(out, /The report/)
})
