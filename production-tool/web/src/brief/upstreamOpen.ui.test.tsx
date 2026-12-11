// @vitest-environment happy-dom
// Nodes from the other tools open their own document (features/pt-upstream-node-open.clan; Shrey 2026-12-11: "the brief,
// research and ideation nodes don't open the actual thing"). A spun-off node holds its parent's manifest id, which the OS
// cannot open (GET /api/t/{t}/d/<uuid> is a 400 and the shell lands on home): the library path comes from the host's
// /upstream (ui/shell/lineage.ts paths). An Ideation board's campaign says Ideation, and its Booth shows the campaign
// before the brief it carries.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import type { BriefNode, ProductionDocument, Sha256 } from '../contracts/types'
import { systemUpdate } from '../doc/store'
import { MAYA, modelStore } from '../test/model'
import { BriefBooth } from './BriefBooth'
import { BriefCard } from './BriefCard'
import { briefOpenUrl } from './feedWords'
import { newBrief } from './model'
import { documentPath } from './openPath'
import type { BriefSource, OsBriefRead } from './os'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SHA = (c: string) => `sha256:${c.repeat(64)}` as Sha256
const UUID = 'd1fd99bc-2267-4755-90a9-26e19b357500'
const PATH = 'doc-ie-napkin-brief-maker-d1fd99bc'
const BOARD_UUID = 'b4573b7f-ec76-42f6-8b45-65af5e1014ba'
const BOARD_PATH = 'doc-ie-napkin-ideation-b4573b7f'
const DATA = { project_name: 'Weekend by Rail', single_minded_proposition: 'The weekend starts when you sit down.', tone_and_world: ['Warm, wry, never preachy'] }
const read = (documentId: string, sha = SHA('b')): OsBriefRead => ({ documentId, title: 'Weekend by Rail', appId: 'ie.napkin.brief-maker', dataSha256: sha, version: 1, data: DATA })
const source = (reads: string[] = []): BriefSource => ({
  available: async () => true, list: async () => [],
  read: async (id) => { reads.push(id); return read(id, SHA('c')) },
  openUrl: (id) => `/?open=${encodeURIComponent(id)}`,
})

function routeNode(appId: 'ie.napkin.ideation' | 'ie.napkin.territories'): BriefNode {
  return {
    id: 'brief_01K7A0000000000000000000R1', v: 1, field_v: {}, title: 'Linea: Weekend by Rail',
    source: { document_id: BOARD_UUID, app_id: appId, data_sha256: SHA('a'), taken: 1, version: 1, at: '2026-12-11T09:00:00Z', how: 'spinoff' },
    spine: { proposition: 'The weekend starts when you sit down.', tone: 'Warm, wry, never preachy.' },
    route: { id: 't_started', version: 1, name: 'Already Started', thought: 'The weekend doesn’t start at the hotel. It starts at Platform 4.', why: 'The brief says the weekend starts when you sit down.', words: ['Platform 4. Weekend already in progress.'], palette: ['#F4C04E', '#1F2345'], not: ['SkyHop’s holiday-starts-at-the-gate line'] },
    carries: { brief: { title: 'Weekend by Rail', v: 1 }, research: { title: 'Lúnasa launch' } },
  } as BriefNode
}

async function project(b: BriefNode) {
  const store = modelStore()
  await store.create(MAYA, 'Weekend by Rail · Production')
  await systemUpdate(store, (d) => { d.briefs = { ...(d.briefs ?? {}), [b.id]: b } }, 'seed')
  return store
}

let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.restoreAllMocks() })

async function booth(b: BriefNode, paths: Record<string, string> | null, src: BriefSource = source()) {
  const store = await project(b)
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    root = createRoot(el)
    root.render(createElement(ServicesContext.Provider, { value: { doc: store } as unknown as Services }, createElement(BriefBooth, { briefId: b.id, onClose: () => {}, src, paths })))
  })
  return el
}
const button = (el: HTMLElement, t: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.startsWith(t)) as HTMLButtonElement | undefined
const openLink = (el: HTMLElement) => [...el.querySelectorAll('a')].find((a) => a.textContent?.startsWith('Open in'))

describe('where a node from another tool opens', () => {
  it('a node the person linked opens by the library path it holds; a spun-off one by the path the host gives for its id', () => {
    const linked = newBrief(read(PATH), 'link')
    const spun = newBrief(read(UUID), 'spinoff')
    expect(documentPath(linked, null)).toBe(PATH)
    expect(documentPath(spun, { [UUID]: PATH })).toBe(PATH)
    // never the manifest id: the OS answers it with a 400 and the shell lands on home
    expect(documentPath(spun, null)).toBeUndefined()
    expect(documentPath(spun, { other: 'doc-x' })).toBeUndefined()
  })

  it('the card links to the library path, and shows no link while the path is not known', async () => {
    const spun = newBrief(read(UUID), 'spinoff')
    const doc = (await project(spun)).get() as ProductionDocument
    expect(briefOpenUrl(doc, spun.id, { [UUID]: PATH })).toBe(`/?open=${PATH}`)
    expect(briefOpenUrl(doc, spun.id, null)).toBeUndefined()
    expect(renderToStaticMarkup(createElement(BriefCard, { doc, id: spun.id, openUrl: briefOpenUrl(doc, spun.id, null) }))).not.toContain('Open in')
  })

  it('the Booth opens and checks a spun-off brief at its library path, not its manifest id', async () => {
    const reads: string[] = []
    const el = await booth(newBrief(read(UUID), 'spinoff'), { [UUID]: PATH }, source(reads))
    expect(openLink(el)?.getAttribute('href')).toBe(`/?open=${PATH}`)
    await act(async () => { button(el, 'Check for a newer version')!.click(); await new Promise((r) => setTimeout(r, 10)) })
    expect(reads).toEqual([PATH])
    expect(el.textContent).toContain('Brief changed: update?')
  })

  it('while Napkin has not said where the brief is, Check is disabled and says why, and there is no Open link', async () => {
    const el = await booth(newBrief(read(UUID), 'spinoff'), null)
    const check = button(el, 'Check for a newer version')!
    expect(check.disabled).toBe(true)
    expect(check.title).toMatch(/Napkin/)
    expect(openLink(el)).toBeUndefined()
  })
})

describe('an Ideation campaign node', () => {
  it('says Ideation on its card, with Open in Ideation at the board’s library path', async () => {
    const b = routeNode('ie.napkin.ideation')
    const doc = (await project(b)).get() as ProductionDocument
    const html = renderToStaticMarkup(createElement(BriefCard, { doc, id: b.id, openUrl: briefOpenUrl(doc, b.id, { [BOARD_UUID]: BOARD_PATH }) }))
    expect(html).toContain('class="fr-plate fr-t-ideation"')
    expect(html).toContain('Ideation · Already Started · v1')
    expect(html).toContain('Open in Ideation')
    expect(html).toContain(`href="/?open=${BOARD_PATH}"`)
    expect(html).not.toContain('Territories')
  })

  it('its Booth shows the campaign first (line, palette, why, words, must not be), then the brief it carries', async () => {
    const el = await booth(routeNode('ie.napkin.ideation'), { [BOARD_UUID]: BOARD_PATH })
    const text = el.textContent ?? ''
    expect(el.querySelector('.sp-crumb')?.textContent).toContain('Ideation')
    expect(openLink(el)?.textContent).toContain('Open in Ideation')
    expect(openLink(el)?.getAttribute('href')).toBe(`/?open=${BOARD_PATH}`)
    expect(text).not.toContain('Territories')
    const campaign = text.indexOf('The campaign')
    expect(campaign).toBeGreaterThan(-1)
    for (const words of ['It starts at Platform 4.', 'The brief says the weekend starts', 'Platform 4. Weekend already in progress.', 'SkyHop’s holiday']) {
      expect(text.indexOf(words), words).toBeGreaterThan(campaign)
      expect(text.indexOf(words), words).toBeLessThan(text.indexOf('The brief it carries'))
    }
    expect(el.querySelectorAll('.bb-route .tn-sw i')).toHaveLength(2)
    expect(text.indexOf('Warm, wry, never preachy.')).toBeGreaterThan(text.indexOf('The brief it carries'))
  })

  it('a Territories node keeps Territories’ words and calls its section the route', async () => {
    const b = routeNode('ie.napkin.territories')
    const doc = (await project(b)).get() as ProductionDocument
    expect(renderToStaticMarkup(createElement(BriefCard, { doc, id: b.id, openUrl: '/x' }))).toContain('Open in Territories')
    const el = await booth(b, { [BOARD_UUID]: BOARD_PATH })
    expect(el.querySelector('.sp-crumb')?.textContent).toContain('Territories')
    expect(el.textContent).toContain('The route')
    // Its words are Territories'; only its tab is Ideation's plate, Territories having none (owner 2026-12-11).
    el.querySelectorAll('.nd-plate').forEach((p) => p.remove())
    expect(el.textContent).not.toContain('Ideation')
  })
})
