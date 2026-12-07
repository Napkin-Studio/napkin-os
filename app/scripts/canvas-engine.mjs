// Production's canvas engine (production-tool/canvas-engine) for an app page (feature ideation-board, slice
// ideation-canvas-spike; docs/ideation/BUILD-PLAN.md §9): the engine's own sources, bundled by esbuild into one
// classic script that sets `NapkinCanvasEngine`, for the app frame (crates/napkin-host/src/frame.rs FRAME_CSP: inline
// scripts only; no workers, WebAssembly, network or eval).
//
//   node scripts/canvas-engine.mjs           the page's slice (what make_ideation inlines at <!-- @napkin:canvas-engine -->),
//                                            written to templates/shared/canvas-engine.gen.js (git-ignored build output)
//   node scripts/canvas-engine.mjs --full    the whole engine without src/checkpoint (zstd-wasm): sizes and the scan only
//
// The slice is what the Ideation page uses: a bound link's route from the two ends' boxes (render/links.ts linkRoute) and
// where a dropped card lands clear of the others (boards/sizing.ts nearestFree), with the board rules beside them. Its
// only third-party code is rbush and quickselect (MIT, in production-tool/canvas-engine/package-lock.json). Widening it
// is one line in SLICE.
//
// The bundle is refused when it reaches WebAssembly, a Worker, fetch, eval or the Function constructor. Exit 3: the
// engine's dependencies are not installed here (`npm ci --omit=dev` in production-tool/canvas-engine); make_ideation
// then packs the page without the engine and the page lays out and places on its own.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

/** app/, found from wherever this module runs (the tests bundle it into a temporary directory under app/tests/). */
function appDir() {
  let d = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const pj = join(d, 'package.json')
    if (existsSync(pj) && JSON.parse(readFileSync(pj, 'utf8')).name === 'napkin-studio-os') return d
    const up = dirname(d)
    if (up === d) throw new Error('canvas-engine.mjs: app/package.json not found above ' + fileURLToPath(import.meta.url))
    d = up
  }
}

export const APP = appDir()
export const ENGINE = join(APP, '../production-tool/canvas-engine')
export const OUT = join(APP, 'templates/shared/canvas-engine.gen.js')
export const GLOBAL = 'NapkinCanvasEngine'

/** What the page takes from the engine, by module (src/…). */
export const SLICE = {
  'render/links': ['linkRoute', 'linkPorts', 'routeBetween', 'BLOCKS'],
  'model/bounds': ['recordBounds', 'unionRects'],
  'boards/sizing': ['nearestFree', 'placeInBoard', 'growToHold', 'BlockerIndex', 'overlaps'],
  'boards/arrange': ['tidy'],
}

/** What the frame forbids, as it would appear in the bundle. */
export const FORBIDDEN = [
  ['WebAssembly', /\bWebAssembly\b/],
  ['new Worker', /\bnew\s+(?:Shared)?Worker\b/],
  ['importScripts', /\bimportScripts\b/],
  ['fetch(', /\bfetch\s*\(/],
  ['XMLHttpRequest', /\bXMLHttpRequest\b/],
  ['eval(', /\beval\s*\(/],
  ['Function(', /\bFunction\s*\(/],
]

/** Every forbidden thing the code holds, with a little context each. */
export function scan(code) {
  const hits = []
  for (const [name, re] of FORBIDDEN) {
    const g = new RegExp(re.source, 'g')
    let m
    while ((m = g.exec(code))) hits.push({ name, at: code.slice(Math.max(0, m.index - 60), m.index + 40) })
  }
  if (/<\/script/i.test(code)) hits.push({ name: '</script', at: '' })
  return hits
}

export class MissingDeps extends Error {}

/** The bundle: { code, bytes, gzip, inputs: [[module, bytes]] }. full: the whole engine without src/checkpoint. */
export async function bundle({ full = false } = {}) {
  if (!existsSync(join(ENGINE, 'node_modules/rbush/package.json'))) {
    throw new MissingDeps(`the canvas engine's dependencies are not installed: run \`npm ci --omit=dev\` in ${ENGINE}`)
  }
  const src = join(ENGINE, 'src')
  const contents = full
    ? readFileSync(join(src, 'index.ts'), 'utf8').split('\n').filter(l => /^export \* from '\.\//.test(l) && !l.includes('checkpoint')).join('\n')
    : Object.entries(SLICE).map(([mod, names]) => `export { ${names.join(', ')} } from './${mod}'`).join('\n')
  // esbuild is loaded here, not at the top: where app/node_modules is not installed (the Rust CI job runs the packer) that is
  // the same as the engine's dependencies missing, exit 3, and the page is packed without the engine.
  let build
  try {
    ;({ build } = await import('esbuild'))
  } catch (e) {
    throw new MissingDeps('esbuild is not installed in app/: ' + String(e && e.message).split('\n')[0])
  }
  let r
  try {
    r = await build({
      stdin: { contents, resolveDir: src, sourcefile: full ? 'engine-without-checkpoint.ts' : 'page-slice.ts', loader: 'ts' },
      bundle: true,
      write: false,
      format: 'iife',
      globalName: GLOBAL,
      platform: 'browser',
      target: 'es2020',
      minify: true,
      charset: 'ascii',
      metafile: true,
      logLevel: 'silent',
      banner: { js: `/* Production's canvas engine (production-tool/canvas-engine)${full ? ', without src/checkpoint' : ': the slice an app page uses'}. Built by app/scripts/canvas-engine.mjs; do not edit. */` },
    })
  } catch (e) {
    if (/Could not resolve/.test(String(e && e.message))) throw new MissingDeps(String(e.message))
    throw e
  }
  const code = r.outputFiles[0].text
  const out = Object.values(r.metafile.outputs)[0]
  const inputs = Object.entries(out.inputs)
    .map(([k, v]) => [k.replace(/^.*node_modules\//, '').replace(/^.*canvas-engine\//, ''), v.bytesInOutput])
    .sort((a, b) => b[1] - a[1])
  return { code, bytes: Buffer.byteLength(code), gzip: gzipSync(code, { level: 9 }).length, inputs }
}

const kb = n => (n / 1024).toFixed(1) + ' KB'

async function main() {
  const full = process.argv.includes('--full')
  let b
  try {
    b = await bundle({ full })
  } catch (e) {
    if (e instanceof MissingDeps) {
      console.error('canvas-engine: ' + e.message)
      process.exit(3)
    }
    throw e
  }
  const hits = scan(b.code)
  console.log(`canvas-engine${full ? ' (whole, without src/checkpoint)' : ''}: ${kb(b.bytes)} minified, ${kb(b.gzip)} gzipped`)
  if (full) {
    for (const [m, n] of b.inputs.slice(0, 12)) console.log(`  ${kb(n).padStart(9)}  ${m}`)
    for (const h of hits) console.log(`  holds ${h.name}: …${h.at}…`)
    return
  }
  if (hits.length) {
    for (const h of hits) console.error(`canvas-engine: the bundle holds ${h.name}: …${h.at}…`)
    process.exit(1)
  }
  const prev = existsSync(OUT) ? readFileSync(OUT, 'utf8') : null
  if (prev !== b.code) writeFileSync(OUT, b.code)
  console.log(`  ${prev === b.code ? 'unchanged' : 'wrote'} ${OUT}`)
}

if (process.argv[1] && /canvas-engine\.mjs$/.test(process.argv[1])) await main()
