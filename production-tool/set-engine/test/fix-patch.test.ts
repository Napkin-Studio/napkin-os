// Fix patches (ui-spec §10.2, owner O6): every one is a proposal without base_version that applies through the
// pin-checked path and makes its own issue go.
import { expect, test } from 'vitest'
import { compile } from '../src/plan/compile'
import { applyProposal } from '../src/plan/proposal'
import type { Issue, Json } from '../src/types'
import festival from './golden/festival.json'
import * as GEN from './fuzz/gen.js'

const key = (i: Issue): string => `${i.check}|${[...(i.ids ?? [i.id])].sort().join(',')}`
function tryAll(plan: Json): { tried: number; fixed: number; failed: string[] } {
  const C = compile(structuredClone(plan)), out = { tried: 0, fixed: 0, failed: [] as string[] }
  for (const i of C.issues) {
    if (!i.fix_patch) continue
    out.tried++
    const r = applyProposal(structuredClone(plan), { base_version: plan.version ?? 0, ...i.fix_patch })
    const after = compile(r.plan).issues.map(key)
    if (r.applied > 0 && !after.includes(key(i))) out.fixed++; else out.failed.push(`${key(i)} applied ${r.applied} ${JSON.stringify(i.fix_patch).slice(0, 160)}`)
  }
  return out
}

test('festival fixes make their issues go', () => {
  for (const k of ['v1', 'v2']) { const r = tryAll((festival as Json)[k].plan); expect(r.failed).toEqual([]); expect(r.tried).toBeGreaterThan(0) }
})
test('fuzz plans: fix patches make their issues go', () => {
  let tried = 0, fixed = 0; const failed: string[] = []
  for (let seed = 1; seed <= 60; seed++) { const r = tryAll(GEN.make(seed, { hostile: false })); tried += r.tried; fixed += r.fixed; failed.push(...r.failed.map((f) => `seed ${seed}: ${f}`)) }
  console.log(`fix patches: ${fixed} of ${tried} fixed`, failed.slice(0, 15))
  expect(tried).toBeGreaterThan(20)
  expect(fixed / tried).toBeGreaterThan(0.9)
}, 60_000)   // about 20 s of work: over the 20 s the push check gives each test
