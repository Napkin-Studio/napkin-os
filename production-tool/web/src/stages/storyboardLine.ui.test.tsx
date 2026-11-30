// @vitest-environment happy-dom
// A line typed on a storyboard added on the canvas is that storyboard's script (UAT golden re-test 2026-11-30,
// item 3). The live project had no script at all (its first storyboard was planned from the brief): the person added
// a Storyboard with + Node, typed a line in its box and clicked away, then opened it. Plan shots and Open script
// stayed off ("Write the script first") and the line was not in the page's box. The blur save (#388) wrote only to a
// script the storyboard already had, and the page reads the storyboard's own script (scriptOfStoryboard).
// This follows the real path: + Node's createNode on our own canvas engine, the canvas's scriptFor (NodeLayer's),
// the card's box typed into and left, then the Storyboard page, and a reload.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../canvas/adapter/excalidraw/serialize', () => ({ serializeScene: () => '{}' }))
vi.mock('../lib/idb', () => ({ idbPut: async () => {}, idbGet: async () => undefined }))
import { ClanDocumentStore } from '../../../clan-store/src'
import { RouterContext, ServicesContext, ShellContext, type Services } from '../app/context'
import { Router, type HistoryLike } from '../app/route'
import { canvasActions } from '../canvas/chrome/actions'
import { CanvasController } from '../canvas/controller'
import { newScriptFor } from '../canvas/nodes/make'
import { cardOf, createNode, seedNodes } from '../canvas/nodes/nodes'
import { SnapshotStore, systemUpdate } from '../doc/store'
import { initialAppUi, type AppUi } from '../doc/ui'
import { ModelStore } from '../model/store'
import { mainScript, mainStoryboard, scriptOfStoryboard, scriptText } from '../model/selectors'
import { ProjectIndex } from '../projects/projectIndex'
import type { MakeClan } from '../projects/session'
import { Shell } from '../projects/shell'
import { memoryStorage } from '../projects/storage'
import { MockRelay } from '../relay/mock'
import { addShots, id, MAYA, seedStages, wasm } from '../test/model'
import { addScene } from '../script/edits'
import { updateDoc } from '../doc/store'
import { PromptStart } from '../ui/prompt/PromptStart'
import { Storyboard } from './Storyboard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const makeClan: MakeClan = (persistence, opts = {}) =>
  new ModelStore(new ClanDocumentStore({ wasm: wasm(), persistence, saveDebounceMs: 0, person: opts.person }), { debounceMs: 1, undo: opts.undo })
const ME = { participantId: MAYA.id, handle: 'maya', team: 'napkin', workspace: MAYA.tenant_id, tenant: { id: MAYA.tenant_id, agency: 'napkin' }, allow: { claude: true, makers: ['runway', 'google', 'ideogram', 'magnific'] }, quotas: null, projects: 0 }
const LINE = 'Retest line: a tired worker cracks a cold can at three.'

function memoryRouter(): Router {
  const location = { pathname: '/', search: '' }
  const history: HistoryLike = {
    pushState: (_s, _u, url) => { const [p, q] = String(url).split('?'); location.pathname = p; location.search = q ? `?${q}` : '' },
    replaceState: (_s, _u, url) => { const [p, q] = String(url).split('?'); location.pathname = p; location.search = q ? `?${q}` : '' },
    back: () => {},
  } as HistoryLike
  return new Router({ base: '/', history, location, win: { addEventListener: () => {} } as never })
}

let root: Root | null = null
let off: (() => void) | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  off?.()
  off = null
  document.body.innerHTML = ''
})

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)) }) }

function show(shell: Shell, services: Services, el: ReturnType<typeof createElement>) {
  act(() => root?.unmount())
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  act(() => {
    root = createRoot(host)
    root.render(createElement(ShellContext.Provider, { value: shell }, createElement(RouterContext.Provider, { value: memoryRouter() },
      createElement(ServicesContext.Provider, { value: services }, el))))
  })
  return host
}

function typeAndLeave(area: HTMLTextAreaElement, text: string) {
  act(() => {
    area.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => area.blur())
}

/** The live project's shape: a storyboard planned from the brief, with shots, and no script anywhere. */
async function scriptlessProject() {
  const storage = memoryStorage()
  const index = new ProjectIndex(storage, () => new Date('2026-11-30T10:00:00Z'))
  const app = new SnapshotStore<AppUi>({ ...initialAppUi(), providerChoice: 'runway', me: ME }, null)
  const relay = new MockRelay({ renderer: { async render() { return [] } }, delayMs: 2000, persistKey: null })
  const shell = new Shell({ relay, app, index, storage, remoteConfig: null, makeClan, summaryDelayMs: 1 })
  const entry = await shell.newProject()
  const services: Services = shell.get().session!.services
  await seedStages(services.doc)
  await systemUpdate(services.doc, (d) => {
    for (const l of Object.values(d.links)) if (l.from.kind === 'script') delete d.links[l.id]
    for (const id of Object.keys(d.scripts)) delete d.scripts[id]
    addShots(d, 2)
  }, 'a storyboard planned from the brief, no script')
  await services.doc.flush()
  const sent = vi.spyOn(services.runner, 'submit')
  return { shell, services, storage, entry, sent }
}

describe('a line typed on a storyboard added on the canvas', () => {
  it('is its script: Plan shots and Open script go on, the page\'s box shows it, the main storyboard is untouched, and a reload keeps it', async () => {
    const { shell, services, storage, entry, sent } = await scriptlessProject()
    expect(Object.keys(services.doc.get().scripts)).toHaveLength(0)
    const mainSb = mainStoryboard(services.doc.get())!.id

    // The canvas, as NodeLayer mounts it: the seeded nodes, and its scriptFor (a Script node beside a storyboard).
    const { OwnAdapter } = await import('../canvas/adapter/own/adapter')
    const canvas = new OwnAdapter()
    canvas.resize(1600, 1000, 0, 0)
    canvas.transact((els) => [...els, ...seedNodes(canvas, services.doc.get())], { undoable: false })
    off = canvasActions.register({ scriptFor: async (storyboardId) => ({ scriptId: (await newScriptFor({ canvas, doc: services.doc }, storyboardId)).scriptId }) })

    // + Node → Storyboard.
    const el = await createNode({ canvas, doc: services.doc }, 'storyboard')
    const sb = cardOf(el)!.id
    expect(services.doc.get().storyboards[sb].title).toBe('Storyboard 2')

    // The node's box on the canvas: type the line, click elsewhere.
    const card = show(shell, services, createElement(PromptStart, { kind: 'storyboard', nodeId: sb, place: 'card' }))
    typeAndLeave(card.querySelector('textarea')!, LINE)
    await settle()

    const d = services.doc.get()
    const own = scriptOfStoryboard(d, sb)
    expect(own).toBeTruthy()
    expect(scriptText(d, own!.id)).toBe(LINE)
    // A Script node beside it on the canvas, driving it: the line is where the person can see it.
    expect(canvas.elements().some((e) => !e.isDeleted && cardOf(e)?.kind === 'script' && cardOf(e)?.id === own!.id)).toBe(true)
    // The brief's storyboard does not take this storyboard's script as its own.
    expect(mainScript(d)).toBeUndefined()
    expect(scriptOfStoryboard(d, mainSb)).toBeUndefined()
    // The card keeps the line in its box, and offers Plan shots.
    expect((card.querySelector('textarea') as HTMLTextAreaElement).value).toBe(LINE)

    // Open the storyboard.
    services.ui.update((u) => { u.openNode = { ...u.openNode, storyboard: sb }; u.stage = 'storyboard' })
    const page = show(shell, services, createElement(Storyboard))
    await settle()
    const plan = [...page.querySelectorAll('.editor button.btn.primary')].find((b) => b.textContent === 'Plan shots') as HTMLButtonElement
    expect(plan).toBeTruthy()
    expect(plan.disabled).toBe(false)
    expect(plan.title).not.toBe('Write the script first')
    const openScript = [...page.querySelectorAll('button')].find((b) => b.textContent === 'Open script') as HTMLButtonElement
    expect(openScript.disabled).toBe(false)
    expect((page.querySelector('.sb-empty textarea') as HTMLTextAreaElement).value).toBe(LINE)
    expect(sent).not.toHaveBeenCalled()

    // A reload: a new shell over the same storage opens the project with the line still the storyboard's script.
    act(() => root?.unmount())
    root = null
    await services.doc.flush()
    await shell.get().session!.close()
    const again = new Shell({ ...shell.deps, index: new ProjectIndex(storage) })
    await again.index.load()
    await again.start()
    expect(again.get().session!.id).toBe(entry.id)
    const after = again.get().session!.services
    expect(scriptText(after.doc.get(), scriptOfStoryboard(after.doc.get(), sb)!.id)).toBe(LINE)
    after.ui.update((u) => { u.openNode = { ...u.openNode, storyboard: sb }; u.stage = 'storyboard' })
    const reloaded = show(again, after, createElement(Storyboard))
    await settle()
    const plan2 = [...reloaded.querySelectorAll('.editor button.btn.primary')].find((b) => b.textContent === 'Plan shots') as HTMLButtonElement
    expect(plan2.disabled).toBe(false)
    expect((reloaded.querySelector('.sb-empty textarea') as HTMLTextAreaElement).value).toBe(LINE)
  })

  it('typed on the Storyboard page with no canvas mounted, it is the storyboard\'s script too', async () => {
    const { shell, services } = await scriptlessProject()
    const sb = id('storyboard')
    await systemUpdate(services.doc, (d) => { d.storyboards[sb] = { id: sb, v: 1, field_v: {}, title: 'Storyboard 2', ratio: '16:9', target_s: 10 } }, 'add a storyboard')
    services.ui.update((u) => { u.openNode = { ...u.openNode, storyboard: sb }; u.stage = 'storyboard' })
    const page = show(shell, services, createElement(Storyboard))
    await settle()
    const plan = () => [...page.querySelectorAll('.editor button.btn.primary')].find((b) => b.textContent === 'Plan shots') as HTMLButtonElement
    expect(plan().disabled).toBe(true)
    typeAndLeave(page.querySelector('.sb-empty textarea') as HTMLTextAreaElement, LINE)
    await settle()
    expect(plan().disabled).toBe(false)
    expect((page.querySelector('.sb-empty textarea') as HTMLTextAreaElement).value).toBe(LINE)
    expect(mainScript(services.doc.get())).toBeUndefined()
  })
})

/** The round 1 flow up to the line: + Node → Storyboard on the own engine, the line typed in its card and left. With
 *  `canvasScript` false, no canvas makes the Script node (typed while the canvas was not mounted): the script is in
 *  the document only. */
async function lineOnCanvas(canvasScript = true) {
  const p = await scriptlessProject()
  const { shell, services } = p
  const { OwnAdapter } = await import('../canvas/adapter/own/adapter')
  const canvas = new OwnAdapter()
  canvas.resize(1600, 1000, 0, 0)
  canvas.transact((els) => [...els, ...seedNodes(canvas, services.doc.get())], { undoable: false })
  if (canvasScript) off = canvasActions.register({ scriptFor: async (storyboardId) => ({ scriptId: (await newScriptFor({ canvas, doc: services.doc }, storyboardId)).scriptId }) })
  const el = await createNode({ canvas, doc: services.doc }, 'storyboard')
  const sb = cardOf(el)!.id
  const card = show(shell, services, createElement(PromptStart, { kind: 'storyboard', nodeId: sb, place: 'card' }))
  typeAndLeave(card.querySelector('textarea')!, LINE)
  await settle()
  act(() => root?.unmount())
  root = null
  const own = scriptOfStoryboard(services.doc.get(), sb)!.id
  expect(scriptText(services.doc.get(), own)).toBe(LINE)
  // The canvas's delete path, as Character's 🗑 and Delete key use it.
  const ctrl = new CanvasController(canvas, services)
  await ctrl.sync.nodes(canvas.elements())
  return { ...p, canvas, ctrl, sb, own, sbEl: el }
}

const scriptEl = (canvas: { elements: () => { id: string; isDeleted?: boolean; customData?: unknown }[] }, scriptId: string) =>
  canvas.elements().find((e) => !e.isDeleted && cardOf(e as never)?.kind === 'script' && cardOf(e as never)?.id === scriptId)

describe('deleting a storyboard whose line made its script (UAT golden re-test round 2)', () => {
  it('takes the Script node made only for its line, so the brief\'s storyboard does not take it as its script; undo brings both back', async () => {
    const { services, canvas, ctrl, sb, own, sbEl } = await lineOnCanvas()
    const mainSb = mainStoryboard(services.doc.get())!.id
    const sEl = scriptEl(canvas, own)!
    expect(sEl).toBeTruthy()

    const r = ctrl.deleteElements([sbEl.id])!
    expect(r.ids).toContain(sEl.id)
    await ctrl.sync.nodes(canvas.elements({ includeDeleted: true }))
    const d = services.doc.get()
    expect(d.storyboards[sb]).toBeUndefined()
    expect(d.scripts[own]).toBeUndefined()
    expect(Object.values(d.scenes).filter((x) => x.script_id === own)).toHaveLength(0)
    expect(scriptEl(canvas, own)).toBeUndefined()
    // Round 2 saw the left-behind script become the main script, its card showing the brief storyboard's shots.
    expect(mainScript(d)).toBeUndefined()
    expect(scriptOfStoryboard(d, mainSb)).toBeUndefined()

    canvas.undoScene('undo')
    await ctrl.sync.nodes(canvas.elements({ includeDeleted: true }))
    const back = services.doc.get()
    expect(back.storyboards[sb]).toBeDefined()
    expect(scriptOfStoryboard(back, sb)?.id).toBe(own)
    expect(scriptText(back, own)).toBe(LINE)
    expect(scriptEl(canvas, own)).toBeTruthy()
  })

  it('a script that has more than the line in it stays', async () => {
    const { services, canvas, ctrl, own, sbEl } = await lineOnCanvas()
    const scene = await addScene(services.doc as never, own)
    await updateDoc(services.doc, (d) => { d.scenes[scene].text = 'A second scene the writer added.' }, 'edit')
    await services.doc.flush()
    const r = ctrl.deleteElements([sbEl.id])!
    expect(r.ids).not.toContain(scriptEl(canvas, own)!.id)
    await ctrl.sync.nodes(canvas.elements({ includeDeleted: true }))
    expect(services.doc.get().scripts[own]).toBeDefined()
    expect(scriptEl(canvas, own)).toBeTruthy()
  })

  it('a line script with no node (typed while the canvas was not mounted) goes with the storyboard too', async () => {
    const { services, canvas, ctrl, sb, own, sbEl } = await lineOnCanvas(false)
    expect(scriptEl(canvas, own)).toBeUndefined()
    ctrl.deleteElements([sbEl.id])
    await ctrl.sync.nodes(canvas.elements({ includeDeleted: true }))
    expect(services.doc.get().storyboards[sb]).toBeUndefined()
    expect(services.doc.get().scripts[own]).toBeUndefined()
    expect(mainScript(services.doc.get())).toBeUndefined()
  })
})
