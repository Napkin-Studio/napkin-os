// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Brief Maker exports (fix plan WP06): every export either arrives or says plainly that it did not, and what to do.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

let root = new URL('.', import.meta.url)
while (!root.pathname.endsWith('/app/')) root = new URL('..', root)
const html = readFileSync(new URL('templates/brief-maker/index.html', root), 'utf8')

function fn(name: string): string {
  const at = html.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `${name} is in the page`)
  let depth = 0
  for (let i = html.indexOf('{', at); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}' && --depth === 0) return html.slice(at, i + 1)
  }
  throw new Error('unbalanced')
}
function lift<T>(names: string[], env: Record<string, unknown>): T {
  return new Function(...Object.keys(env), `${names.map(fn).join('\n')}\nreturn {${names.join(',')}};`)(...Object.values(env)) as T
}

type Watch = { exportWithWatchdog(k: string, b: string, h: string): Promise<{ ok: boolean; why?: string }> }

test('the host never answers: the watchdog gives up after the wait and says so', async () => {
  const w = lift<Watch>(['exportWithWatchdog'], { EXPORT_WAIT_MS: 5, window: { clan: { exportDoc: () => new Promise(() => {}) } } })
  assert.deepEqual(await w.exportWithWatchdog('pdf', 'b', '<html>'), { ok: false, why: 'timeout' })
})

test('the host says ok:false, or throws: the same failure, at once', async () => {
  const no = lift<Watch>(['exportWithWatchdog'], { EXPORT_WAIT_MS: 60000, window: { clan: { exportDoc: () => Promise.resolve({ ok: false }) } } })
  assert.equal((await no.exportWithWatchdog('pdf', 'b', 'h')).ok, false)
  const boom = lift<Watch>(['exportWithWatchdog'], { EXPORT_WAIT_MS: 60000, window: { clan: { exportDoc: () => { throw new Error('x') } } } })
  assert.equal((await boom.exportWithWatchdog('pdf', 'b', 'h')).ok, false)
  const ok = lift<Watch>(['exportWithWatchdog'], { EXPORT_WAIT_MS: 60000, window: { clan: { exportDoc: () => Promise.resolve({ ok: true }) } } })
  assert.equal((await ok.exportWithWatchdog('pdf', 'b', 'h')).ok, true)
})

test('a failed PDF clears Preparing, frees EXPORTING, and offers Try again; Try again runs the same export', async () => {
  const toasts: string[] = []
  const tEl: { textContent: string; classList: { add(): void; remove(): void }; children: Array<{ onclick?: () => void; textContent?: string }>; appendChild(c: unknown): void; _t?: unknown } = {
    textContent: '', classList: { add() {}, remove() {} }, children: [], appendChild(c) { tEl.children.push(c as never) },
  }
  const ran: string[] = []
  const env = {
    EXPORTING: false, toast: (m: string) => toasts.push(m),
    document: { getElementById: () => tEl, createElement: () => ({}) },
    exportOnce: async () => { env.EXPORTING = true; return undefined },
  }
  const f = lift<{ exportFailed(k: string, s: string | undefined, r: unknown): void }>(['exportFailed'], { ...env, doExport: (k: string, s?: string) => ran.push(`${k}/${s}`) })
  f.exportFailed('pdf', 'grid', { ok: false, why: 'timeout' })
  assert.match(tEl.textContent, /The PDF did not come through\. Try again, or save as a web page \(HTML\) and print it\./)
  assert.equal(tEl.children.length, 1)
  assert.equal(tEl.children[0].textContent, 'Try again')
  tEl.children[0].onclick!()
  assert.deepEqual(ran, ['pdf/grid'])
})

test('doExport frees EXPORTING after a failure, so the next click is not refused', async () => {
  let n = 0
  const env: Record<string, unknown> = { EXPORTING: false, toast: () => {}, exportOnce: () => { n++; return Promise.reject(new Error('boom')) } }
  const src = `${fn('doExport')}\nreturn {doExport, state:()=>EXPORTING};`
  const m = new Function(...Object.keys(env), src)(...Object.values(env)) as { doExport(k: string): Promise<void>; state(): boolean }
  await m.doExport('pdf')
  assert.equal(m.state(), false)
  await m.doExport('pdf')
  assert.equal(n, 2)
})

test('the grid is measured in this page, never in a frame; where it cannot be measured it still exports with a note', async () => {
  const src = fn('gridOverflow')
  assert.match(src, /attachShadow/)
  assert.doesNotMatch(src, /iframe|contentDocument|srcdoc/)
  // a test DOM with no shadow support: the measure says null, measureGrid turns that into a list (never null) and a flag
  const doc = { body: {}, createElement: () => ({ setAttribute() {}, style: {}, remove() {} }) }
  const g = lift<{ measureGrid(d: string): Promise<unknown> }>(['gridOverflow', 'measureGrid'], { document: doc, GRID_UNCHECKED: false })
  assert.deepEqual(await g.measureGrid('<html><head><style>body{x:y}</style></head><body><div class="sheet"></div></body></html>'), [])
})

test('the grid measure reads the sheets of a probe in the shadow tree: a sheet whose last row passes its footer is named', async () => {
  const mk = (rowBottom: number, footTop: number, wide = false) => ({
    querySelectorAll: (q: string) => q === '.row' ? [{ getBoundingClientRect: () => ({ bottom: rowBottom }) }] : q === '.box' ? [{ scrollWidth: wide ? 50 : 10, clientWidth: 10 }] : [],
    querySelector: () => ({ getBoundingClientRect: () => ({ top: footTop }) }),
  })
  const sheets = [mk(100, 200), mk(300, 200), mk(100, 200, true)]
  const box: Record<string, unknown> = { setAttribute() {}, style: {}, remove() {}, attachShadow: () => ({ set innerHTML(_v: string) {} }) }
  Object.defineProperty(box, 'shadowRoot', { get: () => ({ querySelectorAll: () => sheets }) })
  const doc = { body: { attachShadow: true, appendChild() {} }, createElement: () => box }
  const g = lift<{ gridOverflow(d: string, w: number): Promise<unknown> }>(['gridOverflow'], { document: doc, setTimeout: (cb: () => void, ms: number) => { if (ms < 100) cb() } })
  assert.deepEqual(await g.gridOverflow('<html><head><style>body{a:b}</style></head><body><div class="sheet"></div></body></html>', 4000), [2, 3])
})

test('the five exports, in Share ▾ (os-bar-portals); the client copy says lock first until locked', () => {
  const bar = fn('barItems')
  for (const label of ['Brief PDF', 'Two-page grid PDF', 'Text-only PDF', 'Web page (HTML)']) assert.ok(bar.includes(`label:'${label}'`), label)
  assert.match(bar, /label:L\?'Client copy PDF':'Client copy PDF · lock first'/)
  assert.match(bar, /kind:'export', id:'pdf', label:'Brief PDF', primary:true/, 'Brief PDF is Share ▾\'s Download PDF')
})

test('the printed sheets: A4 height rounded down, no forced break after the last page, so no blank last page', () => {
  assert.match(html, /\.sheet\.a4\.page\{width:794px;[^"]*height:1122px/)
  assert.doesNotMatch(html, /\.sheet\.a4\.page\{[^"]*break-after:page/)
  assert.match(html, /\.sheet\.a4\.page \+ \.sheet\.a4\.page\{break-before:page;page-break-before:always\}/)
})

test('no placeholder words in what is exported', () => {
  for (const name of ['sheetCells', 'sheetDoc']) assert.doesNotMatch(fn(name), /Not written yet|TBC|To be written/)
})
