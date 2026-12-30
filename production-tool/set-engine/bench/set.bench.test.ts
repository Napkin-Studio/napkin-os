// The cost of a set, against the budgets (BUDGET in view/SetView.ts: 300 draw calls, 2 M triangles, 256 MB of art
// textures) and against bench/baseline.json (a change that makes a set cost more than 10 % over the baseline fails;
// BENCH_RECORD=1 records the baseline instead).
//   calls   the batches the build makes (art pages included), their shadow pass, and the crowd's 3 levels and
//           its shadow: every batch in view at once
//   tris    the structures' triangles, every instance (the crowd is held to its own triangle budget at draw time)
//   texMB   the art's cells at their pixels per metre before packing (signs.js Atlas.ppm), as atlas megabytes
//   ms      compile time (median of 3; reported, never gated: machines differ)
import fs from 'node:fs'
import { describe, expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { buildSteps, makeMaterials, PRIMS } from '../src/render/batch'
import { BUDGET } from '../src/view/SetView'
import { Atlas } from '../src/art/atlas'
import type { Json } from '../src/types'
import festival from '../test/golden/festival.json'
import * as GEN from '../test/fuzz/gen.js'

const FILE = new URL('./baseline.json', import.meta.url), RECORD = process.env.BENCH_RECORD === '1'
const PAGE = 2048, PAD = 16
const triOf: Record<string, number> = {}
for (const [k, f] of Object.entries(PRIMS)) { const g = f(); triOf[k] = (g.index ? g.index.count : g.attributes.position.count) / 3; g.dispose() }

function measure(plan: Json): Json {
  const ms: number[] = []; let C: Json = null
  for (let i = 0; i < 3; i++) { const t = performance.now(); C = compile(structuredClone(plan), { art: true }); ms.push(performance.now() - t) }
  // the art: each cell at its pixels per metre, given pages in order as they fill (85 % packing)
  let px = 0
  for (const q of C.art) { if (!q.draws) continue; const ppm = Math.min(Atlas.ppm(q.w, q.h), (PAGE - 2 * PAD) / Math.max(q.w, q.h)); px += (q.w * ppm + 2 * PAD) * (q.h * ppm + 2 * PAD); if (q.ref) Object.assign(q.ref, { page: Math.floor(px / (PAGE * PAGE * 0.85)), rect: [0, 0, 1, 1] }) }
  const pages = Math.max(1, Math.ceil(px / (PAGE * PAGE * 0.85)))
  const g = buildSteps(C.parts, makeMaterials(null)); let r; while (!(r = g.next()).done);
  const B = r.value
  let tris = 0, shadow = 0; for (const m of B.batches) { tris += triOf[m.userData.key.split('|')[0]] * m.count; if (m.castShadow) shadow++ }
  for (const m of B.batches) m.geometry.dispose()
  ms.sort((a, b) => a - b)
  return { calls: B.batches.length + shadow + (C.spots.length ? 4 : 0), tris: Math.round(tris), texMB: +(pages * PAGE * PAGE * 4 * 1.33 / 1048576).toFixed(1), parts: C.parts.list.length, people: C.spots.length, ms: Math.round(ms[1]) }
}

const plans: [string, Json][] = [['festival v1', (festival as Json).v1.plan], ['festival v2', (festival as Json).v2.plan], ...[7, 77, 177].map((s) => [`fuzz big ${s}`, GEN.make(s, { big: true })] as [string, Json])]
const baseline: Json = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { sets: {} }
const got: Json = {}

describe('what a set costs', () => {
  for (const [name, plan] of plans) {
    test(name, () => {
      const m = got[name] = measure(plan)
      console.log(`${name}: ${m.calls} calls, ${(m.tris / 1e6).toFixed(2)} M tris, ${m.texMB} MB art, ${m.parts} parts, ${m.people} people, ${m.ms} ms compile`)
      if (name.startsWith('festival')) {
        expect(m.calls).toBeLessThanOrEqual(BUDGET.calls)
        expect(m.tris).toBeLessThanOrEqual(BUDGET.tris)
        expect(m.texMB).toBeLessThanOrEqual(BUDGET.texMB)
      }
      const b = baseline.sets[name]
      if (!RECORD && b) for (const k of ['calls', 'tris', 'texMB'] as const) expect(m[k], `${name} ${k} (baseline ${b[k]})`).toBeLessThanOrEqual(b[k] * 1.1 + 1)
    })
  }
  // Camera moves (features/set-phases-more.clan): the room now passes a set's moves on, so camera_path_collides runs on
  // every build that has them. Six moves of 24 keys (an answer's most) over the festival may add at most the 50 ms of a
  // felt lag (B6) to its compile; the least of 7 runs each way, interleaved, so the shared machine's noise does not count.
  test('festival v2 with six moves of 24 keys: the camera-path check stays under 50 ms', () => {
    const base = (festival as Json).v2.plan
    const keys = (k: number) => Array.from({ length: 24 }, (_, i) => ({ t: i * 2, pos: [-80 + i * 7 + k * 3, 3 + i * 1.5, -60 + k * 20], look: [0, 0, 0] }))
    const moved = { ...base, camera_paths: Array.from({ length: 6 }, (_, k) => ({ name: `bench_move_${k}`, keys: keys(k) })) }
    // interleaved, so the warm-up and the machine's load fall on both alike
    let without = Infinity, withMoves = Infinity
    const time = (plan: Json) => { const t = performance.now(); compile(structuredClone(plan), { art: false }); return performance.now() - t }
    for (let i = 0; i < 7; i++) { without = Math.min(without, time(base)); withMoves = Math.min(withMoves, time(moved)) }
    console.log(`festival v2 + 6 moves × 24 keys: ${Math.round(withMoves)} ms compile, ${Math.round(withMoves - without)} ms for the moves`)
    expect(withMoves - without).toBeLessThan(50)
  })
  test.runIf(RECORD)('record the baseline', () => {
    fs.writeFileSync(FILE, JSON.stringify({ budgets: BUDGET, recorded: new Date().toISOString().slice(0, 10), sets: got }, null, 1) + '\n')
  })
})
