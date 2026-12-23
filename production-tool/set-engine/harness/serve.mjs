// The dev harness, built and served (harness/README.md): `const { start } = await import('harness/serve.mjs')`;
// `await start({ port: 0, host: '127.0.0.1' })` builds the page with Vite into a temporary folder and serves it,
// with the repo's pinned fonts, and returns { url, close() }. Port 0 takes a free port. `dev: true` serves it with
// Vite's dev server instead (as `npm run harness` does). Run as a script, it serves on HARNESS_PORT (8765).
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..', '..')
const FONTS = {
  '/fonts/Geist.ttf': path.join(REPO, 'fonts', 'Geist', 'Geist[wght].ttf'),
  '/fonts/GeistMono.ttf': path.join(REPO, 'fonts', 'GeistMono', 'GeistMono[wght].ttf'),
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }

export async function start({ port = 8765, host = '127.0.0.1', dev = false } = {}) {
  const vite = await import('vite'), configFile = path.join(HERE, 'vite.config.ts')
  if (dev) {
    const srv = await vite.createServer({ configFile, server: { port, host, strictPort: port !== 0 }, logLevel: 'warn' })
    await srv.listen()
    const a = srv.httpServer.address()
    return { url: `http://${host}:${a.port}/`, close: () => srv.close() }
  }
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'set-harness-'))
  await vite.build({ configFile, logLevel: 'warn', build: { outDir: out, emptyOutDir: true } })
  const root = path.resolve(out)
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const file = FONTS[p] || (p === '/' ? path.join(root, 'index.html') : path.resolve(root, '.' + path.posix.normalize(p)))
    if (!FONTS[p] && !file.startsWith(root)) { res.writeHead(404); res.end('not found'); return }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-store' })
      fs.createReadStream(file).pipe(res)
    })
  })
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, host, ok) })
  const url = `http://${host}:${server.address().port}/`
  return {
    url,
    close: async () => { server.closeAllConnections?.(); await new Promise((ok) => server.close(ok)); fs.rmSync(out, { recursive: true, force: true }) },
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const s = await start({ port: +(process.env.HARNESS_PORT || 8765), dev: process.argv.includes('--dev') })
  console.log(`Set harness at ${s.url}`)
}
