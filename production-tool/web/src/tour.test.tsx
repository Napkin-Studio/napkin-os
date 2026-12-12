// @vitest-environment happy-dom
// Guided tours (features/guided-tours.clan, Package E): the data-tour hooks the Production tour points at stay on the
// elements the tour names (app/src/tour/hooks.ts PROD_HOOKS is the contract), and Root mounts the tour only once a project
// is open and nothing else holds the screen. Adding a hook changes nothing else on a page.

import { act, createElement } from 'react'
import { createRoot, type Root as ReactRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The tour engine is the shell's (app/src/tour, with its own tests): here only what Production gives it is looked at.
vi.mock('@napkin/app/tour', () => ({
  TourHost: (p: { here: string; mayStart: boolean; tours: string[] }) =>
    createElement('i', { 'data-testid': 'tour-host', 'data-here': p.here, 'data-may-start': String(p.mayStart), 'data-tours': p.tours.join() }),
}))
vi.mock('./App', () => ({ App: () => createElement('main', { 'data-testid': 'app' }) }))
vi.mock('./lib/idb', () => ({ idbPut: async () => {}, idbGet: async () => undefined }))

import { PROD_HOOKS } from '@napkin/app/tour/hooks'
import { ClanDocumentStore } from '../../clan-store/src'
import { RouterContext, ServicesContext, ShellContext } from './app/context'
import { Router, type HistoryLike } from './app/route'
import { CanvasToolbar } from './canvas/chrome/CanvasChrome'
import type { CanvasChrome } from './canvas/chrome/controls'
import { SnapshotStore, updateDoc } from './doc/store'
import { initialAppUi, type AppUi } from './doc/ui'
import { mainStoryboard, shotsOf } from './model/selectors'
import { ModelStore } from './model/store'
import { ProjectIndex } from './projects/projectIndex'
import type { MakeClan } from './projects/session'
import { Shell, type ShellState } from './projects/shell'
import { memoryStorage } from './projects/storage'
import { AccessStore } from './relay/access'
import { MockRelay } from './relay/mock'
import { addFrame, addShots, MAYA, seedStages, SHA, wasm } from './test/model'
import { DocMenu } from './ui/chrome/DocMenu'
import { FramePortals } from './ui/shell/FramePortals'
import { Storyboard } from './stages/Storyboard'
import { Root } from './Root'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const here = (p: string) => new URL(p, import.meta.url).pathname
const ME = { participantId: MAYA.id, handle: 'maya', team: 'napkin', workspace: MAYA.tenant_id, tenant: { id: MAYA.tenant_id, agency: 'napkin' }, allow: { claude: true, makers: ['runway', 'google'] }, quotas: null }
const makeClan: MakeClan = (persistence, opts = {}) =>
  new ModelStore(new ClanDocumentStore({ wasm: wasm(), persistence, saveDebounceMs: 0, person: opts.person }), { debounceMs: 1, undo: opts.undo })

let root: ReactRoot | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })
const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)) }) }
const tour = (el: ParentNode, id: string) => el.querySelector(`[data-tour="${id}"]`)

function memoryRouter(): Router {
  const location = { pathname: '/', search: '' }
  const history = { pushState() {}, replaceState() {}, back() {} } as unknown as HistoryLike
  return new Router({ base: '/', history, location, win: { addEventListener: () => {} } as never })
}

/** A real shell with a film that has three drawn shots, wired as Production wires a page. */
async function film() {
  Object.defineProperty(window, 'innerWidth', { value: 1600, configurable: true })
  const storage = memoryStorage()
  const app = new SnapshotStore<AppUi>({ ...initialAppUi(), me: ME, providerChoice: 'runway' }, null)
  const relay = new MockRelay({ renderer: { async render() { return [] } }, delayMs: 60_000, persistKey: null })
  const shell = new Shell({ relay, app, index: new ProjectIndex(storage, () => new Date('2026-12-10T10:00:00Z')), storage, remoteConfig: null, makeClan, summaryDelayMs: 1 })
  await shell.newProject()
  const services = shell.get().session!.services
  await seedStages(services.doc)
  await updateDoc(services.doc, (d) => {
    addShots(d, 3, { status: 'planned' }).forEach((s, i) => addFrame(d, s, SHA('abc'[i]), { pick: true }))
  }, 'three drawn shots')
  await services.doc.flush()
  const show = (node: ReturnType<typeof createElement>) => {
    const el = document.body.appendChild(document.createElement('div'))
    act(() => {
      root = createRoot(el)
      root.render(createElement(ShellContext.Provider, { value: shell },
        createElement(RouterContext.Provider, { value: memoryRouter() }, createElement(ServicesContext.Provider, { value: services }, node))))
    })
    return el
  }
  return { shell, services, show }
}

describe('the hooks are on the elements the tour names', () => {
  it('the canvas rail', () => {
    const chrome: CanvasChrome = { tool: () => 'select', setTool: () => {}, zoom: () => 1, zoomBy: () => {}, fitAll: () => {}, fitRect: () => {}, onChange: () => () => {}, setPen: () => {} }
    // The desk's rail; the narrow one (vertical) carries the same attribute and needs a whole project to draw.
    const html = renderToStaticMarkup(createElement(CanvasToolbar, { chrome, ratio: '16:9', onNode: () => {} }))
    expect(html).toMatch(/<div class="canvas-toolbar rail"[^>]*data-tour="prod\.rail"/)
  })

  it('the storyboard, + Add shot and Make clips, and the shot panel when a shot is opened', async () => {
    const { show, services } = await film()
    const el = show(createElement(Storyboard))
    await settle()
    expect(tour(el, 'prod.storyboard')?.getAttribute('aria-label')).toBe('Storyboard')
    expect(tour(el, 'prod.add-shot')?.textContent).toBe('+ Add shot')
    expect(tour(el, 'prod.make-clips')?.textContent).toBe('Make clips')
    expect(tour(el, 'prod.shot-panel')).toBeNull()
    const first = shotsOf(services.doc.get(), mainStoryboard(services.doc.get())!.id)[0]
    await act(async () => { el.querySelector<HTMLElement>(`[data-shot-card="${first.id}"]`)?.click() })
    await settle()
    expect(tour(el, 'prod.shot-panel')?.getAttribute('data-shot-booth')).toBe(first.id)
  })

  it('the Share menu, and Portals with its menu and the Link a brief… row', async () => {
    const { show } = await film()
    const menu = show(createElement(DocMenu, { part: 'share', close: () => {} }))
    expect(tour(menu, 'prod.share-menu')?.getAttribute('data-view')).toBe('share')
    act(() => root?.unmount())
    root = null
    const el = show(createElement(FramePortals))
    const button = tour(el, 'prod.portals') as HTMLButtonElement
    expect(button.getAttribute('data-testid')).toBe('portals')
    expect(tour(document, 'prod.portals-menu')).toBeNull()
    await act(async () => { button.click() })
    await settle()
    expect(tour(document, 'prod.portals-menu')?.querySelector('[data-testid="portals-panel"]')).toBeTruthy()
    expect(tour(document, 'prod.link-brief')?.getAttribute('data-testid')).toBe('portals-link')
  })
})

/** Every non-test file under src (the rest of the hooks sit in components that need a whole room or the canvas to draw). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [readFileSync(p, 'utf8')] : []
  })
}

describe('every PROD_HOOKS id is written on an element in the source', () => {
  const all = sources(here('.')).join('\n')
  for (const id of PROD_HOOKS) {
    it(id, () => expect(all).toMatch(new RegExp(`(data-tour|tour|linkTour)=\\{?"${id.replace('.', '\\.')}"|'data-tour', '${id.replace('.', '\\.')}'`)))
  }

  it('the picture-only canvas cards carry none (the canvas engine draws them)', () => {
    const cards = readFileSync(here('./canvas/nodes/cards.tsx'), 'utf8')
    expect(cards).not.toContain('data-tour')
  })
})

describe('Root mounts the tour', () => {
  function fakeShell(patch: Partial<ShellState>) {
    let state: ShellState = { view: 'home', session: null, busy: null, notice: null, started: true, pending: 0, ...patch }
    const subs = new Set<() => void>()
    const app = new SnapshotStore<AppUi>({ ...initialAppUi(), me: { ...ME, projects: 0 } as never }, null)
    return {
      get: () => state,
      subscribe: (fn: () => void) => { subs.add(fn); return () => subs.delete(fn) },
      set(p: Partial<ShellState>) { state = { ...state, ...p }; for (const fn of subs) fn() },
      newProject: vi.fn(() => new Promise(() => {})),
      deps: { app, relay: { kind: 'mock' }, remoteConfig: null },
    }
  }
  const SESSION = { id: 'p1', services: {}, initialCanvas: null } as never
  async function mount(shell: ReturnType<typeof fakeShell>) {
    const el = document.body.appendChild(document.createElement('div'))
    root = createRoot(el)
    await act(async () => root!.render(createElement(Root, { shell: shell as unknown as Shell, access: new AccessStore(), router: memoryRouter() })))
    return el
  }

  it('not while no project is open (the first call to /api/me/tours is never a new visitor\'s first request)', async () => {
    const el = await mount(fakeShell({}))
    expect(el.querySelector('[data-testid="tour-host"]')).toBeNull()
  })

  it('once a project is open: here "prod", the one tour, and no frame', async () => {
    const shell = fakeShell({ view: 'project', session: SESSION })
    const el = await mount(shell)
    const host = el.querySelector('[data-testid="tour-host"]')!
    expect(host.getAttribute('data-here')).toBe('prod')
    expect(host.getAttribute('data-tours')).toBe('prod')
    expect(host.getAttribute('data-may-start')).toBe('true')
  })

  it('mayStart is false while the shell is busy (opening, downloading) or works on, and while a modal is up', async () => {
    const shell = fakeShell({ view: 'project', session: SESSION, busy: 'Downloading the project…' })
    const el = await mount(shell)
    const may = () => el.querySelector('[data-testid="tour-host"]')!.getAttribute('data-may-start')
    expect(may()).toBe('false')
    await act(async () => shell.set({ busy: null, pending: 1 }))
    expect(may()).toBe('false')
    await act(async () => shell.set({ pending: 0 }))
    expect(may()).toBe('true')
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    await settle()
    expect(may()).toBe('false')
    dialog.remove()
    await settle()
    expect(may()).toBe('true')
  })
})
