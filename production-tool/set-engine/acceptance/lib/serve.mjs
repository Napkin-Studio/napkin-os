// The acceptance suites' web server: the one place that knows where the engine under test lives (the adapter).
//
// The frozen harnesses were written against the prototype's test page at /engine/run.html. They also import
// ./plans.js next to it (festival v1 and v2), /engine/plans.js, and round 1's page module ../rt/checks-r.mjs. So
// whatever the target, this server puts its page at /engine/run.html and those modules where the rounds look,
// and the harnesses run with their own code. Switching from the prototype to the package is `--target`.
//
//   prototype      the prototype's engine folder (SET_PROTOTYPE_DIR, default
//                  docs/production-tool/set/prototype/engine) with three (SET_THREE_DIR) and the repo's fonts
//   package        the package's dev harness (harness/serve.mjs `start({ port })`, harness/README.md), proxied
//                  so that /engine/run.html is its page; plans.js from harness/plans.js, or made from
//                  test/fixtures/festival-v1.json and festival-v2.json
//   url=<origin>   a harness page already being served at <origin>/ (same mapping as package)
//   dir=<path>     a static build of the harness: <path>/index.html is the page
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const ACCEPTANCE = path.resolve(HERE, '..')
export const PACKAGE = path.resolve(ACCEPTANCE, '..')
export const REPO = path.resolve(PACKAGE, '..', '..')

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.css': 'text/css', '.wasm': 'application/wasm', '.ktx2': 'image/ktx2',
}
const FONTS = {
  '/fonts/Geist.ttf': path.join(REPO, 'fonts', 'Geist', 'Geist[wght].ttf'),
  '/fonts/GeistMono.ttf': path.join(REPO, 'fonts', 'GeistMono', 'GeistMono[wght].ttf'),
}

function sendFile(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-store' })
    fs.createReadStream(file).pipe(res)
  })
}
const inside = (root, rel) => { const f = path.resolve(root, '.' + path.posix.normalize('/' + rel)); return f.startsWith(path.resolve(root)) ? f : null }

/** Festival v1 and v2 as the ES module the rounds import (`export const v1, v2`). */
function plansModule() {
  const own = path.join(PACKAGE, 'harness', 'plans.js')
  if (fs.existsSync(own)) return { file: own }
  const fx = (n) => path.join(PACKAGE, 'test', 'fixtures', `festival-${n}.json`)
  if (!fs.existsSync(fx('v1')) || !fs.existsSync(fx('v2'))) return null
  return { body: `export const v1 = ${fs.readFileSync(fx('v1'), 'utf8')}\nexport const v2 = ${fs.readFileSync(fx('v2'), 'utf8')}\n` }
}

/** Resolve --target into a request handler and a description (and a close for anything it started). */
export async function resolveTarget(spec = process.env.SET_TARGET || 'package') {
  if (spec === 'prototype') {
    const engine = path.resolve(process.env.SET_PROTOTYPE_DIR || path.join(REPO, 'docs', 'production-tool', 'set', 'prototype', 'engine'))
    const three = path.resolve(process.env.SET_THREE_DIR || [path.join(PACKAGE, 'node_modules', 'three'), path.join(engine, '..', 'node_modules', 'three')].find((d) => fs.existsSync(d)) || 'three-not-found')
    for (const [what, p] of [['prototype engine (SET_PROTOTYPE_DIR)', path.join(engine, 'run.html')], ['three (SET_THREE_DIR)', path.join(three, 'build', 'three.module.js')]]) {
      if (!fs.existsSync(p)) throw new Error(`target prototype: ${what} not found at ${p}`)
    }
    return {
      describe: `prototype ${engine} (three ${JSON.parse(fs.readFileSync(path.join(three, 'package.json'), 'utf8')).version})`,
      handle(req, res, u) {
        if (u.pathname.startsWith('/engine/')) { const f = inside(engine, u.pathname.slice('/engine'.length)); return f ? sendFile(res, f) : notFound(res) }
        if (u.pathname.startsWith('/node_modules/three/')) { const f = inside(three, u.pathname.slice('/node_modules/three'.length)); return f ? sendFile(res, f) : notFound(res) }
        if (FONTS[u.pathname]) return sendFile(res, FONTS[u.pathname])
        return notFound(res)
      },
      close: async () => {},
    }
  }
  if (spec.startsWith('dir=')) {
    const root = path.resolve(spec.slice(4))
    if (!fs.existsSync(path.join(root, 'index.html'))) throw new Error(`target ${spec}: no index.html`)
    const plans = plansModule()
    return {
      describe: `static harness build ${root}`,
      handle(req, res, u) {
        if (u.pathname === '/engine/run.html') return sendFile(res, path.join(root, 'index.html'))
        if (u.pathname === '/engine/plans.js' && plans) return plans.file ? sendFile(res, plans.file) : sendBody(res, plans.body, TYPES['.js'])
        const rel = u.pathname.startsWith('/engine/') ? u.pathname.slice('/engine'.length) : u.pathname
        const f = inside(root, rel); return f ? sendFile(res, f) : notFound(res)
      },
      close: async () => {},
    }
  }
  // package (the dev harness, started here) or url=<origin> (already running): both are proxied
  let origin, stop = async () => {}
  if (spec === 'package') {
    const serve = path.join(PACKAGE, 'harness', 'serve.mjs')
    if (!fs.existsSync(serve)) throw new Error(`target package: ${path.relative(REPO, serve)} does not exist yet (the port's dev harness; harness/README.md). Use --target prototype until it does.`)
    const { start } = await import(pathToFileURL(serve).href)
    const srv = await start({ port: 0, host: '127.0.0.1' })
    origin = new URL(srv.url).origin; stop = async () => { await srv.close() }
  } else if (spec.startsWith('url=')) origin = new URL(spec.slice(4)).origin
  else throw new Error(`unknown target ${spec} (prototype | package | url=<origin> | dir=<path>)`)
  const plans = plansModule()
  const up = new URL(origin)
  return {
    describe: `${spec === 'package' ? 'package dev harness' : 'harness'} at ${origin}`,
    upstream: up,
    handle(req, res, u) {
      if (u.pathname === '/engine/plans.js' && plans) return plans.file ? sendFile(res, plans.file) : sendBody(res, plans.body, TYPES['.js'])
      // the page itself is the harness's index; everything under /engine/ is the harness's root
      let p = u.pathname === '/engine/run.html' ? '/' : u.pathname.startsWith('/engine/') ? u.pathname.slice('/engine'.length) : u.pathname
      proxy(req, res, up, p + u.search)
    },
    close: stop,
  }
}
function notFound(res) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found') }
function sendBody(res, body, type) { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body) }
function proxy(req, res, up, p) {
  const r = http.request({ host: up.hostname, port: up.port, method: req.method, path: p, headers: { ...req.headers, host: up.host } }, (ur) => { res.writeHead(ur.statusCode, ur.headers); ur.pipe(res) })
  r.on('error', (e) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('upstream: ' + e.message) })
  req.pipe(r)
}

/** Start the server on a free port. Returns { origin, url (the page), target, close }. */
export async function startServer(targetSpec) {
  const target = await resolveTarget(targetSpec)
  const rt = path.join(ACCEPTANCE, 'page', 'rt')
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (u.pathname.startsWith('/rt/')) { const f = inside(rt, u.pathname.slice('/rt'.length)); return f ? sendFile(res, f) : notFound(res) }
    target.handle(req, res, u)
  })
  // the dev harness's HMR socket: piped through, so Vite's client never logs a failed connection as a page error
  server.on('upgrade', (req, sock, head) => {
    if (!target.upstream) { sock.destroy(); return }
    const c = net.connect(+target.upstream.port, target.upstream.hostname, () => {
      c.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries({ ...req.headers, host: target.upstream.host }).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n')
      if (head?.length) c.write(head)
      c.pipe(sock); sock.pipe(c)
    })
    c.on('error', () => sock.destroy()); sock.on('error', () => c.destroy())
  })
  await new Promise((ok) => server.listen(+(process.env.SET_ACCEPTANCE_PORT || 0), '127.0.0.1', ok))
  const origin = `http://127.0.0.1:${server.address().port}`
  return {
    origin, page: origin + '/engine/run.html', target: target.describe,
    close: async () => { server.closeAllConnections?.(); await new Promise((ok) => server.close(ok)); await target.close() },
  }
}
