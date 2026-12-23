// Records the goldens the oracle tests hold this port to, from the prototype itself. Skipped unless SET_PROTOTYPE
// names the prototype's engine folder (docs/production-tool/set/prototype/engine on the branch that has it):
//   SET_PROTOTYPE=/path/to/prototype/engine npx vitest run test/oracle/record.test.ts
// It writes test/golden/festival.json (the two festival plans, every issue in full) and test/golden/corpus.json
// (fuzz seeds: plans from test/fuzz/gen.js, each compiled, and some with a random proposal applied). Both hold the
// prompt.js prompt for what was built. On arm64 the corpus goes to test/golden/corpus.arm64.json instead: a few seeds
// build differently there (the float maths differs in the last bit), so each CPU keeps the prototype's own record.
import { writeFileSync } from 'node:fs'
import { describe, test } from 'vitest'
import type { Json } from '../../src/types'
import * as GEN from '../fuzz/gen.js'
import { digest, hashOf, issueLine, shortDigest } from './digest'
import { protoAtlas } from './protoAtlas'

const DIR = process.env.SET_PROTOTYPE
export const CORPUS = { seeds: 240, big: [7, 77, 177], proposals: 60 }

describe.skipIf(!DIR)('record the prototype goldens', () => {
  test('record', async () => {
    const plan = await import(/* @vite-ignore */ `${DIR}/plan.js`), plans = await import(/* @vite-ignore */ `${DIR}/plans.js`), text = await import(/* @vite-ignore */ `${DIR}/text.js`), prompt = await import(/* @vite-ignore */ `${DIR}/prompt.js`)
    const run = (p: Json): Json => { const atlas = protoAtlas(text.clean), C = plan.compile(structuredClone(p), { atlas }); return { C, calls: atlas.calls } }
    const festival: Json = {}
    for (const k of ['v1', 'v2']) { const { C, calls } = run(plans[k]); festival[k] = { plan: plans[k], digest: digest(C), art: calls, prompts: [prompt.buildPrompt(C, plans[k]), prompt.buildPrompt(C, plans[k], { maxChars: 600, style: 'night, neon' })] } }
    writeFileSync(new URL('../golden/festival.json', import.meta.url), JSON.stringify(festival, null, 1) + '\n')
    const cases: Json[] = []
    const seeds = [...Array.from({ length: CORPUS.seeds }, (_, i) => i + 1), ...CORPUS.big]
    for (const seed of seeds) {
      const big = CORPUS.big.includes(seed) && seed > CORPUS.seeds, p = GEN.make(seed, { big })
      const { C, calls } = run(p)
      const row: Json = { seed, big, planHash: hashOf(p), digest: shortDigest(C), artHash: hashOf(calls), art: calls.length, promptHash: hashOf(prompt.buildPrompt(C, p, { maxChars: 900 })) }
      if (seed <= CORPUS.proposals) {
        const r = plan.applyProposal(structuredClone(p), GEN.proposal(p, seed))
        row.proposal = { applied: r.applied, issues: r.issues.map(issueLine), planHash: hashOf(r.plan) }
      }
      cases.push(row)
    }
    const file = process.arch === 'arm64' ? 'corpus.arm64.json' : 'corpus.json'   // one corpus per CPU: oracle.test.ts
    writeFileSync(new URL(`../golden/${file}`, import.meta.url), JSON.stringify({ corpus: CORPUS, cases }) + '\n')
  }, 1_800_000)
})
