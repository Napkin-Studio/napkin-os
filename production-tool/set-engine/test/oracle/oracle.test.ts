// The port against the prototype: the same plans must compile to the same parts (to 1e-6 m), the same people, the
// same records and the same issues, word for word, and ask for the same art. The goldens were recorded from the
// prototype by record.test.ts.
import { describe, expect, test } from 'vitest'
import { compile } from '../../src/plan/compile'
import { applyProposal } from '../../src/plan/proposal'
import type { Json } from '../../src/types'
import festival from '../golden/festival.json'
import docV1 from '../fixtures/festival-v1.json'
import docV2 from '../fixtures/festival-v2.json'
import corpusX64 from '../golden/corpus.json'
import corpusArm64 from '../golden/corpus.arm64.json'
import * as GEN from '../fuzz/gen.js'
import { digest, hashOf, issueLine, shortDigest } from './digest'
import { artCalls } from './protoAtlas'
import { buildPrompt } from '../../src/export/prompt'

// The prototype's rules for where people and tables stand (compile option prototype): since UAT 2026-12-21 (R36,
// R36b) the port lets crowds and tables stand inside a tent and searches a table area finely when the lattice falls
// short; the oracle holds the rest of the port to the prototype exactly, as before.
const PROTO = { art: true, prototype: true }

describe('festival plans, as the prototype built them', () => {
  for (const k of ['v1', 'v2'] as const) {
    test(`festival ${k}`, () => {
      const g = (festival as Json)[k], C = compile(structuredClone(g.plan), PROTO)
      const d = digest(C)
      expect(d.issues).toEqual(g.digest.issues)
      expect(d.items).toEqual(g.digest.items)
      expect(d.paths).toEqual(g.digest.paths)
      expect(d.cams).toEqual(g.digest.cams)
      expect(artCalls(C)).toEqual(g.art)
      expect(d).toEqual(g.digest)
      expect([buildPrompt(C, g.plan), buildPrompt(C, g.plan, { maxChars: 600, style: 'night, neon' })]).toEqual(g.prompts)
    })
  }
})

describe('the document form builds what the build list builds', () => {
  for (const [k, doc] of [['v1', docV1], ['v2', docV2]] as const) {
    test(`festival ${k} as the contracts example (items keyed by id, ordered by rank)`, () => {
      const C = compile(structuredClone(doc), PROTO)
      expect(C.form).toBe('document')
      const g = (festival as Json)[k], d = digest(C)
      expect(d.items).toEqual(g.digest.items)
      expect(d.issues).toEqual(g.digest.issues)
      expect({ ...d, issues: [] }).toEqual({ ...g.digest, issues: [] })
      expect(artCalls(C)).toEqual(g.art)
    })
  }
})

// The prototype's float maths differs in the last bit between x86-64 and arm64 (V8's libm), and a few seeds
// branch on it, so each CPU has its own corpus, recorded from the prototype on that CPU (record.test.ts). The
// port is held to the prototype on the same machine, as strictly as ever. Plans and seeds are the same in both.
const corpus = process.arch === 'arm64' ? corpusArm64 : corpusX64

describe(`fuzz corpus, as the prototype built it (${process.arch === 'arm64' ? 'arm64' : 'x86-64'})`, () => {
  for (const row of (corpus as Json).cases as Json[]) {
    test(`seed ${row.seed}${row.big ? ' (big)' : ''}`, () => {
      const p = GEN.make(row.seed, { big: row.big })
      expect(hashOf(p)).toBe(row.planHash)
      const C = compile(structuredClone(p), PROTO)
      expect(shortDigest(C)).toEqual(row.digest)
      expect(hashOf(artCalls(C))).toBe(row.artHash)
      expect(hashOf(buildPrompt(C, p, { maxChars: 900 }))).toBe(row.promptHash)
      if (row.proposal) {
        const r = applyProposal(structuredClone(p), GEN.proposal(p, row.seed))
        expect({ applied: r.applied, issues: r.issues.map(issueLine), planHash: hashOf(r.plan) }).toEqual(row.proposal)
      }
    })
  }
})
