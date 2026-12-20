// The dev harness page (harness/README.md): the engine on window, with the prototype's test-page names and shapes
// (prototype/engine/run.js), so the frozen acceptance rounds run against the port with their own code. Dev only:
// nothing under src/ imports this.
import * as THREE from 'three'
import * as G from '../src/plan/geom'
import { SetView } from '../src/view/SetView'
import { compile, compileAsync } from '../src/plan/compile'
import { prepare } from '../src/plan/validate'
import { migrate } from '../src/plan/migrate'
import { applyProposal, applyProposalAsync, pinPrints } from '../src/plan/proposal'
import { occlusion, gondolaCam, gondolaPeriod } from '../src/plan/cameras'
import { buildPrompt } from '../src/export/prompt'
import { cleanText, quote, promptText } from '../src/text/clean'
import { materialProbe } from './probe'
import type { Json } from '../src/types'

const g = globalThis as Json
await document.fonts.load('700 40px Geist'); await document.fonts.load('600 20px "Geist Mono"')
await SetView.loadCmap('Geist', '/fonts/Geist.ttf')
const Q = new URLSearchParams(location.search), W = +(Q.get('w') || 1600), H = +(Q.get('h') || 900)
const canvas = document.getElementById('gl') as HTMLCanvasElement
canvas.width = W; canvas.height = H; canvas.style.width = W + 'px'; canvas.style.height = H + 'px'
// the prototype's profiling globals, read at the start of each build (the rounds set them before a build)
const view = new SetView(canvas, W, H, { phases: () => g.__phases, compileProf: () => g.__compileProf, loadProf: () => g.__loadProf })
const longTasks: { start: number; ms: number }[] = []
try { new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push({ start: e.startTime, ms: e.duration }) }).observe({ type: 'longtask', buffered: true }) } catch { /* no long-task timing here */ }

const SET = {
  get last() { return view.last }, S: view.S, view, THREE, G,
  compile, compileAsync, prepare, migrate, applyProposal, applyProposalAsync, pinPrints,
  occlusion, gondolaCam, gondolaPeriod, resolveCam: (c: Json, t: number, C?: Json) => view.resolveCam(c, t, C),
  buildPrompt, cleanText, quote, promptText,
  longTasks, W, H,
  clearArtSwaps: () => view.clearArtSwaps(),
  replaceArt: (id: string, src: Json) => view.replaceArt(id, src),
}
const api = {
  runPlan: (plan: Json, opts?: Json) => view.run(plan, opts),
  shoot: (name: string, t?: number, hype?: number) => view.shoot(name, t, hype),
  pixels: () => view.pixels(),
  hashPixels: () => view.hashPixels(),
  labels: (name: string) => view.labels(name),
  SET,
  materialProbe,
}
Object.assign(window, api)
g.__set = api
g.ready = true
