// @vitest-environment happy-dom
// Make it for me (features/pt-producer.clan, mock producer-v1): the Film card's button in each state, and the Producer's
// box (Pressed, Making, Stopped, Done, minimised). The real store and UI state; the run's state is written as the run
// writes it.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ServicesContext, ShellContext, type Services } from '../app/context'
import { ScriptCard, StoryboardCard, VideoCard } from '../canvas/nodes/cards'
import { CardChromeContext, DEFAULT_CHROME } from '../canvas/nodes/cardChrome'
import { CONFIGS } from '../contracts/load'
import type { Config, ProductionDocument } from '../contracts/types'
import { SnapshotStore, systemUpdate } from '../doc/store'
import { initialUi, type ProducerRun, type UiState } from '../doc/ui'
import { newId } from '../lib/ulid'
import { mainStoryboard, mainVideo, shotsOf } from '../model/selectors'
import { addScene, addShots, planned, snapshotDoc } from '../test/jobFixtures'
import { ProducerBox } from './ProducerBox'
import { UpdateBox } from './UpdateBox'
import { ProducerMaking } from '../stages/Character'
import { boxColumn, BOX_COLUMN_PX } from '../canvas/chrome/boxColumn'
import { modelChoicesFor, autoOffered, startModelName } from '../capabilities'
import { producerCanvas, type ProducerCanvas } from '../jobs/producerCanvas'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const withFlag = (on: boolean): Config => ({ ...CONFIGS.live, flags: { ...CONFIGS.live.flags, producer: on } })

async function mount(opts: { flag?: boolean; linked?: boolean; run?: (d: ProductionDocument) => ProducerRun; project?: string; seed?: (d: ProductionDocument) => void } = {}) {
  const doc = snapshotDoc()
  if (opts.linked !== false) await systemUpdate(doc, (d) => { addScene(d, 'Maeve pours the tea.') })
  if (opts.seed) await systemUpdate(doc, opts.seed)
  const ui = new SnapshotStore<UiState>({ ...initialUi(), configChoice: 'remote' })
  if (opts.run) {
    const r = opts.run(doc.get())
    ui.update((u) => { u.producer = r })
  }
  const runner = { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }
  const services = { doc, ui, runner, project: { id: 'p1' }, remoteConfig: withFlag(opts.flag !== false), relay: {} } as unknown as Services
  const el = document.createElement('div')
  document.body.appendChild(el)
  const videoId = mainVideo(doc.get())!.id
  const shell = { index: { get: () => ({ name: opts.project ?? 'Stay a while' }), subscribe: () => () => {} } }
  const render = () => act(() => {
    root ??= createRoot(el)
    root.render(createElement(ShellContext.Provider, { value: shell as never },
      createElement(ServicesContext.Provider, { value: services },
        createElement('div', null, createElement(VideoCard, { id: videoId, onOpen: () => {} }), createElement(StoryboardCard, { onOpen: () => {} }), createElement(ProducerBox), createElement(UpdateBox)))))
  })
  render()
  return { doc, ui, el, videoId, render, card: () => el.querySelector('.bl-card')!, sbCard: () => el.querySelectorAll('.bl-card')[1]!, box: () => el.querySelector('.producerbox') }
}

const run = (d: ProductionDocument, extra: Partial<ProducerRun> = {}): ProducerRun => ({
  id: 'producer_1', videoId: mainVideo(d)!.id, startedAt: '', stage: 'script', made: { boards: {} }, reused: [], items: [], ...extra,
})

const button = (el: Element, words: RegExp) => [...el.querySelectorAll('button')].find((b) => words.test(b.textContent ?? '')) as HTMLButtonElement | undefined

describe('the Film card: Make it for me', () => {
  it('is not there with the flag off (absent is off)', async () => {
    const m = await mount({ flag: false })
    expect(button(m.card(), /Make it for me/)).toBeUndefined()
  })

  it('with nothing linked, it is off and says what to link', async () => {
    const m = await mount({ linked: false })
    const b = button(m.card(), /Make it for me/)!
    expect(b.disabled).toBe(true)
    expect(b.textContent).toContain('Pro')
    expect(m.card().textContent).toContain('Link a brief, a script or pictures into the Film first.')
  })

  it('ready: pressing it opens the box on the steps, and the card waits for Go', async () => {
    const m = await mount()
    const revealed: unknown[] = []
    const off = producerCanvas.register({ revealClear: (end: unknown, px: number) => void revealed.push([end, px]) } as unknown as ProducerCanvas)
    const b = button(m.card(), /Make it for me/)!
    expect(b.disabled).toBe(false)
    expect(b.className).toContain('primary')
    act(() => b.click())
    off()
    // The Film moves clear of the box that docks bottom right.
    expect(revealed).toEqual([[{ kind: 'video', id: m.videoId }, 410]])
    m.render()
    expect(m.ui.get().producer).toMatchObject({ reviewing: true, videoId: m.videoId })
    expect(button(m.card(), /Make it for me/)!.disabled).toBe(true)
    expect(m.card().textContent).toContain('Waiting for you: check what it will do, then Go.')
    // The box: the Film by its name, the five steps, no counts, no prices; Cancel and Go.
    const box = m.box()!
    expect(box.querySelector('.row .faint')?.textContent).toBe('Stay a while')
    expect([...box.querySelectorAll('.pb-step b')].map((x) => x.textContent)).toEqual(['Write the script', 'Plan the shots', 'Make the cast and sets', 'Draw every frame', 'Check every picture'])
    expect(box.textContent).toContain('Stops before clips. How many characters, places and frames shows here once the shots are planned.')
    expect(box.textContent).not.toMatch(/\$|cost|price/i)
    expect(button(box, /^Cancel$/)).toBeDefined()
    expect(button(box, /^Go$/)).toBeDefined()
  })

  it('making: the card says what the Producer is doing; the box shows the steps and Stop', async () => {
    const m = await mount({ run: (d) => { mainStoryboard(d)!.title = 'Stay a while'; return run(d, { stage: 'cast' }) } })
    expect(m.card().textContent).toContain('The Producer is making the cast and sets')
    expect(button(m.card(), /Make it for me/)).toBeUndefined()
    const box = m.box()!
    expect([...box.querySelectorAll('.pb-step')].map((x) => x.className.split(' ')[1])).toEqual(['done', 'done', 'now', 'wait', 'now'])
    // The storyboard by its own short name ("on the Stay a while storyboard", mock producer-v1); a long or default one says
    // "on the storyboard".
    expect(box.textContent).toContain('on the Stay a while storyboard.')
    expect(button(box, /^Stop$/)).toBeDefined()
  })

  it('drawing frames: "drawing frame 2 of 3" on the card and in the box', async () => {
    const m = await mount({
      run: (d) => {
        addShots(d, [planned('One.'), planned('Two.'), planned('Three.')])
        const shots = shotsOf(d)
        const done = newId('job')
        const now = newId('job')
        d.jobs[done] = { id: done, v: 1, field_v: {}, op: 'frame', state: 'completed', node: { kind: 'shot', id: shots[0].id }, started_by: 'human:p', tenant_id: 't', nonce: 'n', crew: 'fin', parent_ids: [], input_hashes: [], created_at: '' } as never
        d.jobs[now] = { ...d.jobs[done], id: now, state: 'running', node: { kind: 'shot', id: shots[1].id } } as never
        return run(d, {
          stage: 'frames', storyboardId: mainStoryboard(d)!.id, planJob: 'x',
          items: shots.map((s, i) => ({ id: `frame:${s.id}`, kind: 'frame' as const, shotId: s.id, expect: '', tries: i === 0 ? [{ job: done, verdict: 'pass' as const }] : i === 1 ? [{ job: now }] : [] })),
        })
      },
    })
    expect(m.card().textContent).toContain('The Producer is drawing frame 2 of 3')
    expect(m.box()!.querySelector('.row .faint')?.textContent).toBe('frame 2 of 3')
    expect(m.box()!.textContent).toContain('1 of 3 drawn. Now: frame 2.')
  })

  it('stopped: Carry on on the card, Close and Carry on in the box, and why', async () => {
    const m = await mount({ run: (d) => run(d, { stage: 'cast', stopped: { reason: '@harbour_wide: Your agency has reached its spending limit for now.' } }) })
    expect(button(m.card(), /Carry on making it/)).toBeDefined()
    expect(m.card().textContent).toContain('spending limit')
    const box = m.box()!
    expect(box.textContent).toContain('Everything made so far stays on the canvas.')
    expect(box.textContent).toContain('Stopped: @harbour_wide')
    expect(button(box, /^Close$/)).toBeDefined()
    expect(button(box, /^Carry on$/)).toBeDefined()
  })

  it('done: the report, a card for each flagged picture with Show me, and Continue to clips', async () => {
    const m = await mount({
      run: (d) => {
        addShots(d, [planned('Maeve and Biscuit on the cliff path.')])
        const shot = shotsOf(d)[0]
        const a = newId('job')
        const b = newId('job')
        const base = { v: 1, field_v: {}, op: 'frame', state: 'completed', node: { kind: 'shot', id: shot.id }, started_by: 'human:p', tenant_id: 't', nonce: 'n', crew: 'fin', parent_ids: [], input_hashes: [], created_at: '' }
        d.jobs[a] = { ...base, id: a } as never
        d.jobs[b] = { ...base, id: b } as never
        return run(d, {
          stage: 'done', storyboardId: mainStoryboard(d)!.id, planJob: 'x', cast: { people: 0, places: 0 },
          items: [{ id: `frame:${shot.id}`, kind: 'frame', shotId: shot.id, expect: '', tries: [
            { job: a, verdict: 'fix', problems: ['@biscuit is in it twice.'] }, { job: b, verdict: 'fix', problems: ['@biscuit is in it twice.'] },
          ] }],
        })
      },
    })
    const box = m.box()!
    expect([...box.querySelectorAll('.pb-report dt')].map((x) => x.textContent)).toEqual(['Made', 'Used yours', 'Checked'])
    expect(box.textContent).toContain('1 picture: 0 right first time, 1 flagged')
    expect(box.querySelector('.pb-stopline')?.textContent).toBe('Nothing is filmed yet. Continue to clips shows each shot with its frame and the model for it before anything is made.')
    expect(box.querySelector('.pb-flag')?.textContent).toContain('Frame 1 needs you. "@biscuit is in it twice." Made again once with that note and still wrong.')
    expect(button(box, /Show me/)).toBeDefined()
    expect(button(box, /Continue to clips/)!.disabled).toBe(false)
    expect(button(m.card(), /Continue to clips/)).toBeDefined()
    expect(m.card().textContent).toContain('1 picture flagged for you to check.')
  })

  it('after the box closes, the Film card offers "See the last run", which reopens its report', async () => {
    const m = await mount()
    act(() => m.ui.update((u) => { u.producerLast = run(m.doc.get(), { stage: 'done', storyboardId: mainStoryboard(m.doc.get())!.id, planJob: 'x' }) }))
    m.render()
    const see = button(m.card(), /See the last run/)!
    expect(button(m.card(), /Make it for me/)).toBeDefined()
    act(() => see.click())
    m.render()
    expect(m.ui.get().producer?.stage).toBe('done')
    expect(m.box()?.querySelector('.pb-report')).not.toBeNull()
  })

  it('a flagged frame is outlined with CHECK on its storyboard', async () => {
    const m = await mount({
      run: (d) => {
        addShots(d, [planned('One.'), planned('Two.')])
        const shot = shotsOf(d)[1]
        const base = { v: 1, field_v: {}, op: 'frame', state: 'completed', node: { kind: 'shot', id: shot.id }, started_by: 'human:p', tenant_id: 't', nonce: 'n', crew: 'fin', parent_ids: [], input_hashes: [], created_at: '' }
        const a = newId('job')
        const b = newId('job')
        d.jobs[a] = { ...base, id: a } as never
        d.jobs[b] = { ...base, id: b } as never
        return run(d, { stage: 'done', storyboardId: mainStoryboard(d)!.id, planJob: 'x', items: [{ id: `frame:${shot.id}`, kind: 'frame', shotId: shot.id, expect: '', tries: [{ job: a, verdict: 'fix' }, { job: b, verdict: 'fix' }] }] })
      },
    })
    const sbEl = document.createElement('div')
    document.body.appendChild(sbEl)
    const services = { doc: m.doc, ui: m.ui, runner: { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }, project: { id: 'p1' }, remoteConfig: null, relay: {} } as unknown as Services
    const shell = { index: { get: () => ({ name: 'Stay a while' }), subscribe: () => () => {} } }
    const r2 = createRoot(sbEl)
    act(() => r2.render(createElement(ShellContext.Provider, { value: shell as never }, createElement(ServicesContext.Provider, { value: services },
      createElement(StoryboardCard, { onOpen: () => {} })))))
    const tiles = [...sbEl.querySelectorAll('.bl-frame')]
    expect(tiles.map((t) => t.classList.contains('flag'))).toEqual([false, true])
    expect(tiles[1].querySelector('.bl-flagdot')?.textContent).toBe('Check')
    act(() => r2.unmount())
  })

  it('a frame\'s question is asked in the box, whole, and the run says it waits for you (UAT 2026-12-21 R54)', async () => {
    const m = await mount({
      run: (d) => {
        addShots(d, [planned('One.'), planned('Two.')])
        const shots = shotsOf(d)
        const asking = newId('job')
        const q = 'q_01MAD1TZD19F0V646RKK7QSPV1'
        d.jobs[asking] = { id: asking, v: 1, field_v: {}, op: 'frame', state: 'needs_input', node: { kind: 'shot', id: shots[1].id }, started_by: 'human:p', tenant_id: 't', nonce: 'n', crew: 'wren', parent_ids: [], input_hashes: [], created_at: '', ask_id: q } as never
        d.asks[q] = { id: q, v: 1, field_v: {}, node: { kind: 'shot', id: shots[1].id }, job_id: asking, crew: 'wren', state: 'open', answers: [],
          question: { id: q, kind: 'choice', text: 'No people at all, or only no crowd?', options: [{ id: 'none', label: 'No people at all', value: 'none' }, { id: 'only_two', label: 'Only the two of them', value: 'only_two' }], allow_text: true } } as never
        return run(d, {
          stage: 'frames', storyboardId: mainStoryboard(d)!.id, planJob: 'x',
          items: shots.map((s, i) => ({ id: `frame:${s.id}`, kind: 'frame' as const, shotId: s.id, expect: '', tries: i === 1 ? [{ job: asking }] : [] })),
        })
      },
    })
    const box = m.box()!
    expect(box.querySelector('.row .faint')?.textContent).toBe('waiting for you: the Camera agent asks about frame 2')
    const asked = box.querySelector('.pb-ask')!
    expect(asked.textContent).toContain('No people at all, or only no crowd?')
    expect(button(asked, /Only the two of them/)).toBeTruthy()
    expect(m.card().textContent).toContain('Waiting for you: the Camera agent asks about frame 2.')
  })

  it('says "Needs your call" only when the Director agent asks: a film with only a line linked does not', async () => {
    const doc = snapshotDoc()
    const v2 = newId('video')
    const v3 = newId('video')
    await systemUpdate(doc, (d) => {
      for (const v of [v2, v3]) d.videos[v] = { ...structuredClone(mainVideo(d)!), id: v, title: 'Film' }
      const t = newId('text')
      d.texts ??= {}
      d.texts[t] = { id: t, v: 1, field_v: {}, node: 'el_line', words: "Kilbeg Tea, 'Stay a while'." }
      const l = newId('link')
      d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'text', id: t }, to: { kind: 'video', id: v2 }, role: 'note' }
    })
    const ui = new SnapshotStore<UiState>(initialUi())
    const services = { doc, ui, runner: { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }, project: { id: 'p1' }, remoteConfig: null, relay: {} } as unknown as Services
    const chrome = { ...DEFAULT_CHROME, PromptStart: () => createElement('div', { className: 'start' }) }
    const shell = { index: { get: () => ({ name: 'Stay a while' }), subscribe: () => () => {} } }
    const tagOf = (id: string) => {
      const el = document.createElement('div')
      document.body.appendChild(el)
      const r = createRoot(el)
      act(() => r.render(createElement(ShellContext.Provider, { value: shell as never }, createElement(ServicesContext.Provider, { value: services },
        createElement(CardChromeContext.Provider, { value: chrome }, createElement(VideoCard, { id, onOpen: () => {} }))))))
      const tag = el.querySelector('.paper-tag')?.textContent ?? null
      act(() => r.unmount())
      return tag
    }
    expect(tagOf(v3)).toBe('Needs your call')
    expect(tagOf(v2)).toBeNull()
    // While the Producer holds a Film (round 3: the tag flashed right after Carry on), it asks nothing.
    act(() => ui.update((u) => { u.producer = run(doc.get(), { videoId: v3, stage: 'script' }) }))
    expect(tagOf(v3)).toBeNull()
    act(() => ui.update((u) => { u.producer = run(doc.get(), { videoId: v3, stage: 'script', stopped: {} }) }))
    expect(tagOf(v3)).toBeNull()
  })

  it('before Go, the box names the film by its short name, never the long project title (round 3)', async () => {
    const m = await mount({
      project: 'Harbour Tea - Stay a while (Producer live test 3)',
      seed: (d) => {
        const t = newId('text')
        d.texts ??= {}
        d.texts[t] = { id: t, v: 1, field_v: {}, node: 'el_line', words: "Harbour Tea, 'Stay a while'. A 20-second film." }
        const l = newId('link')
        d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'text', id: t }, to: { kind: 'video', id: mainVideo(d)!.id }, role: 'note' }
      },
      run: (d) => run(d, { reviewing: true }),
    })
    expect(m.box()!.querySelector('.row .faint')?.textContent).toBe('Stay a while')
  })

  it('counts a clip as ready once its take has landed, in the cut or not (round 3: "Clips 0 of 4 ready" with clip 1 there)', async () => {
    const m = await mount({
      seed: (d) => {
        addShots(d, [planned('One.'), planned('Two.')])
        const shot = shotsOf(d)[0]
        const g = newId('gen')
        d.generations[g] = { id: g, v: 1, field_v: {}, kind: 'clip', shot_ids: [shot.id], state: 'ready', created_at: '', by: 'human:p' } as never
      },
    })
    expect(m.card().textContent).toContain('Clips 1 of 2 ready')
  })

  it('the box says what it is making in words: "making the lighthouse interior", never a raw handle', async () => {
    const m = await mount({
      run: (d) => {
        const j = newId('job')
        d.jobs[j] = { id: j, v: 1, field_v: {}, op: 'generate', state: 'running', started_by: 'human:p', tenant_id: 't', nonce: 'n', crew: 'fin', parent_ids: [], input_hashes: [], created_at: '' } as never
        return run(d, { stage: 'cast', items: [{ id: 'ref:interior:wide', kind: 'reference', key: 'interior', variant: 'wide', role: 'location', of: 'Lighthouse, West Coast of Ireland (interior)', expect: '', tries: [{ job: j }] }] })
      },
    })
    expect(m.box()!.querySelector('.row .faint')?.textContent).toBe('making the lighthouse interior')
    expect(m.card().textContent).toContain('The Producer is making the lighthouse interior')
    expect(m.el.textContent).not.toMatch(/@interior/)
  })

  it('minimises to a pill and opens again', async () => {
    const m = await mount({ run: (d) => run(d, { reviewing: true }) })
    act(() => button(m.box()!, /^–$/)!.click())
    const pill = m.el.querySelector('.producer-pill')!
    expect(pill.textContent).toContain('Make it for me')
    expect(pill.textContent).toContain('waiting for you')
    act(() => (pill as HTMLButtonElement).click())
    expect(m.box()).not.toBeNull()
  })
})

describe('canvas v2 (owner 2026-12-11)', () => {
  it('"Made for you" sits inside the node head, never on its edge', async () => {
    const m = await mount({ seed: (d) => { addShots(d, [planned('One.')]) } })
    act(() => m.ui.update((u) => { u.madeForYou = [mainStoryboard(m.doc.get())!.id] }))
    m.render()
    const sb = m.sbCard()
    expect(sb.querySelector('.bl-cardhead .bl-made')?.textContent).toBe('Made for you')
    expect(sb.querySelector('.paper-tag')).toBeNull()
  })

  it('the box open keeps its column clear of the work; minimised, it takes none', async () => {
    const m = await mount({ run: (d) => run(d, { reviewing: true }) })
    expect(boxColumn.get()).toBe(BOX_COLUMN_PX)
    act(() => button(m.box()!, /^–$/)!.click())
    expect(boxColumn.get()).toBe(0)
    act(() => (m.el.querySelector('.producer-pill') as HTMLButtonElement).click())
    expect(boxColumn.get()).toBe(BOX_COLUMN_PX)
    act(() => m.ui.update((u) => { u.producer = undefined }))
    m.render()
    expect(boxColumn.get()).toBe(0)
  })

  it('a picture being made reads as being made: what it is and "making"; queued, says so', async () => {
    const m = await mount()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const services = { doc: m.doc, ui: m.ui, runner: { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }, project: { id: 'p1' }, relay: {} } as unknown as Services
    const r = createRoot(host)
    const item = { id: 'ref:maeve:side', kind: 'reference' as const, key: 'maeve', variant: 'side', view: 'side' as const, role: 'character' as const, of: 'Maeve', expect: '', tries: [] }
    const show = (state: string) => act(() => r.render(createElement(ServicesContext.Provider, { value: services },
      createElement(ProducerMaking, { item, state, since: new Date(Date.now() - 13_000).toISOString(), rect: { x: 0, y: 0, w: 69, h: 86 } }))))
    show('submitted')
    expect(host.querySelector('.pt-making')?.textContent).toMatch(/^Side viewmaking · 0:1[34]$/)
    expect(host.querySelector('.pm-ring')).not.toBeNull()
    show('queued')
    expect(host.querySelector('.pt-making.queued')?.textContent).toBe('Side viewin the queue')
    act(() => r.unmount())
  })

  it('while the Producer works on a storyboard, a frame not drawn yet says when it comes', async () => {
    const m = await mount({ seed: (d) => { addShots(d, [planned('One.'), planned('Two.')]) }, run: (d) => run(d, { stage: 'cast', storyboardId: mainStoryboard(d)!.id }) })
    expect([...m.sbCard().querySelectorAll('.bl-noframe')].map((x) => x.textContent)).toEqual(['After the cast', 'After the cast'])
  })

  it('the Film card shows how far the run is: its line, a bar and what comes next', async () => {
    const m = await mount({ run: (d) => run(d, { stage: 'plan' }) })
    expect(m.card().querySelector('.film-pro-bar [style]')).not.toBeNull()
    expect(m.card().querySelector('.film-pro-bar')?.getAttribute('aria-valuenow')).toBe('10')
    expect(m.card().textContent).toContain('Planning the shots from the script.')
  })
})

describe('the Update box before an update (canvas v2)', () => {
  it('shows each shot with its frame, its words and the model it starts on; Film all N or Ask me at each clip', async () => {
    const m = await mount({
      seed: (d) => {
        addShots(d, [planned('Soft gold light over a calm sea and a white lighthouse.', 3), planned('Maeve pours two mugs of tea.', 4)])
        const shots = shotsOf(d)
        for (const sh of shots) {
          const f = newId('frame')
          const sha = `sha256:${sh.id.slice(-6).padEnd(64, 'a').toLowerCase().replace(/[^0-9a-f]/g, 'a')}`
          d.frames[f] = { id: f, v: 1, field_v: {}, shot_id: sh.id, asset: sha, created_at: '', by: 'human:p' } as never
          d.shots[sh.id].pick = { current: f }
        }
      },
    })
    act(() => m.ui.update((u) => {
      u.following = { id: 'f1', startedAt: '', ad: true, clipShots: shotsOf(m.doc.get()).map((s) => s.id), framesDone: [], clipsDone: [], adDone: false, steer: true, reviewing: true } as never
    }))
    m.render()
    const box = m.el.querySelector('.ub-planbox')!
    expect(box.querySelector('.row b')?.textContent).toBe('Make the clips')
    const rows = [...box.querySelectorAll('.ub-plan li')]
    expect(rows).toHaveLength(2)
    expect(rows[0].className).toBe('next')
    expect(rows[0].querySelector('.ub-t')?.textContent).toMatch(/^Clip 1.* · 3 s$/)
    expect(rows[0].querySelector('.ub-w')?.textContent).toBe('Soft gold light over a calm sea and a white lighthouse.')
    // The model each starts on, as the real model picker names it.
    const config = withFlag(true)
    // Never a bare "Auto" (live round 4): Dex picks when it is sent, and the routed first model is its fallback.
    const first = modelChoicesFor('clip', config)[0].label
    const want = autoOffered('clip', config) ? `Auto · Dex picks, else ${first}` : first
    expect(startModelName('clip', config)).toBe(want)
    expect(want).not.toBe('Auto')
    // The box reads the person's effective config (here the mock provider): Auto, and its fallback, named.
    expect(rows[0].querySelector('.ub-m')?.textContent).toMatch(/^First · Auto · Dex picks, else \S+/)
    expect(rows[1].querySelector('.ub-m')?.textContent).toMatch(/^Then · Auto · Dex picks, else \S+/)
    // A model the run sends is named as the picker names it.
    const pick = modelChoicesFor('clip', config).at(-1)!
    expect(startModelName('clip', config, { provider: pick.provider, model: pick.model })).toBe(pick.label)
    expect(box.textContent).not.toMatch(/Not made yet|your words and model for each/)
    expect(box.querySelector('.ub-foot')?.textContent).toBe('Then the ad is cut from the clips.')
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['–', 'Cancel', 'Ask me at each clip', 'Film all 2'])
    expect(button(box, /^Film all 2$/)!.className).toContain('primary')
    // The Film card says where the person is waited for.
    expect(m.card().textContent).toContain('Waiting for you in the box.')
  })
})

describe('a narrow Storyboard card (canvas v2)', () => {
  it('shows four tiles a row at the new 480 width, six on an old wide card', async () => {
    const m = await mount({ seed: (d) => { addShots(d, [planned('1.'), planned('2.'), planned('3.'), planned('4.'), planned('5.')]) } })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const services = { doc: m.doc, ui: m.ui, runner: { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }, project: { id: 'p1' }, remoteConfig: null, relay: {} } as unknown as Services
    const shell = { index: { get: () => ({ name: 'Stay a while' }), subscribe: () => () => {} } }
    const r = createRoot(host)
    const show = (width?: number) => act(() => r.render(createElement(ShellContext.Provider, { value: shell as never }, createElement(ServicesContext.Provider, { value: services },
      createElement(StoryboardCard, { onOpen: () => {}, width })))))
    show(480)
    const strip = () => host.querySelector('.bl-strip') as HTMLElement
    expect(strip().style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))')
    // Five shots in four tiles: three and "+2".
    expect(strip().querySelectorAll('.bl-frame')).toHaveLength(4)
    expect(strip().querySelector('.bl-more')?.textContent).toContain('+2')
    show(720)
    expect(strip().style.gridTemplateColumns).toBe('')
    expect(strip().querySelectorAll('.bl-frame')).toHaveLength(5)
    act(() => r.unmount())
  })
})

describe('live round 4 fixes on the canvas (2026-12-11)', () => {
  it('a Film in Pro mode keeps inside its node: the card fills it, it never grows over what is below', async () => {
    const m = await mount()
    const card = m.card() as HTMLElement
    expect(card.style.height).toBe('100%')
  })

  it('a Script the Producer wrote says so: Made for you, and its name, lines and source', async () => {
    const m = await mount({
      run: (d) => {
        const t = newId('text')
        d.texts ??= {}
        d.texts[t] = { id: t, v: 1, field_v: {}, node: 'el_line', words: "Harbour Tea, 'Stay a while'." }
        const l = newId('link')
        d.links[l] = { id: l, v: 1, field_v: {}, from: { kind: 'text', id: t }, to: { kind: 'video', id: mainVideo(d)!.id }, role: 'note' }
        const sc = Object.keys(d.scripts)[0]
        d.scripts[sc].title = 'Stay a while'
        return run(d, { stage: 'done', scriptId: sc, lines: 9, made: { script: true, boards: {} } })
      },
    })
    act(() => m.ui.update((u) => { u.madeForYou = [m.ui.get().producer!.scriptId!] }))
    const host = document.createElement('div')
    document.body.appendChild(host)
    const services = { doc: m.doc, ui: m.ui, runner: { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }, project: { id: 'p1' }, remoteConfig: null, relay: {} } as unknown as Services
    const shell = { index: { get: () => ({ name: 'Harbour Tea' }), subscribe: () => () => {} } }
    const r = createRoot(host)
    act(() => r.render(createElement(ShellContext.Provider, { value: shell as never }, createElement(ServicesContext.Provider, { value: services },
      createElement(ScriptCard, { onOpen: () => {} })))))
    expect(host.querySelector('.bl-cardhead .bl-made')?.textContent).toBe('Made for you')
    expect(host.querySelector('.bl-sum')?.textContent).toBe('Stay a while · 9 lines, kept from your line')
    act(() => r.unmount())
  })

  it('a picture being made shows its clock at any size', async () => {
    const m = await mount()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const services = { doc: m.doc, ui: m.ui, runner: { subscribe: () => () => {}, getVersion: () => 0, liveInfo: () => undefined }, project: { id: 'p1' }, relay: {} } as unknown as Services
    const r = createRoot(host)
    const item = { id: 'ref:nora:side', kind: 'reference' as const, key: 'nora', variant: 'side', view: 'side' as const, role: 'character' as const, of: 'Nora', expect: '', tries: [] }
    act(() => r.render(createElement(ServicesContext.Provider, { value: services },
      createElement(ProducerMaking, { item, state: 'submitted', since: new Date(Date.now() - 13_000).toISOString(), rect: { x: 0, y: 0, w: 52, h: 65 } }))))
    expect(host.querySelector('.pt-making')?.textContent).toMatch(/making · 0:1[34]$/)
    act(() => r.unmount())
  })

  it('the Update box compacts more than three rows so they fit, and scrolls the rest in view', async () => {
    const m = await mount({ seed: (d) => { addShots(d, [planned('1.'), planned('2.'), planned('3.'), planned('4.'), planned('5.')]) } })
    act(() => m.ui.update((u) => {
      u.following = { id: 'f1', startedAt: '', ad: false, clipShots: shotsOf(m.doc.get()).map((s) => s.id), framesDone: [], clipsDone: [], adDone: false, steer: true, reviewing: true } as never
    }))
    m.render()
    expect(m.el.querySelector('.ub-plan')?.className).toBe('ub-plan compact')
    expect(m.el.querySelectorAll('.ub-plan li')).toHaveLength(5)
  })

  it('the report says what is filmed when it is reopened after a clip', async () => {
    const m = await mount({
      run: (d) => {
        addShots(d, [planned('One.'), planned('Two.')])
        const g = newId('gen')
        d.generations[g] = { id: g, v: 1, field_v: {}, kind: 'clip', shot_ids: [shotsOf(d)[0].id], state: 'ready', created_at: '', by: 'human:p' } as never
        return run(d, { stage: 'done', storyboardId: mainStoryboard(d)!.id, planJob: 'x' })
      },
    })
    expect(m.box()!.querySelector('.pb-stopline')?.textContent).toBe('1 of 2 clips filmed. Continue to clips shows the rest with their frames and models before anything is made.')
  })
})

describe('live round 5 on the Film card (2026-12-11)', () => {
  it('never says "checked" for a picture no check ran on', async () => {
    const m = await mount({
      run: (d) => {
        addShots(d, [planned('One.')])
        const shot = shotsOf(d)[0]
        const a = newId('job')
        d.jobs[a] = { id: a, v: 1, field_v: {}, op: 'frame', state: 'completed', node: { kind: 'shot', id: shot.id }, started_by: 'human:p', tenant_id: 't', nonce: 'n', crew: 'fin', parent_ids: [], input_hashes: [], created_at: '' } as never
        return run(d, { stage: 'done', storyboardId: mainStoryboard(d)!.id, planJob: 'x', items: [{ id: `frame:${shot.id}`, kind: 'frame', shotId: shot.id, expect: '', tries: [{ job: a, verdict: 'unverifiable' }] }] })
      },
    })
    act(() => m.ui.update((u) => { u.producerLast = u.producer; u.producer = undefined }))
    act(() => m.ui.update((u) => { u.producer = u.producerLast; u.producerLast = undefined }))
    m.render()
    expect(m.card().textContent).toContain('1 not checked.')
    expect(m.card().textContent).not.toContain('Every picture is made and checked.')
  })
})
