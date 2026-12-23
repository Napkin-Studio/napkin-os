// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Brief page's own injection sinks (features/brief-lost-drafts.clan, WP01):
// a part's stored type (field_styles) passes an allowlist before it reaches
// style="…"; a source link prints as a link only for http, https and mailto;
// an asset's name is encoded into its address; esc() escapes the single quote;
// an exported picture is an inlined image or nothing; and every export document
// runs no script but the host's legibility check, pinned by its hash. The
// brief's own functions are lifted out of its script and run on their own.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

function templates(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const t = join(dir, 'templates')
    if (existsSync(join(t, 'shared', 'clan-fields.html'))) return t
    dir = dirname(dir)
  }
  return join(process.cwd(), 'templates')
}
const TPL = templates()
const BM = readFileSync(join(TPL, 'brief-maker/index.html'), 'utf8')

function balanced(src: string, start: number): number {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue }
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  throw new Error('unbalanced')
}
// The brief's main script (the first declaration of a name wins: the brand chip's own esc is a separate script).
function fn(name: string): string {
  const at = BM.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `function ${name} is in the page`)
  return BM.slice(at, balanced(BM, BM.indexOf('{', at)))
}
function line(prefix: string): string {
  const at = BM.indexOf(prefix)
  assert.ok(at >= 0, `${prefix} is in the page`)
  return BM.slice(at, BM.indexOf('\n', at))
}

type Ctx = Record<string, unknown>
function lift(names: string[], extra: Ctx = {}, vars: string[] = []): Ctx {
  const ctx: Ctx = { clanScheme: 'clan://localhost', ...extra }
  vm.runInNewContext(
    ['function arr(v){ return Array.isArray(v)?v:[]; }', ...vars.map(line), ...names.map(fn),
      ...names.map(n => `this.${n}=${n};`), ...vars.map(v => `this.${v.split(/[ =]/)[1]}=${v.split(/[ =]/)[1]};`)].join('\n'),
    ctx)
  return ctx
}

test('esc escapes the single quote as well as & < > "', () => {
  const { esc } = lift(['esc']) as { esc: (s: unknown) => string }
  assert.equal(esc(`a'b"c<d>&`), 'a&#39;b&quot;c&lt;d&gt;&amp;')
  assert.equal(esc(null), '')
})

test('a hostile field style never reaches style="…"; good values do', () => {
  let styles: Record<string, unknown> = {}
  const c = lift(['esc', 'fieldStyle'], { get: (k: string) => (k === 'field_styles' ? styles : undefined) }) as { fieldStyle: (k: string) => string }
  styles = { insight: { color: 'red" onmouseover="x', font: 'x;background:url(//evil)', size: '12px" onclick="y' } }
  const st = c.fieldStyle('insight')
  assert.equal(st, '', 'every hostile value is dropped')
  const row = `<div class="val" style="${st}">`
  assert.doesNotMatch(row, /onmouseover|onclick|url\(/)
  styles = { insight: { color: '#1F3FBF', font: "Georgia, 'Times New Roman', serif", size: '14.5px' } }
  const ok = c.fieldStyle('insight')
  assert.match(ok, /^font-family:Georgia, &#39;Times New Roman&#39;, serif;font-size:14\.5px;color:#1F3FBF;$/)
  styles = { insight: { font: 'var(--serif)', color: 'rgb(0,0,0)' } }
  assert.equal(c.fieldStyle('insight'), 'font-family:var(--serif);', 'a colour that is not hex is dropped')
  styles = { insight: 'not an object' }
  assert.equal(c.fieldStyle('insight'), '')
  styles = null as unknown as Record<string, unknown>
  assert.equal(c.fieldStyle('insight'), '')
  // both places that draw a part use the allowlisted style
  assert.match(fn('fieldRow'), /var st=fieldStyle\(f\.key\)/)
  assert.match(BM, /styleOf:fieldStyle/)
})

test('a javascript: source prints as words, never as a link; https links', () => {
  const c = lift(['esc', 'safeUrl', 'exportSourcesList']) as { exportSourcesList: (c: unknown) => string; safeUrl: (u: unknown) => string }
  const html = c.exportSourcesList({ notes: [{ n: 1, name: 'Bad <b>', items: [
    { text: 'a', uri: 'javascript:alert(1)' },
    { text: '', uri: 'JaVaScRiPt:alert(2)' },
    { text: 'ok', uri: 'https://example.org/a?b=1' },
    { text: 'q', uri: 'https://example.org/"onmouseover="x' },
  ] }] })
  assert.doesNotMatch(html, /<a href="javascript/i)
  assert.equal((html.match(/<a /g) || []).length, 1, 'only the https source is a link')
  assert.match(html, /<a href="https:\/\/example\.org\/a\?b=1">/)
  assert.match(html, /javascript:alert\(1\)/, 'the bad address still shows, as words')
  assert.doesNotMatch(html, /"onmouseover/)
  assert.match(html, /Bad &lt;b&gt;/)
  assert.equal(c.safeUrl('mailto:a@b.ie'), 'mailto:a@b.ie')
  assert.equal(c.safeUrl('data:text/html,<script>'), '')
  assert.equal(c.safeUrl(' https://x.ie '), 'https://x.ie')
  // the screen's own source link goes through the same check
  assert.match(fn('sourcesHtml'), /safeUrl\(src\.uri\)/)
})

test('an asset named to break out of its attribute is encoded', () => {
  const c = lift(['esc', 'assetUrl']) as { assetUrl: (n: unknown) => string; esc: (s: unknown) => string }
  const url = c.assetUrl('a" onerror="x.png')
  assert.equal(url, 'clan://localhost/assets/a%22%20onerror%3D%22x.png')
  assert.doesNotMatch(`<img src="${c.esc(url)}">`, /" onerror/)
  assert.equal(c.assetUrl('kit/logo one.png'), 'clan://localhost/assets/kit/logo%20one.png', 'a folder in the name still resolves')
  assert.equal(c.assetUrl('../chain'), 'clan://localhost/assets/chain', 'a name cannot climb out of /assets/')
  for (const n of ['../../x', './../x', 'a/../../x', '%2e%2e/x', '...'])
    assert.ok(new URL(c.assetUrl(n).replace('clan://localhost', 'http://h')).pathname.startsWith('/assets/'), n)
  // the pictures on the sheet escape their address too
  assert.match(fn('renderBoards'), /'<img src="'\+esc\(url\)\+'"/)
})

test('a picture can be named and given a role, and its caption is escaped wherever it shows (UAT 2026-12-21 R15)', () => {
  const { picName } = lift(['picName']) as { picName: (a: unknown) => string }
  assert.equal(picName({ name: 'a1.png', label: 'cat-004.png', caption: 'Bamboo slat wall' }), 'Bamboo slat wall')
  assert.equal(picName({ name: 'a1.png', label: 'cat-004.png' }), 'cat-004.png')
  assert.equal(picName({ name: 'a1.png' }), 'a1.png')
  assert.equal(picName(null), '')
  const r = fn('renderBoards')
  // The card asks what it is and what it is for, and keeps both with the picture; taking it out still asks first.
  assert.match(r, /class="caption"/)
  assert.match(r, /class="prole"/)
  assert.match(r, /cur\.caption=c/)
  assert.match(r, /cur\.role=r/)
  assert.match(r, /Yes, take it out/)
  // Every caption and role is escaped: in the alt, the input's value, the role chip and the name.
  assert.match(r, /alt="'\+esc\(a\.caption\|\|''\)\+'"/)
  assert.match(r, /value="'\+esc\(a\.caption\|\|''\)\+'"/)
  assert.match(r, /'<b class="role">'\+esc\(a\.role\)/)
  assert.doesNotMatch(r, /\+a\.(caption|role)\+/)
})

test('an exported picture is an inlined image or nothing', () => {
  const c = lift(['dataImage']) as { dataImage: (u: unknown) => string }
  assert.equal(c.dataImage('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA')
  assert.equal(c.dataImage('javascript:alert(1)'), '')
  assert.equal(c.dataImage('data:text/html;base64,AAAA'), '')
  assert.equal(c.dataImage('https://x.ie/a.png'), '')
  assert.match(fn('buildPlainExportHTML'), /images\.filter\(function\(im\)\{ return dataImage\(im\.src\); \}\)/)
  assert.match(fn('buildPlainExportHTML'), /logos\.filter\(function\(l\)\{ return dataImage\(l\.src\); \}\)/)
  assert.match(fn('sheetDoc'), /dataImage\(b\.src\)\?'<img src="'\+esc\(dataImage\(b\.src\)\)/)
})

test('every export document carries the CSP and no script of its own', () => {
  for (const name of ['buildPlainExportHTML', 'buildGridExportHTML', 'sheetDoc']) {
    assert.match(fn(name), /<meta charset="UTF-8">'\+EXPORT_CSP\+'<title>/, `${name} puts the policy first in <head>`)
    assert.doesNotMatch(fn(name), /<script/i, `${name} writes no script`)
  }
  // sheetDoc run for real, with a hostile picture and a hostile source
  const c = lift(['esc', 'safeUrl', 'dataImage', 'exportSourcesList', 'fitVars', 'sheetDoc'], {
    IC: { doc: '<svg></svg>' }, SHEET_PRINT_CSS: '', SHEET_DOC_CSS: '',
    sheetCells: () => '<div class="row">x</div>',
  }, ['var EXPORT_CSP=']) as { sheetDoc: (ctx: unknown, pages: unknown) => string }
  const doc = c.sheetDoc({
    project: 'P', boards: [{ src: 'javascript:alert(1)', label: 'x" onerror="y' }, { src: 'data:image/png;base64,AA', label: 'ok' }],
    logos: [{ src: 'javascript:1', alt: 'L' }], sources: [[{ n: 1, name: 'S', items: [{ text: 't', uri: 'javascript:alert(3)' }] }]],
  }, [[1, 'boards']])
  assert.match(doc, /<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-[A-Za-z0-9+/=]+'; object-src 'none'; base-uri 'none'; form-action 'none'">/)
  assert.doesNotMatch(doc, /<script/i)
  assert.doesNotMatch(doc, /src="javascript/i)
  assert.doesNotMatch(doc, /href="javascript/i)
  assert.doesNotMatch(doc, /" onerror="/)
  assert.equal((doc.match(/<img /g) || []).length, 1, 'only the inlined picture is drawn')
})

test("the policy's hash is the host's legibility check, so that one script still runs", () => {
  const rs = readFileSync(join(TPL, '..', '..', 'crates/napkin-host/src/export.rs'), 'utf8')
  const m = /const LEGIBLE: &str = r#"<script data-napkin-legible>([\s\S]*?)<\/script>"#;/.exec(rs)
  assert.ok(m, 'the host still splices its legibility script into exports')
  const hash = createHash('sha256').update(m![1], 'utf8').digest('base64')
  assert.ok(BM.includes(`'sha256-${hash}\\'`), `EXPORT_CSP pins the host's script (sha256-${hash}); update it with the host`)
})
