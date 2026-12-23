// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// An app's page is one long inline script, and a second `function x(){}` in
// the same scope silently replaces the first: the Research Tool's Search more
// ran the inspector's askAgain, which does nothing on the report (UAT,
// 2026-12-10; features/research-search-more). Every template's inline scripts
// are parsed, and a name declared twice in one scope fails here.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

function repo(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6 && !existsSync(join(dir, 'server', 'napkin')); i++) dir = dirname(dir)
  return dir
}

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return f === 'node_modules' || f === 'example' ? [] : pages(p)
    return f.endsWith('.html') ? [p] : []
  })
}

/** Each inline script that runs as JavaScript, with the line it starts on. */
function scripts(html: string): { code: string; line: number }[] {
  const out: { code: string; line: number }[] = []
  const re = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g
  for (let m; (m = re.exec(html)); ) {
    const type = /\btype=["']?([^"'\s>]+)/.exec(m[1])?.[1] ?? ''
    if (type && !/javascript|module/i.test(type)) continue
    out.push({ code: m[2], line: html.slice(0, m.index + m[0].indexOf('>') + 1).split('\n').length - 1 })
  }
  return out
}

/** Function names declared more than once directly in one scope (a script, or a function's body). */
function duplicates(code: string, line0: number): string[] {
  const sf = ts.createSourceFile('page.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const found: string[] = []
  const scope = (statements: ts.NodeArray<ts.Statement>) => {
    const at = new Map<string, number[]>()
    for (const s of statements) {
      if (ts.isFunctionDeclaration(s) && s.name) {
        const n = sf.getLineAndCharacterOfPosition(s.getStart(sf)).line + 1 + line0
        at.set(s.name.text, [...(at.get(s.name.text) ?? []), n])
      }
    }
    for (const [name, lines] of at) if (lines.length > 1) found.push(`${name} (lines ${lines.join(', ')})`)
  }
  const walk = (n: ts.Node) => {
    if (ts.isFunctionLike(n) && 'body' in n && n.body && ts.isBlock(n.body as ts.Node)) scope((n.body as ts.Block).statements)
    ts.forEachChild(n, walk)
  }
  scope(sf.statements)
  walk(sf)
  return found
}

test('no template declares the same function twice in one scope', () => {
  const root = join(repo(), 'app', 'templates')
  const files = pages(root)
  assert.ok(files.length >= 4, `templates found: ${files.length}`)
  const bad = files.flatMap(f => {
    const html = readFileSync(f, 'utf8')
    return scripts(html).flatMap(s => duplicates(s.code, s.line).map(d => `${relative(root, f)}: ${d}`))
  })
  assert.deepEqual(bad, [], `a later declaration silently replaces the earlier one:\n${bad.join('\n')}`)
})

test('the guard sees a duplicate, and not two functions of one name in different scopes', () => {
  assert.deepEqual(duplicates('function a(){}\nfunction a(){}', 0), ['a (lines 1, 2)'])
  assert.deepEqual(duplicates('function a(){ function b(){} }\nfunction c(){ function b(){} }', 0), [])
  assert.deepEqual(duplicates('(function(){ function x(){}\n function x(){} })()', 10), ['x (lines 11, 12)'])
})
