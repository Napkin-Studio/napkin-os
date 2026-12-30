// @vitest-environment happy-dom
// Assets › From Napkin (features/pt-from-napkin-any.clan; owner, UAT 2026-12-14: one button, three options): Brief · Research ·
// Ideation board at the top, each listing that kind from the library (its app id), this client's first; an empty list says what
// is missing; a board with no greenlit campaign adds nothing and says so. No live calls: the OS answers through a fake fetch.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import { MAYA, modelStore } from '../test/model'
import type { NodeEnv } from '../canvas/nodes/nodes'
import { BriefsFromNapkin } from './FromNapkin'
import { osBriefSource } from './os'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Item = { path: string; app_id: string; title: string; updated_at: string; client?: { id: string; name: string } }
const LIB: Record<string, Item[]> = {
  'ie.napkin.brief-maker': [
    { path: 'doc-b-old', app_id: 'ie.napkin.brief-maker', title: 'Old other brief', updated_at: '2026-11-01T10:00:00Z', client: { id: 'cli_00000002', name: 'Other' } },
    { path: 'doc-b-new', app_id: 'ie.napkin.brief-maker', title: 'New other brief', updated_at: '2026-12-10T10:00:00Z', client: { id: 'cli_00000002', name: 'Other' } },
    { path: 'doc-b-mine', app_id: 'ie.napkin.brief-maker', title: 'Linea brief', updated_at: '2026-10-01T10:00:00Z', client: { id: 'cli_00000001', name: 'Linea' } },
  ],
  'ie.napkin.campaign-research': [],
  'ie.napkin.ideation': [{ path: 'doc-board', app_id: 'ie.napkin.ideation', title: 'Linea board', updated_at: '2026-12-12T10:00:00Z', client: { id: 'cli_00000001', name: 'Linea' } }],
}
const BOARD = { schema_version: 1, title: 'Linea board', board: { ideas: {}, themes: {}, people: {} }, crew: [], territories: [{ id: 't_one', name: 'One', status: 'live' }], greenlit: [] }

/** The OS shell API, answered here; every URL asked is kept. */
function napkin() {
  const asked: string[] = []
  const fetcher = async (url: string) => {
    asked.push(url)
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/session') return json({ tenant: 't_agency' })
    const lib = /\/library\?app=([^&]+)/.exec(url)
    if (lib) return json({ items: LIB[decodeURIComponent(lib[1])] ?? [] })
    if (url.includes('/d/doc-board/data')) return json({ path: 'doc-board', title: 'Linea board', app_id: 'ie.napkin.ideation', data_sha256: `sha256:${'c'.repeat(64)}`, version: 1, data: BOARD })
    return new Response('', { status: 404 })
  }
  return { asked, src: osBriefSource('', fetcher) }
}

let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5)) })

async function mount(opts: { clientId?: string; canvas?: boolean } = {}) {
  const store = modelStore()
  await store.create(MAYA, 'Blank', true)
  const n = napkin()
  // A board with nothing to bring never reaches the canvas: a stand-in is enough here (the placing is fromNapkin.test.ts's).
  const env = opts.canvas ? ({ canvas: {}, doc: store } as unknown as NodeEnv) : null
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    root = createRoot(el)
    root.render(createElement(ServicesContext.Provider, { value: { doc: store } as unknown as Services }, createElement(BriefsFromNapkin, { env, src: n.src, clientId: opts.clientId })))
  })
  await settle()
  const choose = async (label: string) => {
    const b = [...el.querySelectorAll('.fn-kinds button')].find((x) => x.textContent === label) as HTMLButtonElement
    await act(async () => { b.click() })
    await settle()
  }
  const titles = () => [...el.querySelectorAll('.fn-row .t b')].map((b) => b.textContent)
  return { el, store, asked: n.asked, choose, titles }
}

describe('Assets › From Napkin', () => {
  it('offers three choices, Brief first', async () => {
    const { el } = await mount()
    expect([...el.querySelectorAll('.fn-kinds button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')]))
      .toEqual([['Brief', 'true'], ['Research', 'false'], ['Ideation board', 'false']])
  })

  it('each choice lists its kind from the library by its app id', async () => {
    const { asked, choose } = await mount()
    await choose('Research')
    await choose('Ideation board')
    const libs = asked.filter((u) => u.includes('/library?'))
    expect(libs).toEqual([
      '/api/t/t_agency/library?app=ie.napkin.brief-maker',
      '/api/t/t_agency/library?app=ie.napkin.campaign-research',
      '/api/t/t_agency/library?app=ie.napkin.ideation',
    ])
  })

  it('lists this client’s first, each part newest first; with no client, newest first', async () => {
    expect((await mount({ clientId: 'cli_00000001' })).titles()).toEqual(['Linea brief', 'New other brief', 'Old other brief'])
    act(() => root?.unmount())
    expect((await mount()).titles()).toEqual(['New other brief', 'Old other brief', 'Linea brief'])
  })

  it('an empty list says plainly what is missing', async () => {
    const { el, choose } = await mount({ clientId: 'cli_00000001' })
    await choose('Research')
    expect(el.querySelector('h4')?.textContent).toBe('Research · 0')
    expect(el.textContent).toContain('No research for this client yet.')
  })

  it('a board with no greenlit campaign adds nothing and says so', async () => {
    const { el, store, choose, titles } = await mount({ canvas: true })
    await choose('Ideation board')
    expect(titles()).toEqual(['Linea board'])
    const link = [...el.querySelectorAll('.fn-row button')].find((b) => b.textContent === 'Link') as HTMLButtonElement
    await act(async () => { link.click() })
    await settle()
    expect(el.querySelector('[role=status]')?.textContent).toBe('Greenlight a campaign on the board first.')
    expect(Object.keys(store.get().briefs ?? {})).toHaveLength(0)
  })
})
