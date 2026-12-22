// @vitest-environment happy-dom
// The Storyboard's tiles while a frame waits on a question (#541: the Camera agent's question was cut off inside the tile,
// its answers out of sight, and the run waited unseen), and their version numbers after an update (#544).

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

import { ClanDocumentStore } from '../../../clan-store/src'
import { RouterContext, ServicesContext, ShellContext, type Services } from '../app/context'
import { Router, type HistoryLike } from '../app/route'
import { SnapshotStore, systemUpdate } from '../doc/store'
import { initialAppUi, type AppUi } from '../doc/ui'
import { ModelStore } from '../model/store'
import { ProjectIndex } from '../projects/projectIndex'
import type { MakeClan } from '../projects/session'
import { Shell } from '../projects/shell'
import { memoryStorage } from '../projects/storage'
import { MockRelay } from '../relay/mock'
import { addFrame, addShots, id, job, MAYA, SHA, seedStages, wasm } from '../test/model'
import { AskDock } from '../ui/AskDock'
import { Storyboard } from './Storyboard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const makeClan: MakeClan = (persistence, opts = {}) =>
  new ModelStore(new ClanDocumentStore({ wasm: wasm(), persistence, saveDebounceMs: 0, person: opts.person }), { debounceMs: 1, undo: opts.undo })
const ME = { participantId: MAYA.id, handle: 'maya', team: 'napkin', workspace: MAYA.tenant_id, tenant: { id: MAYA.tenant_id, agency: 'napkin' }, allow: { claude: true, makers: ['runway'] }, quotas: null }
const Q = 'Should this frame be a photo of the real build, or the plan as drawn?'

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

async function mount(asking: boolean) {
  const storage = memoryStorage()
  const app = new SnapshotStore<AppUi>({ ...initialAppUi(), me: ME }, null)
  const relay = new MockRelay({ renderer: { async render() { return [] } }, delayMs: 60_000, persistKey: null })
  const shell = new Shell({ relay, app, index: new ProjectIndex(storage, () => new Date('2026-12-21T10:00:00Z')), storage, remoteConfig: null, makeClan, summaryDelayMs: 1 })
  await shell.newProject()
  const services: Services = shell.get().session!.services
  await seedStages(services.doc)
  services.ui.update((u) => { u.stage = 'storyboard' })
  let shots: string[] = []
  await systemUpdate(services.doc, (d) => {
    const s = addShots(d, 2)
    shots = s.map((x) => x.id)
    // An update took out the version it replaced: shot 1 keeps its third drawing alone.
    addFrame(d, s[0], SHA('a'), { pick: true }).version = 3
    if (!asking) return
    const j = job(d, 'frame', [], null, { state: 'needs_input', node: { kind: 'shot', id: s[1].id }, purpose: 'frame first' })
    const q = id('q')
    d.jobs[j.id] = { ...j, ask_id: q }
    d.asks[q] = { id: q, v: 1, field_v: {}, node: { kind: 'shot', id: s[1].id }, job_id: j.id, crew: 'wren', state: 'open', answers: [],
      question: { id: q, kind: 'ambiguity', text: Q, options: [{ id: 'photo', label: 'A real photo', value: 'photo' }, { id: 'plan', label: 'As drawn', value: 'plan' }], allow_text: true } } as never
  })
  await services.doc.flush()
  const location = { pathname: '/', search: '' }
  const router = new Router({ base: '/', history: { pushState: () => {}, replaceState: () => {}, back: () => {} } as unknown as HistoryLike, location, win: { addEventListener: () => {} } as never })
  const el = document.createElement('div')
  document.body.appendChild(el)
  act(() => {
    root = createRoot(el)
    root.render(createElement(ShellContext.Provider, { value: shell }, createElement(RouterContext.Provider, { value: router }, createElement(ServicesContext.Provider, { value: services },
      createElement(Storyboard), createElement(AskDock)))))
  })
  await settle()
  return { el, shots }
}

const tile = (el: HTMLElement, n: number) => el.querySelector(`article[aria-label="Shot ${n}"]`) as HTMLElement
const answers = (at: Element | null) => [...(at?.querySelectorAll('.askcard-opt') ?? [])].map((b) => b.textContent)

describe('a frame that waits on an answer (#541)', () => {
  it('its tile says so with a way in, and the whole question shows on the screen, never inside the tile', async () => {
    const { el } = await mount(true)
    expect(tile(el, 2).querySelector('.askcard')).toBeNull()
    expect(tile(el, 2).querySelector('.sb-frameask')?.textContent).toBe('Waiting for your answerAnswer')
    await settle(400) // the dock waits a moment for a card in its place
    expect(document.querySelector('.askdock .askcard-q')?.textContent).toBe(Q)
    expect(answers(document.querySelector('.askdock'))).toEqual(['A real photo', 'As drawn'])
  })

  it('Answer opens the shot, with the question and its answers at the top, once', async () => {
    const { el } = await mount(true)
    act(() => { (tile(el, 2).querySelector('.sb-frameask button') as HTMLButtonElement).click() })
    await settle(400)
    const booth = document.querySelector('[data-shot-booth]')
    expect(booth?.querySelector('.askcard-q')?.textContent).toBe(Q)
    expect(answers(booth)).toEqual(['A real photo', 'As drawn'])
    expect(document.querySelectorAll('.askcard')).toHaveLength(1)
  })
})

describe('a frame\'s version number (#544)', () => {
  it('is the version it is, not how many are kept', async () => {
    const { el } = await mount(false)
    expect(tile(el, 1).querySelector('.sb-vtag')?.textContent).toBe('v3')
    act(() => { (tile(el, 1).querySelector('.sb-num') as HTMLElement).click() })
    await settle()
    expect([...document.querySelectorAll('[data-shot-booth] .vers button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Version 3'])
  })
})
