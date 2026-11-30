// The node cards with more than one node of a kind (features/canvas-nodes.clan): each card shows its
// own entity, never the project's main one, and an empty node's card draws the chrome's PromptStart
// slot in place of its "No script yet" line (ui-behaviour 3.3 Empty), when the chrome lends one.

import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// Server rendering has no store subscriptions: the hooks read the services' stores as they are.
vi.mock('../../app/context', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../app/context')>()
  return { ...real, useDoc: () => real.useServices().doc.get(), useUi: () => real.useServices().ui.get(), useJobsTick: () => 0 }
})
vi.mock('../../ui/useDownload', () => ({ useProjectName: () => 'Lumen Water · First Light' }))

import { ServicesContext, type Services } from '../../app/context'
import type { ProductionDocument } from '../../contracts/types'
import { initialUi } from '../../doc/ui'
import { mainScript, mainStoryboard } from '../../model/selectors'
import { addScene, snapshotDoc } from '../../test/jobFixtures'
import { CardChromeContext, DEFAULT_CHROME, type CardChrome } from './cardChrome'
import { NodeCard, StoryboardCard, VideoCard } from './cards'
import { newEntity } from './nodes'

function project() {
  const store = snapshotDoc()
  const d = structuredClone(store.get()) as ProductionDocument
  addScene(d, 'Maya runs through the rain to the bus stop.')
  const extra = { script: newEntity(d, 'script'), storyboard: newEntity(d, 'storyboard'), video: newEntity(d, 'video') }
  d.scripts[extra.script.entity.id] = extra.script.entity as never
  d.storyboards[extra.storyboard.entity.id] = extra.storyboard.entity as never
  d.videos[extra.video.entity.id] = extra.video.entity as never
  const services = { doc: { get: () => d, onChange: () => () => {} }, ui: { get: () => initialUi(), subscribe: () => () => {} } } as unknown as Services
  return { d, services, ids: { script: extra.script.entity.id, storyboard: extra.storyboard.entity.id, video: extra.video.entity.id } }
}

const render = (services: Services, chrome: CardChrome, node: ReactNode) =>
  renderToStaticMarkup(createElement(ServicesContext.Provider, { value: services }, createElement(CardChromeContext.Provider, { value: chrome }, node)))

const START: CardChrome = { ...DEFAULT_CHROME, PromptStart: ({ kind, nodeId }) => createElement('div', { 'data-start': `${kind}:${nodeId}` }, `Start ${kind}`) }

describe('node cards, one per node (+ Node; ui-behaviour 3.3)', () => {
  it('shows a landed end card as part of the render, and does not count it as a clip or a missing frame', () => {
    const { d, services } = project()
    const sb = mainStoryboard(d)!
    const video = Object.values(d.videos).find((v) => Object.values(d.links).some((l) => l.role === 'renders' && l.from.id === sb.id && l.to.id === v.id))!
    for (const [i, kind] of (['shot', 'shot', 'end_card'] as const).entries()) {
      const id = `shot_${i}`
      d.shots[id] = { id, v: 1, field_v: {}, storyboard_id: sb.id, rank: `r${i}`, kind, duration_s: 2, camera: { size: 'medium' }, status: 'locked' } as never
    }
    d.renders.render_1 = { id: 'render_1', v: 1, field_v: {}, video_id: video.id, version: 1, asset: 'sha256:render', job_id: 'job_render' } as never
    const storyboard = render(services, DEFAULT_CHROME, createElement(StoryboardCard, { id: sb.id, onOpen: () => {} }))
    const film = render(services, DEFAULT_CHROME, createElement(VideoCard, { id: video.id, onOpen: () => {} }))
    expect(storyboard).toContain('End card · in render v1')
    expect(storyboard).not.toContain('<span class="bl-noframe ">No frame yet</span><figcaption>3 · end card</figcaption>')
    expect(film).toContain('Clips 0 of 2 ready')
    expect(film).toContain('Last ad render: v1')
  })

  it('a second script\'s card shows its own title and words, not the main script\'s', () => {
    const { d, services, ids } = project()
    const main = render(services, DEFAULT_CHROME, createElement(NodeCard, { kind: 'script', id: mainScript(d)!.id, onOpen: () => {} }))
    const second = render(services, DEFAULT_CHROME, createElement(NodeCard, { kind: 'script', id: ids.script, onOpen: () => {} }))
    expect(main).toContain('Maya runs through the rain')
    expect(second).toContain('title="Script · Script 2"')
    expect(second).toContain('<span class="bl-kind">· Script 2</span>')
    expect(second).not.toContain('Maya runs through the rain')
    expect(second).toContain('No script yet')
  })

  it('an empty node draws the chrome\'s PromptStart for its kind and id; a node with work does not', () => {
    const { d, services, ids } = project()
    for (const kind of ['script', 'storyboard', 'video'] as const) {
      const html = render(services, START, createElement(NodeCard, { kind, id: ids[kind], onOpen: () => {} }))
      expect(html).toContain(`data-start="${kind}:${ids[kind]}"`)
    }
    // The main script has words: no start on it.
    expect(render(services, START, createElement(NodeCard, { kind: 'script', id: mainScript(d)!.id, onOpen: () => {} }))).not.toContain('data-start')
    // Without a PromptStart (the default chrome) the empty card keeps its line.
    expect(render(services, DEFAULT_CHROME, createElement(NodeCard, { kind: 'storyboard', id: ids.storyboard, onOpen: () => {} }))).toContain('No shots yet')
  })

  it('a card without an id is the main one (the Excalidraw overlay)', () => {
    const { d, services } = project()
    const html = render(services, DEFAULT_CHROME, createElement(NodeCard, { kind: 'storyboard', onOpen: () => {} }))
    expect(html).toContain(`· ${mainStoryboard(d)!.ratio}</span>`)
    expect(html).toContain("0 shots · ")
  })
})

describe("the script card while the Script agent's draft waits on a question (owner 2026-10-15)", () => {
  const withWrite = (state: 'needs_input' | 'submitted') => {
    const p = project()
    const scriptId = mainScript(p.d)!.id
    const jobId = 'job_01M4ZSCA31MR0N1JYG9XK51K03'
    const q = 'q_01M4ZSCA31MR0N1JYG9XK51K04'
    p.d.jobs[jobId] = { id: jobId, v: 1, field_v: {}, op: 'write', state, node: { kind: 'script', id: scriptId }, purpose: 'write', started_by: 'human:p_x', tenant_id: 't', nonce: 'n_yyyyyyyy', crew: 'skye', parent_ids: [], input_hashes: [], created_at: '2026-10-13T10:00:00Z', ask_id: q } as never
    p.d.asks[q] = { id: q, v: 1, field_v: {}, node: { kind: 'script', id: scriptId }, job_id: jobId, crew: 'skye', state: 'open', answers: [],
      question: { id: q, kind: 'nudge', text: 'Open wide or close?', options: [{ id: 'wide', label: 'Wide', value: 'wide' }, { id: 'close', label: 'Close', value: 'close' }], allow_text: true } }
    return render(p.services, DEFAULT_CHROME, createElement(NodeCard, { kind: 'script', id: scriptId, onOpen: () => {} }))
  }

  it('says it waits for you with the question, not that she is writing', () => {
    const html = withWrite('needs_input')
    expect(html).toContain('Waiting for you: Open wide or close?')
    expect(html).not.toContain('The Script agent is writing a draft')
    expect(withWrite('submitted')).toContain('The Script agent is writing a draft')
  })

  it('carries the amber "Needs your call" tag on its edge while it waits (features/production-new-ui.clan, mock "ask")', () => {
    expect(withWrite('needs_input')).toContain('<span class="paper-tag" role="status">Needs your call</span>')
    expect(withWrite('submitted')).not.toContain('paper-tag')
  })
})
