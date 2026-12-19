// The dev harness (harness/README.md): `npm run harness` serves it with Vite; harness/serve.mjs builds it and serves
// the build. Either way the repo's pinned fonts are at /fonts/Geist.ttf and /fonts/GeistMono.ttf. Dev only: the web
// app never builds this.
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..', '..')
export const FONTS: Record<string, string> = {
  '/fonts/Geist.ttf': path.join(REPO, 'fonts', 'Geist', 'Geist[wght].ttf'),
  '/fonts/GeistMono.ttf': path.join(REPO, 'fonts', 'GeistMono', 'GeistMono[wght].ttf'),
}
function fonts(): Plugin {
  const mw = (req: { url?: string }, res: { setHeader(k: string, v: string): void; end(b: Buffer): void }, next: () => void) => {
    const f = FONTS[(req.url || '').split('?')[0]]; if (!f) return next()
    res.setHeader('content-type', 'font/ttf'); res.end(fs.readFileSync(f))
  }
  return { name: 'set-harness-fonts', configureServer(s) { s.middlewares.use(mw) }, configurePreviewServer(s) { s.middlewares.use(mw) } }
}

export default defineConfig({
  root: HERE,
  base: './',
  plugins: [fonts()],
  server: { host: '127.0.0.1', port: +(process.env.HARNESS_PORT || 8765), strictPort: true, fs: { allow: [path.resolve(HERE, '..')] } },
  optimizeDeps: { include: ['three'] },
  build: { target: 'es2022', outDir: path.join(HERE, 'dist'), emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 4096 },
})
