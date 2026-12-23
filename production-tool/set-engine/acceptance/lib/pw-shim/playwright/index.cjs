// A stand-in `playwright` for device runs (acceptance/device-matrix): the frozen harnesses call
// `require('playwright').chromium.launch({ args })` with SwiftShader flags. With SET_DEVICE set, run.mjs puts this
// folder first on NODE_PATH, and launch() starts the device's browser and GPU path instead, so the rounds run on
// a real GPU with their own code. Without SET_DEVICE this file is never loaded.
'use strict'
const real = require(process.env.SET_PW_REAL)

const SWIFTSHADER = new Set(['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
// browser: which Playwright engine; add: Chromium flags after the SwiftShader ones are dropped
const PROFILES = {
  'chrome-gpu': { browser: 'chromium', add: ['--ignore-gpu-blocklist', '--enable-gpu'] },          // the OS default ANGLE backend
  'chrome-d3d11': { browser: 'chromium', add: ['--ignore-gpu-blocklist', '--use-angle=d3d11'] },   // Windows
  'chrome-metal': { browser: 'chromium', add: ['--ignore-gpu-blocklist', '--use-angle=metal'] },   // macOS
  'chrome-gl': { browser: 'chromium', add: ['--ignore-gpu-blocklist', '--use-angle=gl'] },         // Linux, desktop GL
  firefox: { browser: 'firefox' },
}
const name = process.env.SET_DEVICE
const prof = PROFILES[name]
if (!prof) throw new Error(`SET_DEVICE=${name}: unknown (${Object.keys(PROFILES).join(', ')})`)

function launchOpts(o = {}) {
  const out = { ...o, headless: process.env.SET_HEADED === '1' ? false : o.headless }
  if (process.env.SET_CHANNEL && prof.browser === 'chromium') out.channel = process.env.SET_CHANNEL   // e.g. chrome, msedge
  if (prof.browser === 'firefox') { delete out.args; return out }   // Chromium flags mean nothing to Firefox
  out.args = [...(o.args || []).filter((a) => !SWIFTSHADER.has(a) && a !== '--ignore-gpu-blocklist'), ...prof.add]
  return out
}
const engine = real[prof.browser]
const wrapped = new Proxy(engine, {
  get(t, k) {
    if (k === 'launch') return (o) => t.launch(launchOpts(o))
    if (k === 'launchPersistentContext') return (dir, o) => t.launchPersistentContext(dir, launchOpts(o))
    const v = t[k]; return typeof v === 'function' ? v.bind(t) : v
  },
})
module.exports = { ...real, chromium: wrapped, __device: { name, ...prof } }
