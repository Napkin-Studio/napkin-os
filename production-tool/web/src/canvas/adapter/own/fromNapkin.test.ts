// Assets › From Napkin linking a research or an Ideation board into a film started without them (features/pt-from-napkin-any.clan;
// owner, UAT 2026-12-14): a research as its Research node, linked into the Script beside the brief it has; a board as one route
// card per greenlit campaign, each into a Script of its own; a board with none adds nothing and says why. The real store and
// the real own engine; the board is the Linea example (kept from Territories) with Ideation's `board` member.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { ProductionDocument } from '../../../contracts/types'
import { MAYA, modelStore } from '../../../test/model'
import { cardOf, createNode } from '../../nodes/nodes'
import { briefElement, linkBriefLater } from '../../../brief/canvas'
import { briefOf } from '../../../brief/model'
import { linkBoardLater } from '../../../brief/routeNode'
import { IDEATION_APP_ID } from '../../../brief/routes'
import { RESEARCH_APP_ID } from '../../../brief/research'
import { scopeOf } from '../../../model/scope'
import type { OsBriefRead } from '../../../brief/os'
import { OwnAdapter } from './adapter'

const here = dirname(fileURLToPath(import.meta.url))
const SHA = (c: string) => `sha256:${c.repeat(64)}`
const BOARD_ID = 'doc-linea-board'

const brief = (): OsBriefRead => ({
  documentId: 'doc-first-light', title: 'First Light brief', appId: 'ie.napkin.brief-maker', dataSha256: SHA('b'), version: 1,
  data: { single_minded_proposition: 'Lumen is what the day starts with.', audience: 'Adults 25 to 40.' },
})
const research = (): OsBriefRead => ({
  documentId: 'doc-research', title: 'Rail research', appId: RESEARCH_APP_ID, dataSha256: SHA('e'), version: 1,
  data: {
    campaign: { client_org: { value: { name: 'Linea' }, origin: 'extracted' } },
    report: { headline: { text: 'Weekend rail is chosen for the time it gives back.' } },
    projection: { findings: { f1: { statement: 'Couples drive west two or three weekends a year.', status: 'verified', confidence: 'high' } } },
  },
})
/** The Linea example as an Ideation board: its brief and research under its own upstream, three campaigns greenlit. */
const boardData = (): Record<string, unknown> => ({ ...JSON.parse(readFileSync(join(here, 'territories.example.json'), 'utf8')), board: { ideas: {}, themes: {}, people: {} } })
const board = (data = boardData()): OsBriefRead => ({ documentId: BOARD_ID, title: 'Linea: Weekend by Rail', appId: IDEATION_APP_ID, dataSha256: SHA('c'), version: 1, data })
const greenNames = (d: Record<string, unknown>) => {
  const g = (d.greenlit as { territory_id: string }[]).map((x) => x.territory_id)
  return g.map((id) => (d.territories as { id: string; name: string }[]).find((t) => t.id === id)!.name)
}

async function film(scripts = 1) {
  const s = modelStore()
  await s.create(MAYA, 'Blank', true)
  const a = new OwnAdapter()
  a.resize(1600, 1000, 0, 0)
  const env = { canvas: a, doc: s as never }
  const ids: string[] = []
  for (let i = 0; i < scripts; i++) ids.push(cardOf(await createNode(env, 'script'))!.id)
  return { s, a, env, scripts: ids, doc: () => s.get() as unknown as ProductionDocument }
}

describe('linking a research from Napkin', () => {
  it('makes its Research node, linked into the Script beside the brief it has, read as background', async () => {
    const { env, scripts: [script], doc } = await film()
    const b = await linkBriefLater(env, brief())
    expect(b.scriptId).toBe(script)
    const r = await linkBriefLater(env, research())
    expect(r.scriptId).toBe(script)
    const node = doc().briefs![r.briefId]
    expect(node.research?.headline).toBe('Weekend rail is chosen for the time it gives back.')
    expect(node.source).toMatchObject({ document_id: 'doc-research', app_id: RESEARCH_APP_ID, how: 'link' })
    expect(briefElement(env, r.briefId)).toBeDefined()
    // The brief stays the Script's brief; the research sits beside it as background.
    expect(briefOf(doc(), script)?.brief.id).toBe(b.briefId)
    expect(scopeOf(doc(), script).filter((x) => x.kind === 'brief').map((x) => [x.id, !!x.research])).toEqual(expect.arrayContaining([[b.briefId, false], [r.briefId, true]]))
  })

  it('a second research is not linked into a Script that has one', async () => {
    const { env } = await film()
    await linkBriefLater(env, research())
    const two = await linkBriefLater(env, { ...research(), documentId: 'doc-research-2' })
    expect(two.scriptId).toBeUndefined()
    expect(two.note).toBe('Every Script has a research already: link this one where you want it.')
  })
})

describe('linking an Ideation board from Napkin', () => {
  it('puts one route card per greenlit campaign on the canvas, the first linked into the Script', async () => {
    const { env, scripts: [script], doc } = await film()
    const d = boardData()
    const r = await linkBoardLater(env, board(d))
    expect(r.ids).toHaveLength(3)
    const nodes = r.ids.map((id) => doc().briefs![id])
    expect(nodes.map((n) => n.route!.name)).toEqual(greenNames(d))
    expect(nodes.every((n) => n.source.document_id === BOARD_ID && n.source.app_id === IDEATION_APP_ID && n.source.how === 'link')).toBe(true)
    // The board's own brief came with it, as a spin-off carries it.
    expect(nodes[0].carries?.brief).toBeDefined()
    expect(Object.keys(nodes[0].spine).length).toBeGreaterThan(0)
    for (const id of r.ids) expect(briefElement(env, id)).toBeDefined()
    expect(r.linked).toEqual({ [r.ids[0]]: script })
    expect(briefOf(doc(), script)?.brief.id).toBe(r.ids[0])
    expect(r.note).toBe('A Script takes one campaign: link the other 2 into Scripts of their own.')
  })

  it('links each campaign into its own Script when there are Scripts for them', async () => {
    const { env, scripts, doc } = await film(3)
    const r = await linkBoardLater(env, board())
    expect(Object.values(r.linked).sort()).toEqual([...scripts].sort())
    expect(r.note).toBeUndefined()
    for (const sc of scripts) expect(briefOf(doc(), sc)?.brief.route).toBeDefined()
  })

  it('linked again: the same cards, nothing doubled', async () => {
    const { env, doc } = await film()
    const one = await linkBoardLater(env, board())
    const two = await linkBoardLater(env, board())
    expect(two.ids).toEqual(one.ids)
    expect(Object.keys(doc().briefs!)).toHaveLength(3)
  })

  it('a board with no greenlit campaign adds nothing and says why', async () => {
    const { env, a, doc } = await film()
    const before = a.elements().filter((e) => !e.isDeleted).length
    const r = await linkBoardLater(env, board({ ...boardData(), greenlit: [] }))
    expect(r).toEqual({ ids: [], linked: {}, note: 'Greenlight a campaign on the board first.' })
    expect(Object.keys(doc().briefs ?? {})).toHaveLength(0)
    expect(Object.values(doc().links).filter((l) => l.role === 'brief')).toHaveLength(0)
    expect(a.elements().filter((e) => !e.isDeleted)).toHaveLength(before)
  })
})
