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

/** Water, an outline and hospitality (features/set-kit-more.clan): a moat ring, a 300-corner outlined building and 300
 *  pieces of furniture, on the festival's site. */
function kitMore(): Json {
  const items: Json[] = [{ id: 'moat', kind: 'water', points: [[-40, -30], [40, -30], [40, 30], [-40, 30]], width: 8, loop: true }, { id: 'pond', kind: 'water', zone: { at: [90, -60], w: 40, d: 25 } }]
  items.push({ id: 'hall', kind: 'existing', at: [-100, 60], h: 9, outline: Array.from({ length: 300 }, (_, j) => { const a = (j / 300) * Math.PI * 2, r = j % 2 ? 22 : 30; return [+(Math.cos(a) * r).toFixed(2), +(Math.sin(a) * r * 0.7).toFixed(2)] }) })
  const forms = ['sofa', 'armchair', 'lounge_set', 'coffee_table', 'poseur', 'counter', 'planter', 'screen', 'pod']
  for (let i = 0; i < 300; i++) items.push({ id: `f${i}`, kind: 'furniture', form: forms[i % forms.length], at: [-30 + (i % 20) * 3.2, -22 + Math.floor(i / 20) * 3] })
  items.push({ id: 'gate', kind: 'path', points: [[0, -80], [0, 80]], width: 4 }, { id: 'guests', kind: 'crowd_zone', zone: { at: [0, 0], w: 60, d: 44 }, n: 400, seated: true })
  return { name: 'kit more', version: 0, site: { w: 300, d: 200, use: 'outdoor' }, items }
}
const plans: [string, Json][] = [['festival v1', (festival as Json).v1.plan], ['festival v2', (festival as Json).v2.plan], ...[7, 77, 177].map((s) => [`fuzz big ${s}`, GEN.make(s, { big: true })] as [string, Json]), ['kit more', kitMore()]]
const baseline: Json = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { sets: {} }
const got: Json = {}

describe('what a set costs', () => {
  for (const [name, plan] of plans) {
    test(name, () => {
      const m = got[name] = measure(plan)
      console.log(`${name}: ${m.calls} calls, ${(m.tris / 1e6).toFixed(2)} M tris, ${m.texMB} MB art, ${m.parts} parts, ${m.people} people, ${m.ms} ms compile`)
      if (name.startsWith('festival') || name === 'kit more') {
        expect(m.calls).toBeLessThanOrEqual(BUDGET.calls)
        expect(m.tris).toBeLessThanOrEqual(BUDGET.tris)
        expect(m.texMB).toBeLessThanOrEqual(BUDGET.texMB)
      }
      const b = baseline.sets[name]
      if (!RECORD && b) for (const k of ['calls', 'tris', 'texMB'] as const) expect(m[k], `${name} ${k} (baseline ${b[k]})`).toBeLessThanOrEqual(b[k] * 1.1 + 1)
    })
  }
  test.runIf(RECORD)('record the baseline', () => {
    fs.writeFileSync(FILE, JSON.stringify({ budgets: BUDGET, recorded: new Date().toISOString().slice(0, 10), sets: got }, null, 1) + '\n')
  })
})
