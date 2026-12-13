// On-screen copy (features/pt-context-budgets.clan, owner 2026-12-11): an end line, a legal line, a super or a line to
// carry word for word is put on screen by the end card and the edit, never painted by an image or video model. The relay
// takes it out of what those jobs read (relay/onscreen.py copy_of); the end card reads it with endLineOf and legalOf. Both
// sides test against contracts/examples/onscreen-lines.json, so they read the same lines as copy.
import { describe, expect, it } from 'vitest'
import { loadJson } from '../test/schemas'
import { briefSendRow, endLineOf, legalOf } from './model'
import { OP_READS } from '../contracts/load'
import type { BriefNode, ProductionDocument } from '../contracts/types'

interface Case { line: string; copy: string | null; endLineOf: string | null; legalOf: string | null }
const CASES = loadJson<{ mandatories: Case[] }>('examples/onscreen-lines.json').mandatories

describe('onscreen-lines.json: the web reads each line as the relay does', () => {
  it.each(CASES.map((c) => [c.line.slice(0, 50), c] as const))('%s', (_, c) => {
    expect(endLineOf({ mandatories: [c.line] }) ?? null).toBe(c.endLineOf)
    expect(legalOf({ mandatories: [c.line] }) ?? null).toBe(c.legalOf)
    // What the end card reads as its line or its legal line is copy, which no picture or video job reads.
    if (c.endLineOf || c.legalOf) expect(c.copy).toBeTruthy()
  })
  it('covers end lines, legal lines, supers and lines that are not copy', () => {
    expect(CASES.filter((c) => c.endLineOf).length).toBeGreaterThanOrEqual(5)
    expect(CASES.filter((c) => c.legalOf).length).toBeGreaterThanOrEqual(5)
    expect(CASES.filter((c) => c.copy && !c.endLineOf && !c.legalOf).length).toBeGreaterThanOrEqual(2)
    expect(CASES.filter((c) => !c.copy).length).toBeGreaterThanOrEqual(8)
  })
})

describe("the send tray lists the brief's parts from common opReads", () => {
  const B = 'brief_01K7A0000000000000000000C1'
  const SB = 'sb_01K7A0000000000000000000C1'
  const brief = { id: B, v: 1, field_v: {}, title: 'Kilbeg', source: { document_id: 'd', app_id: 'brief-maker', data_sha256: 'sha256:' + '0'.repeat(64), taken: 1, version: 1, at: '2026-12-11T00:00:00Z', how: 'link' },
    spine: { proposition: 'Stay for the tea.', audience: 'Walkers', tone: 'Warm', feel: 'At home', insight: 'Rain', format: '20 s', mandatories: ['End line: Stay a while.'], donts: ['No plastic cups'] } } as unknown as BriefNode
  const d = { briefs: { [B]: brief }, storyboards: { [SB]: { id: SB } }, links: { l1: { id: 'l1', from: { kind: 'brief', id: B }, to: { kind: 'storyboard', id: SB }, role: 'brief' } }, scripts: {}, videos: {}, shots: {} } as unknown as ProductionDocument
  it.each(['frame', 'clip', 'shot_list'] as const)('%s', (op) => {
    const row = briefSendRow(d, SB, op)!
    const parts = [...OP_READS[op]!.brief.whole, ...OP_READS[op]!.brief.share]
    for (const p of ['proposition', 'audience', 'insight', 'format'] as const) {
      expect(row.detail.includes(p)).toBe(parts.includes(p))
    }
  })
})
