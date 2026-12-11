// @vitest-environment happy-dom
// Every upstream node's tab is its tool's plate (features/pt-upstream-node-open.clan; Shrey 2026-12-11: "Plates of all the tools (the
// tab at the top) should look same to the plate of the tool"): the OS bottom line's own classes (app/src/frame/frame.css,
// .fr-plate .fr-t-<tool>), on the cards and on the Booth's source card, scaled on its wrapper only. Territories nodes from older
// projects wear Ideation's. brief.css draws no tab ground of its own, so the two cannot drift apart.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import type { BriefNode, ProductionDocument, Sha256 } from '../contracts/types'
import { systemUpdate } from '../doc/store'
import { MAYA, modelStore } from '../test/model'
import { BriefBooth } from './BriefBooth'
import { BriefCard } from './BriefCard'
import { newBrief } from './model'
import { RESEARCH_APP_ID } from './research'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SHA = (c: string) => `sha256:${c.repeat(64)}` as Sha256
const brief = () => newBrief({ documentId: 'doc-b', title: 'Weekend by Rail', appId: 'ie.napkin.brief-maker', dataSha256: SHA('b'), version: 1, data: { project_name: 'Weekend by Rail', single_minded_proposition: 'The weekend starts when you sit down.' } }, 'link')
const research = () => newBrief({ documentId: 'doc-r', title: 'Lune launch', appId: RESEARCH_APP_ID, dataSha256: SHA('c'), version: 1, data: { campaign: { name: { value: 'Lune launch' } }, report: { headline: { text: 'Lune lands well in Ireland.' } } } }, 'link')
const route = (app: 'ie.napkin.ideation' | 'ie.napkin.territories'): BriefNode => ({
  id: 'brief_01K7A0000000000000000000R1', v: 1, field_v: {}, title: 'Linea',
  source: { document_id: 'doc-i', app_id: app, data_sha256: SHA('a'), taken: 1, version: 1, at: '2026-12-11T09:00:00Z', how: 'link' },
  spine: {}, route: { id: 't1', version: 1, name: 'Already Started', thought: 'It starts at Platform 4.' },
} as BriefNode)

const CASES: [string, () => BriefNode, 'brief' | 'research' | 'ideation', string][] = [
  ['a Brief node', brief, 'brief', 'Brief.'],
  ['a Research node', research, 'research', 'Research'],
  ['an Ideation node', () => route('ie.napkin.ideation'), 'ideation', 'Ideation'],
  ['a Territories node (older projects)', () => route('ie.napkin.territories'), 'ideation', 'Ideation'],
]

async function seeded(n: BriefNode) {
  const store = modelStore()
  await store.create(MAYA, 'Plates')
  await systemUpdate(store, (d) => { d.briefs = { ...(d.briefs ?? {}), [n.id]: n } }, 'seed')
  return store
}
/** The node's tab: exactly one plate, the tool's own, and none of the old tab grounds. */
function plateOf(host: ParentNode, tool: string, name: string) {
  const plates = host.querySelectorAll('.nd-plate > span.fr-plate')
  expect(plates).toHaveLength(1)
  const p = plates[0] as HTMLElement
  expect(p.classList.contains(`fr-t-${tool}`)).toBe(true)
  expect(p.querySelector('.fr-plate-n')?.textContent).toBe(name)
  expect(host.querySelector('.bn-tab, .tn-tab, .tab')).toBeNull()
}

let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

describe('the tab on every upstream node is its tool’s plate', () => {
  for (const [what, make, tool, name] of CASES) {
    it(`${what}: on its card`, async () => {
      const n = make()
      const doc = (await seeded(n)).get() as ProductionDocument
      const host = document.createElement('div')
      host.innerHTML = renderToStaticMarkup(createElement(BriefCard, { doc, id: n.id, openUrl: '/x' }))
      plateOf(host, tool, name)
    })
    it(`${what}: on its Booth’s source card`, async () => {
      const n = make()
      const store = await seeded(n)
      const el = document.createElement('div')
      document.body.appendChild(el)
      await act(async () => {
        root = createRoot(el)
        root.render(createElement(ServicesContext.Provider, { value: { doc: store } as unknown as Services }, createElement(BriefBooth, { briefId: n.id, onClose: () => {}, paths: null })))
      })
      plateOf(el.querySelector('.bb-src')!, tool, name)
    })
  }

  it('brief.css draws no tab ground of its own: the plate is frame.css’s, only placed and scaled', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/brief/brief.css'), 'utf8') + readFileSync(resolve(process.cwd(), 'src/brief/research.css'), 'utf8')
    expect(css).not.toMatch(/\.(bn|tn)-tab\b|\.tab\b/)
    expect(css).not.toMatch(/\.fr-plate[^{]*\{[^}]*\b(background|color|font|border)\b/)
    // scaled on the wrapper only: 0.7 of the plate (34 px → 24 px), held at that on screen down to 50% zoom
    expect(css).toMatch(/\.nd-plate\s*\{[^}]*transform:\s*scale\(calc\(\.7 \/ clamp\(\.5, var\(--nz, 1\), 1\)\)\)/)
  })
})
