// @vitest-environment happy-dom
// The same controls on every step (features/pt-step-controls.clan, phase 2; mock pt-step-controls-v1): the Storyboard and
// Film cards' foot with flags.stepControls (Claude decides kept on the node; on, one step button that opens the step's
// box and makes nothing until Go; off, today's direct press; held while a run works), and the box before Go (the switch,
// the counts with no prices, the steps, and Make it for me's end point, Make the film too ticked). The real store and UI
// state; a run's state is written as the run writes it.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ServicesContext, ShellContext, type Services } from '../app/context'
import { StoryboardCard, VideoCard } from '../canvas/nodes/cards'
import { CONFIGS } from '../contracts/load'
import type { Config, ProductionDocument } from '../contracts/types'
import { SnapshotStore, systemUpdate } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { mainStoryboard, mainVideo } from '../model/selectors'
import { addScene, addShots, snapshotDoc } from '../test/jobFixtures'
import { ProducerBox } from './ProducerBox'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const flags = (steps: boolean): Config => ({ ...CONFIGS.live, flags: { ...CONFIGS.live.flags, producer: true, stepControls: steps } })

async function mount(opts: { steps?: boolean; shots?: number; seed?: (d: ProductionDocument) => void; sbId?: string } = {}) {
  const doc = snapshotDoc()
  await systemUpdate(doc, (d) => {
    addScene(d, 'Soft gold light over the sea.\nMaeve pours the tea.')
    if (opts.shots) addShots(d, Array.from({ length: opts.shots }, (_, i) => ({ kind: 'shot' as const, duration_s: 5, camera: { size: 'medium' as const }, action: `Shot ${i + 1}: Maeve pours the tea.`, refs: [] })))
    opts.seed?.(d)
  })
  const ui = new SnapshotStore<UiState>({ ...initialUi(), configChoice: 'remote' })
  const runner = { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }
  const services = { doc, ui, runner, project: { id: 'p1' }, remoteConfig: flags(opts.steps !== false), relay: {} } as unknown as Services
  const el = document.createElement('div')
  document.body.appendChild(el)
  const shell = { index: { get: () => ({ name: 'Stay a while' }), subscribe: () => () => {} } }
  const render = () => act(() => {
    root ??= createRoot(el)
    root.render(createElement(ShellContext.Provider, { value: shell as never },
      createElement(ServicesContext.Provider, { value: services },
        createElement('div', null, createElement(StoryboardCard, { ...(opts.sbId ? { id: opts.sbId } : {}), onOpen: () => {} }), createElement(VideoCard, { id: mainVideo(doc.get())!.id, onOpen: () => {} }), createElement(ProducerBox)))))
  })
  render()
  const cards = () => el.querySelectorAll('.bl-card')
  return { doc, ui, el, render, sb: () => cards()[0]!, film: () => cards()[1]!, box: () => el.querySelector('.producerbox') }
}

const button = (el: Element, words: RegExp) => [...el.querySelectorAll('button')].find((b) => words.test(b.textContent ?? '')) as HTMLButtonElement | undefined
const sw = (el: Element) => el.querySelector<HTMLButtonElement>('.step-foot button[role="switch"]')!

describe('the step foot on the cards', () => {
  it('is not there with the flag off', async () => {
    const m = await mount({ steps: false })
    expect(m.el.querySelector('.step-foot')).toBeNull()
  })

  it('Storyboard, Producer decides on (the default): one button, Make the storyboard, and the Shots picker says the Producer', async () => {
    const m = await mount()
    expect(sw(m.sb()).getAttribute('aria-checked')).toBe('true')
    expect(m.sb().textContent).toContain('How many shots, and the references it needs')
    expect(button(m.sb(), /^Make the storyboard$/)!.disabled).toBe(false)
    expect(button(m.sb(), /^Plan shots$/)).toBeUndefined()
    expect(m.sb().querySelector<HTMLButtonElement>('.sb-shots')!.disabled).toBe(true)
    expect(m.sb().textContent).toContain('Nothing is made until Go')
  })

  it('pressed, the box opens with the switch, the counts (no prices) and the steps; nothing is made until Go; the card waits', async () => {
    const m = await mount()
    await act(async () => { button(m.sb(), /^Make the storyboard$/)!.click() })
    const box = m.box()!
    expect(box.textContent).toContain('Make the storyboard')
    expect(box.querySelector('button[role="switch"]')!.getAttribute('aria-checked')).toBe('true')
    expect([...box.querySelectorAll('.pb-tile b')].map((b) => b.textContent)).toEqual(['Producer', 'After the plan', '1 a shot', '1 a picture'])
    expect(box.textContent).not.toMatch(/\$|cost|price/i)
    expect(box.textContent).toContain('Stops after the frames.')
    expect(button(box, /^Go$/)!.disabled).toBe(false)
    expect(Object.keys(m.doc.get().jobs ?? {})).toHaveLength(0)
    expect(m.sb().textContent).toContain('Waiting for you: check what it will make, then Go')
    expect(sw(m.sb()).disabled).toBe(true)
    expect(sw(m.sb()).title).toBe('Held while the step runs')
    // The Film waits for the storyboard step.
    expect(button(m.film(), /^Make clips$/)!.disabled).toBe(true)
    expect(m.film().textContent).toContain('Waits for the storyboard step')
  })

  it('turned off in the box, the box closes and the storyboard\'s switch is off: the direct Plan shots is back', async () => {
    const m = await mount()
    await act(async () => { button(m.sb(), /^Make the storyboard$/)!.click() })
    await act(async () => { m.box()!.querySelector<HTMLButtonElement>('button[role="switch"]')!.click() })
    expect(m.box()).toBeNull()
    expect(mainStoryboard(m.doc.get())!.claude_decides).toBe(false)
    expect(button(m.sb(), /^Plan shots$/)).toBeDefined()
    expect(m.sb().textContent).toContain('Off: only what you set and link')
  })

  it('Storyboard off: Plan shots with the count in words, and off with the reason when the count cannot fit', async () => {
    const m = await mount({ seed: (d) => { const sb = Object.values(d.storyboards)[0]; sb.claude_decides = false; sb.shot_count = 4; sb.target_s = 15 } })
    expect(button(m.sb(), /^Plan shots$/)!.disabled).toBe(false)
    expect(m.sb().textContent).toContain('4 shots in 15 s · no new references')
    await systemUpdate(m.doc, (d) => { const sb = Object.values(d.storyboards)[0]; sb.shot_count = 8; sb.target_s = 6; for (const s of Object.values(d.scripts)) s.target_s = 6 })
    m.render()
    const plan = button(m.sb(), /^Plan shots$/)!
    expect(plan.disabled).toBe(true)
    expect(plan.title).toBe('8 shots in 6 s is under a second each: make it 8 s, or 6 shots.')
  })

  it('Film, Producer decides on: Make clips opens the clips box (each clip, the Producer picks the model, Ask me at each clip unticked)', async () => {
    const m = await mount({ shots: 3 })
    expect(m.film().textContent).toContain('Makes what each clip needs')
    await act(async () => { button(m.film(), /^Make clips$/)!.click() })
    const box = m.box()!
    expect(box.textContent).toContain('Make the clips')
    expect(box.querySelectorAll('.pb-clip')).toHaveLength(3)
    expect(box.textContent).toContain('The Producer picks the model')
    expect(box.querySelector<HTMLInputElement>('.pb-ask input')!.checked).toBe(false)
    expect(box.textContent).toContain('Then the ad is cut from the clips.')
  })

  it('Make it for me: the steps chained, Make the film too ticked, Stop at the frames the opt-out, the clips counted before Go', async () => {
    const m = await mount()
    await act(async () => { button(m.film(), /Make it for me/)!.click() })
    const box = () => m.box()!
    const choices = () => [...box().querySelectorAll<HTMLLabelElement>('.pb-choice')]
    expect(choices().map((c) => [c.textContent?.slice(0, 18), c.querySelector('input')!.checked])).toEqual([['Make the film tooC', true], ['Stop at the frames', false]])
    expect([...box().querySelectorAll('.pb-tile span')].map((s) => s.textContent)).toContain('clips')
    await act(async () => { choices()[1].querySelector('input')!.click() })
    expect(m.ui.get().producer?.stopAt).toBe('frames')
    expect([...box().querySelectorAll('.pb-tile span')].map((s) => s.textContent)).not.toContain('clips')
    // The storyboard is held for the whole run.
    expect(sw(m.sb()).title).toBe('On for the whole run')
  })

  it('while the clips stage asks at each clip, the run\'s box steps aside for the update box (live check 2026-12-12)', async () => {
    const m = await mount({ shots: 2 })
    await act(async () => { button(m.film(), /^Make clips$/)!.click() })
    expect(m.box()).not.toBeNull()
    act(() => m.ui.update((u) => {
      u.producer = { ...u.producer!, reviewing: undefined, stage: 'clips', followId: 'follow_1', askEachClip: true }
      u.following = { id: 'follow_1', startedAt: '', ad: true, clipShots: [], framesDone: [], clipsDone: [], adDone: false, steer: true }
    }))
    m.render()
    expect(m.box()).toBeNull()
  })

  it('a storyboard added with + Node and no script: one set of controls, no canvas prompt Plan shots beside the foot', async () => {
    const id = 'storyboard_01K7A0000000000000000000ZZ'
    const m = await mount({ sbId: id, seed: (d) => { d.storyboards[id] = { id, v: 1, field_v: {}, title: 'Storyboard 2', ratio: '16:9', target_s: 15 } } })
    expect(m.sb().textContent).toContain('link a script into this storyboard')
    expect([...m.sb().querySelectorAll('button')].filter((b) => /^Plan shots$/.test(b.textContent ?? ''))).toHaveLength(0)
    expect(button(m.sb(), /^Make the storyboard$/)!.disabled).toBe(true)
    expect(m.sb().textContent).toContain('Write the script first')
  })
})
