// @vitest-environment happy-dom
// Assets › From Napkin (features/pt-from-napkin-any.clan; owner, UAT 2026-12-14: one button, three options): Brief · Research ·
// Ideation board at the top, each listing that kind from the library (its app id), this client's only (UAT 2026-12-21, #523), other
// clients' behind a search or "for all clients", asked about before they are linked; an empty list says what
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
    { path: 'doc-b-loose', app_id: 'ie.napkin.brief-maker', title: 'Loose brief', updated_at: '2026-09-01T10:00:00Z' },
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
    const lib = /\/library\?app=([^&]+)(?:&client=([^&]+))?/.exec(url)
    if (lib) return json({ items: (LIB[decodeURIComponent(lib[1])] ?? []).filter((i) => !lib[2] || i.client?.id === lib[2]) })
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
    root.render(createElement(ServicesContext.Provider, { value: { doc: store } as unknown as Services }, createElement(BriefsFromNapkin, { env, src: n.src, clientId: opts.clientId, clientName: opts.clientId ? 'Linea' : undefined })))
  })
  await settle()
  const choose = async (label: string) => {
    const b = [...el.querySelectorAll('.fn-kinds button')].find((x) => x.textContent === label) as HTMLButtonElement
    await act(async () => { b.click() })
    await settle()
  }
  const press = async (label: string) => {
    const b = [...el.querySelectorAll('button')].find((x) => x.textContent === label) as HTMLButtonElement
    await act(async () => { b.click() })
    await settle()
  }
  const search = async (words: string) => {
    const box = el.querySelector('input[type=search]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, words)
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
  }
  const titles = () => [...el.querySelectorAll('.fn-row .t b')].map((b) => b.textContent)
  return { el, store, asked: n.asked, choose, titles, press, search }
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

  it('lists this client’s only, and asks Napkin for no other client’s; a film with no client, those with none (#523)', async () => {
    const { asked, titles } = await mount({ clientId: 'cli_00000001' })
    expect(titles()).toEqual(['Linea brief'])
    expect(asked.filter((u) => u.includes('/library?'))).toEqual(['/api/t/t_agency/library?app=ie.napkin.brief-maker&client=cli_00000001'])
    act(() => root?.unmount())
    expect((await mount()).titles()).toEqual(['Loose brief'])
  })

  it('other clients’ come only from a search or "for all clients", each naming its client', async () => {
    const { el, titles, search, press } = await mount({ clientId: 'cli_00000001' })
    await search('new')
    expect(titles()).toEqual(['Linea brief', 'New other brief'])
    expect(el.textContent).toContain('Other clients · 1')
    await search('')
    expect(titles()).toEqual(['Linea brief'])
    await press('Show briefs for all clients')
    expect(titles()).toEqual(['Linea brief', 'New other brief', 'Old other brief', 'Loose brief'])
    await search('old')
    expect(titles()).toEqual(['Old other brief'])
    await press('Only Linea')
    expect(titles()).toEqual(['Linea brief'])
  })

  it('another client’s asks before it is linked; Cancel leaves it', async () => {
    const { el, asked, search, press } = await mount({ clientId: 'cli_00000001', canvas: true })
    const read = () => asked.some((u) => u.includes('/d/doc-b-new/'))
    await search('new other')
    const link = [...el.querySelectorAll('.fn-row')].find((r) => r.textContent?.includes('New other brief'))!.querySelector('button')!
    await act(async () => { link.click() })
    expect(el.querySelector('.fn-ask')?.textContent).toBe('This is Other’s. Link it into Linea’s film?')
    expect(read()).toBe(false)
    await press('Cancel')
    expect(el.querySelector('.fn-ask')).toBeNull()
    await act(async () => { ([...el.querySelectorAll('.fn-row')].find((r) => r.textContent?.includes('New other brief'))!.querySelector('button') as HTMLButtonElement).click() })
    await press('Link it')
    expect(read()).toBe(true)
  })

  it('an empty list says plainly what is missing', async () => {
    const { el, choose } = await mount({ clientId: 'cli_00000001' })
    await choose('Research')
    expect(el.querySelector('h4')?.textContent).toBe('Research · 0')
    expect(el.textContent).toContain('No research for this client yet.')
  })

  it('a board with no greenlit campaign adds nothing and says so', async () => {
    const { el, store, choose, titles } = await mount({ clientId: 'cli_00000001', canvas: true })
    await choose('Ideation board')
    expect(titles()).toEqual(['Linea board'])
    const link = [...el.querySelectorAll('.fn-row button')].find((b) => b.textContent === 'Link') as HTMLButtonElement
    await act(async () => { link.click() })
    await settle()
    expect(el.querySelector('[role=status]')?.textContent).toBe('Greenlight a campaign on the board first.')
    expect(Object.keys(store.get().briefs ?? {})).toHaveLength(0)
  })
})
