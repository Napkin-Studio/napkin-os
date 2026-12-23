// @vitest-environment happy-dom
// The Layers panel in the Image editor (features/delayering.clan, phase 2d): before a split it is exactly the list it was
// (a snapshot of the editor's Layers section, taken before the panel was shared); after one, the picture's layers follow
// the edit layers front first, Background last and guessed, Frame gone; a row picks its layer, a held click shows it
// alone in the Booth with its crumb back; Set as type waits for a person to confirm the words.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

import { ClanDocumentStore } from '../../../clan-store/src'
import { ServicesContext, ShellContext, type Services } from '../app/context'
import { SnapshotStore, systemUpdate } from '../doc/store'
import { initialAppUi, type AppUi } from '../doc/ui'
import type { ConfigChoice } from '../capabilities'
import { ModelStore } from '../model/store'
import { ProjectIndex } from '../projects/projectIndex'
import type { MakeClan } from '../projects/session'
import { Shell } from '../projects/shell'
import { memoryStorage } from '../projects/storage'
import { MockRelay } from '../relay/mock'
import { addFrame, addShots, MAYA, seedStages, SHA, wasm } from '../test/model'
import type { EditSession } from '../stages/imageEditor/edits'
import type { Frame, ProductionDocument } from '../contracts/types'
import { ImageEditor } from '../stages/ImageEditor'
import { ingestSplit } from './model'
import type { DelayerResult } from './types'
import job from '../../../contracts/examples/job.delayer.json'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const makeClan: MakeClan = (persistence, opts = {}) =>
  new ModelStore(new ClanDocumentStore({ wasm: wasm(), persistence, saveDebounceMs: 0, person: opts.person }), { debounceMs: 1, undo: opts.undo })
const ME = { participantId: MAYA.id, handle: 'maya', team: 'napkin', workspace: MAYA.tenant_id, tenant: { id: MAYA.tenant_id, agency: 'napkin' }, allow: { claude: true, makers: ['runway', 'google', 'ideogram', 'magnific', 'bytedance'] }, quotas: null }

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

async function open(session?: (frameId: string) => EditSession, configChoice: ConfigChoice = 'live', seed?: (d: ProductionDocument, v1: Frame) => Frame) {
  const storage = memoryStorage()
  const index = new ProjectIndex(storage, () => new Date('2026-10-15T10:00:00Z'))
  const app = new SnapshotStore<AppUi>({ ...initialAppUi(), configChoice, providerChoice: 'runway', me: ME }, null)
  const relay = new MockRelay({ renderer: { async render() { return [] } }, delayMs: 2000, persistKey: null })
  const shell = new Shell({ relay, app, index, storage, remoteConfig: null, makeClan, summaryDelayMs: 1 })
  await shell.newProject()
  const services: Services = shell.get().session!.services
  await seedStages(services.doc)
  let ids = { shots: [] as string[], frame: '' }
  await systemUpdate(services.doc, (d) => {
    const shots = addShots(d, 3, { camera: { size: 'insert' } })
    let f = addFrame(d, shots[1], SHA('a'), { pick: true })
    d.assets[SHA('a')] = { ...d.assets[SHA('a')], w: 1080, h: 1350 }
    if (seed) f = seed(d, f)
    ids = { shots: shots.map((s) => s.id), frame: f.id }
  })
  await services.doc.flush()
  if (session) services.ui.update((u) => { u.imageEdits = { [ids.frame]: session(ids.frame) } })
  const el = document.createElement('div')
  document.body.appendChild(el)
  act(() => {
    root = createRoot(el)
    root.render(createElement(ShellContext.Provider, { value: shell },
      createElement(ServicesContext.Provider, { value: services }, createElement(ImageEditor, { target: { kind: 'shot', shotId: ids.shots[1] }, onBack: () => {} }))))
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  return { el, services, ids }
}

const stroke = { t: 'brush' as const, mode: 'add' as const, r: 0.03, soft: 0.2, pts: [{ x: 0.5, y: 0.5 }] }
const painted = (): EditSession => ({ edits: [{ id: 'm1', kind: 'mask', name: 'Mask 1', ops: [stroke] }, { id: 't1', kind: 'text', text: 'Drink the morning.', x: 0.05, y: 0.86, size: 0.06 }], hidden: [], active: 'm1' })
const BEFORE = '<section class="bsec ie-layers" aria-label="Layers"><h4>Layers <span class="r faint">top is front</span></h4><div class="ie-layer  "><button type="button" class="ie-lpick" aria-label="Pick &quot;Drink the morning.&quot;"></button><span class="ie-lthumb ie-lt">T</span><span class="ie-lname"><span>"Drink the morning."</span></span><button type="button" class="ie-eye" aria-label="Hide &quot;Drink the morning.&quot;" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8 C3.5 4.5 12.5 4.5 14.5 8 C12.5 11.5 3.5 11.5 1.5 8 Z" fill="none" stroke="currentColor" stroke-width="1.3"></path><circle cx="8" cy="8" r="2" fill="currentColor"></circle></svg></button></div><div class="ie-layer on " aria-current="true"><span class="ie-lthumb ie-lm"><span></span></span><span class="ie-lname"><span>Mask 1</span></span><span class="pt-mono ie-editing">editing</span><button type="button" class="ie-eye" aria-label="Hide Mask 1" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8 C3.5 4.5 12.5 4.5 14.5 8 C12.5 11.5 3.5 11.5 1.5 8 Z" fill="none" stroke="currentColor" stroke-width="1.3"></path><circle cx="8" cy="8" r="2" fill="currentColor"></circle></svg></button></div><div class="ie-layer  "><button type="button" class="ie-lpick" aria-label="Pick Frame"></button><span class="ie-lthumb"></span><span class="ie-lname"><span>Frame</span><span class="pt-mono ie-lsub">v1 · locked</span></span><span class="ie-lock" role="img" aria-label="Locked"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="2.5" y="6" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.2"></rect><path d="M4.5 6 V4.3 a2.5 2.5 0 0 1 5 0 V6" fill="none" stroke="currentColor" stroke-width="1.2"></path></svg></span><button type="button" class="ie-eye" aria-label="Hide Frame" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8 C3.5 4.5 12.5 4.5 14.5 8 C12.5 11.5 3.5 11.5 1.5 8 Z" fill="none" stroke="currentColor" stroke-width="1.3"></path><circle cx="8" cy="8" r="2" fill="currentColor"></circle></svg></button></div></section>'

const split = (frameId: string): EditSession => {
  let n = 0
  const maps = ingestSplit(job.layers as DelayerResult, { of: { kind: 'frame', id: frameId }, jobId: 'job_01M96F582X6CHMK6N9HQE0GB3Y', newId: (p) => `${p}_01M96F582X6CHMK6N9HQE0G${String(++n).padStart(3, '0')}` })
  return { ...painted(), edits: [...painted().edits, { id: 's1', kind: 'split', jobId: 'job_01M96F582X6CHMK6N9HQE0GB3Y', max: 12, maps, stackId: Object.keys(maps.layer_stacks)[0] }] }
}
const buttons = (el: HTMLElement) => [...el.querySelectorAll('button')]
const byLabel = (el: HTMLElement, label: string) => buttons(el).find((b) => b.getAttribute('aria-label') === label)
const byText = (el: HTMLElement, text: string) => buttons(el).find((b) => b.textContent?.trim() === text)

describe('before a split', () => {
  it('the Layers section is exactly today\'s list (snapshot), with layers off', async () => {
    const { el } = await open(painted)
    expect(el.querySelector('.ie-layers')!.outerHTML).toBe(BEFORE)
  })
  it('and with layers on: nothing changes until a split', async () => {
    const { el } = await open(painted, 'allon')
    expect(el.querySelector('.ie-layers')!.outerHTML).toBe(BEFORE)
    expect(byText(el, 'Layers')).toBeTruthy() // the action is offered
  })
  it('layers off (flags.layers): no Layers action', async () => {
    const { el } = await open(painted)
    expect(byText(el, 'Layers')).toBeUndefined()
  })
})

describe('the Layers action', () => {
  it('says what it does, takes optional words and a cap of 2 to 24, and opens the send tray naming the model, with no price', async () => {
    const { el } = await open(painted, 'allon')
    act(() => byText(el, 'Layers')!.click())
    expect(el.textContent).toContain('Split this picture into layers')
    expect(el.querySelector<HTMLTextAreaElement>('#lyr-words')!.placeholder).toBe('Which parts? e.g. the bottle, the headline, the logo')
    expect(el.querySelector('.lyr-stepper output')!.textContent).toBe('7') // UAT 2026-12-07: Runway bills every layer it returns
    act(() => byLabel(el, 'More layers')!.click())
    expect(el.querySelector('.lyr-stepper output')!.textContent).toBe('8')
    act(() => byText(el, 'Split')!.click())
    const tray = document.querySelector('[role="dialog"]')!
    expect(tray.textContent).toContain('Seedream 5.5 Layers on Runway')
    expect(tray.textContent).toContain('Up to 8 layers')
    expect(tray.textContent).not.toMatch(/\$|credit/i)
  })
})

describe('after a split', () => {
  it('lists the picture\'s layers after the edit layers, front first, Background last and guessed; Frame is gone', async () => {
    const { el } = await open(split, 'allon')
    const edit = [...el.querySelectorAll('.ie-layer .ie-lname > span:first-child')].map((s) => s.textContent)
    expect(edit).toEqual(['"Drink the morning."', 'Mask 1'])
    const rows = [...el.querySelectorAll('.lyr-row')]
    const names = rows.map((r) => r.querySelector('.lyr-nm')!.textContent)
    expect(names.length).toBe((job.layers as DelayerResult).layers.length)
    expect(rows.at(-1)!.querySelector('.lyr-kind')!.textContent).toBe('Background')
    expect(rows.at(-1)!.querySelector('.lyr-guess')!.getAttribute('title')).toBe('Hidden areas are a guess')
    // The text edit is drawn over the layers on Apply: they would no longer match the picture, so they stay behind.
    expect(el.querySelector('.lyr-applyline')!.textContent).toBe('Apply as v2 · the layers stay behind: your edits change the picture over them')
  })
  it('with the split alone (layer rows only), Apply keeps the layers', async () => {
    const { el } = await open((id) => ({ ...split(id), edits: split(id).edits.filter((e) => e.kind === 'split') }), 'allon')
    const n = el.querySelectorAll('.lyr-row').length
    expect(el.querySelector('.lyr-applyline')!.textContent).toBe(`Apply as v2 · keeps ${n} layers`)
  })
  it('a row\'s eye, lock and rename are Edits rows with their undo', async () => {
    const { el, services, ids } = await open(split, 'allon')
    const first = el.querySelector('.lyr-row .lyr-nm')!.textContent!
    act(() => byLabel(el, `Hide ${first}`)!.click())
    const rows = () => [...el.querySelectorAll('.ie-elist li')].map((li) => li.textContent?.replace('↶', '').trim())
    expect(rows().some((r) => r?.endsWith(`Hid ${first}`))).toBe(true)
    expect(byLabel(el, `Show ${first}`)).toBeTruthy()
    act(() => byLabel(el, `Lock ${first}`)!.click())
    expect(byLabel(el, `Unlock ${first}`)).toBeTruthy()
    const edits = () => services.ui.get().imageEdits![ids.frame].edits
    expect(edits().filter((e) => e.kind === 'layer')).toHaveLength(2)
    act(() => byLabel(el, `Undo edit ${edits().length}, Locked ${first}`)!.click())
    expect(byLabel(el, `Lock ${first}`)).toBeTruthy()
  })
  it('a held click on a row shows that layer alone, with its crumb back; Set as type waits for the words to be confirmed', async () => {
    const { el } = await open(split, 'allon')
    const text = [...el.querySelectorAll('.lyr-row')].find((r) => r.querySelector('.lyr-kind')!.textContent === 'Text')!
    const name = text.querySelector('.lyr-nm')!.textContent!
    act(() => byLabel(el, `Pick ${name}`)!.click())
    await act(async () => { await new Promise((r) => setTimeout(r, 320)) })
    expect(el.querySelector('.sp-crumb')!.textContent).toContain(`← Picture›${name}`)
    expect(el.querySelector('.ie-edits')).toBeNull() // the Booth shows the layer alone
    act(() => byText(el, 'Set as type')!.click())
    const set = buttons(el).filter((b) => b.textContent?.trim() === 'Set as type').at(-1)!
    expect(set.disabled).toBe(true)
    act(() => byText(el, 'These are the words')!.click())
    const after = buttons(el).filter((b) => b.textContent?.trim() === 'Set as type').at(-1)!
    expect(after.disabled).toBe(false)
    act(() => after.click())
    act(() => byText(el, '← Picture')!.click())
    expect(el.querySelector('.ie-edits')).not.toBeNull()
    expect([...el.querySelectorAll('.ie-elist li')].some((li) => li.textContent?.includes(`Set as type ${name}`))).toBe(true)
    // The lettering hides, and its words are a text layer now.
    expect(byLabel(el, `Show ${name}`)).toBeTruthy()
    expect(el.querySelectorAll('.ie-text').length).toBe(2)
  })
})

// UAT 2026-12-07: v3, made by Apply after pixel edits on a layered v2, has no stack of its own: it says its layers were left
// behind, and Split again opens the split's send tray, never "keeps 13 layers".
describe('a version whose layers were left behind', () => {
  const leftBehind = (d: ProductionDocument, v1: Frame): Frame => {
    let n = 0
    const maps = ingestSplit(job.layers as DelayerResult, { of: { kind: 'frame', id: v1.id }, jobId: 'job_01M96F582X6CHMK6N9HQE0GB3Y', newId: (p) => `${p}_01M96F582X6CHMK6N9HQE1G${String(++n).padStart(3, '0')}` })
    d.layer_stacks = maps.layer_stacks
    d.stack_layers = maps.stack_layers
    v1.stack_id = Object.keys(maps.layer_stacks)[0]
    const shot = d.shots[v1.shot_id!]
    const v2 = addFrame(d, shot, SHA('b'), { pick: true, parent: v1 })
    v2.kind = 'edited'
    d.assets[SHA('b')] = { ...d.assets[SHA('b')], w: 1080, h: 1350 }
    return v2
  }
  it('says so with Split again, which opens the split tray; no layers are listed or claimed', async () => {
    const { el } = await open(undefined, 'allon', leftBehind)
    const note = el.querySelector('.lyr-left')!
    expect(note.textContent).toBe('Layers were left behind because the picture changed · Split again')
    expect(el.querySelectorAll('.lyr-row')).toHaveLength(0)
    expect(el.textContent).not.toMatch(/keeps \d+ layers/)
    act(() => byText(note as HTMLElement, 'Split again')!.click())
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    const tray = document.querySelector('[role="dialog"]')!
    expect(tray.textContent).toContain('What the Retouch agent will send to split the picture into layers')
    expect(tray.textContent).toContain('v2')
    expect(el.textContent).toContain('Layers were left behind because the picture changed: split v2 again to work in layers.')
  })
  it('a version that kept its layers says nothing of the kind', async () => {
    const { el } = await open(undefined, 'allon', (d, v1) => { const v2 = leftBehind(d, v1); v2.stack_id = v1.stack_id; return v2 })
    expect(el.querySelector('.lyr-left')).toBeNull()
  })
})
