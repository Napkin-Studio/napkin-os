// Invariants every plan holds (the prototype fuzzer's bars that need no browser; acceptance/fuzz has the rest):
//   settle   compile never throws, and never says build_failed
//   nan      no non-finite number in any part's matrix
//   quote    every piece of plan text (marker ZQX) in an issue's msg / fix sits inside " "
//   prompt   plan text in the prompt only inside the JSON sign list, which parses
//   determ   the same plan with its keys shuffled: the same issues, parts and art requests
//   local    one broken item: it is refused; every item not placed from it is still built
//   pins     a proposal never moves a pinned item (applyProposal's own refusal holds)
import { describe, expect, test } from 'vitest'
import { compile } from '../../src/plan/compile'
import { applyProposal, pinPrints } from '../../src/plan/proposal'
import { buildPrompt } from '../../src/export/prompt'
import type { Json } from '../../src/types'
import * as GEN from './gen.js'
import corpus from '../golden/corpus.json'
import { shortDigest } from '../oracle/digest'
import { artCalls } from '../oracle/protoAtlas'

const N = +(process.env.FUZZ_SEEDS || 250), FROM = +(process.env.FUZZ_FROM || 1000)
const seeds = [...((corpus as Json).cases as Json[]).map((c) => ({ seed: c.seed as number, big: !!c.big })), ...Array.from({ length: N }, (_, i) => ({ seed: FROM + i, big: false }))]
const inQuotes = (s: string, mark: string) => { let q = 0; for (let i = 0; i < s.length; i++) { if (s[i] === '"') q++; else if (q % 2 === 0 && s.startsWith(mark, i)) return false } return true }

function bars(p: Json): string[] {
  const bad: string[] = []
  let C: Json
  try { C = compile(structuredClone(p), { art: true }) } catch (e) { return ['settle: threw ' + String((e as Json)?.stack || e).slice(0, 300)] }
  if (C.issues.some((i: Json) => i.check === 'build_failed')) bad.push('settle: build_failed')
  for (const part of C.parts.list) if (!part.m.elements.every(Number.isFinite)) { bad.push('nan: a part matrix'); break }
  for (const i of C.issues) for (const f of ['msg', 'fix']) if (typeof i[f] === 'string' && i[f].includes(GEN.MARK) && !inQuotes(i[f], GEN.MARK)) bad.push(`quote: ${i.check} ${f}: ${i[f].slice(0, 200)}`)
  const pr = buildPrompt(C, p), m = /Sign texts \(JSON\): (\[.*\])( \+ \d+ more)?\./.exec(pr)
  let rest = pr
  if (m) { const L = JSON.parse(m[1]); if (!Array.isArray(L) || L.some((x) => typeof x !== 'string')) bad.push('prompt: the sign list is not a list of strings'); rest = pr.replace(m[0], '') }
  if (rest.includes(GEN.MARK)) bad.push('prompt: plan text outside the sign list')
  return bad
}

describe('invariants', () => {
  for (const { seed, big } of seeds) {
    test(`seed ${seed}${big ? ' (big)' : ''}`, () => {
      const p = GEN.make(seed, { big, hostile: seed % 3 === 0 })
      expect(bars(p)).toEqual([])
      // determ: keys shuffled
      const a = compile(structuredClone(p), { art: true }), b = compile(GEN.shuffleKeys(structuredClone(p), GEN.rng(seed)), { art: true })
      expect(shortDigest(b)).toEqual(shortDigest(a))
      expect(artCalls(b)).toEqual(artCalls(a))
      // local: one broken item
      const br = GEN.breakOne(p, seed)
      if (br && br.how !== 'deep') {
        const C = compile(structuredClone(br.plan), { art: true })
        expect(C.issues.some((i: Json) => i.id === br.id || i.ids?.includes(br.id))).toBe(true)
        // what is placed from it, directly or through others, may go with it
        const from = new Set([br.id]); let grew = true
        while (grew) { grew = false; for (const it of p.items as Json[]) if (it.id && !from.has(it.id) && [...from].some((x) => JSON.stringify(it).includes(JSON.stringify(x).slice(1, -1)))) { from.add(it.id); grew = true } }
        const placedFrom = (it: Json) => from.has(it.id)
        for (const it of p.items as Json[]) if (it.id && it.id !== br.id && a.items.has(it.id) && !placedFrom(it)) expect(C.items.has(it.id), `${it.id} after breaking ${br.id} (${br.how})`).toBe(true)
      }
      // pins: a proposal never moves a pinned item
      if (seed % 2 === 0) {
        const r = applyProposal(structuredClone(p), GEN.proposal(p, seed))
        const before = pinPrints(structuredClone(p)), after = pinPrints(structuredClone(r.plan))
        // every part a whole pin had is still there, to the millimetre (it may gain parts: its look)
        for (const [id, print] of before as Map<string, Json>) {
          const now = (after as Map<string, Json>).get(id); if (!now || !print.parts || !now.parts) continue
          const have = new Set(now.parts); expect(print.parts.filter((h: number) => !have.has(h)).length, `pinned ${id} lost parts`).toBe(0)
        }
      }
    })
  }
})
