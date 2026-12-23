// @vitest-environment happy-dom
// The Booth on a media node (features/pt-media-inputs.clan part 1; mock pt-media-inputs-v1 03, 04, 04b, 10): an audio file
// asks once whether it has words that matter and never blocks a job; Save words is off until there are words; a read video's
// Read again is off with its reason; the cards say how each read stands.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import { SnapshotStore } from './store'
import { initialUi, type UiState } from './ui'
import { snapshotDoc } from '../test/jobFixtures'
import { MediaBooth } from './MediaBooth'
import { AudioFileCard, VideoFileCard } from '../canvas/nodes/mediaCards'
import type { MediaFile } from '../contracts/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const SHA = (c: string) => `sha256:${c.repeat(64)}` as never
const AUDIO: MediaFile = { id: 'media_01K7A0000000000000000000MA', v: 1, field_v: {}, kind: 'audio', title: 'vo-take', file_name: 'vo-take.mp3', asset: SHA('d'), duration_s: 20.3, levels: [0, 30, 60, 0, 80, 20], read: { state: 'read' } }
const VIDEO: MediaFile = { id: 'media_01K7A0000000000000000000MV', v: 1, field_v: {}, kind: 'video', title: 'run-ref', file_name: 'run-ref.mp4', asset: SHA('e'), duration_s: 12.4, stills: [{ asset: SHA('1'), at_s: 1 }], card: { text: 'A runner at dawn.' }, read: { state: 'read' } }

async function mount(node: ReturnType<typeof createElement>) {
  const doc = snapshotDoc()
  await doc.change((d) => {
    d.media = { [AUDIO.id]: structuredClone(AUDIO), [VIDEO.id]: structuredClone(VIDEO) }
    d.assets[SHA('d')] = { sha256: SHA('d'), kind: 'audio', mime: 'audio/mpeg', origin: 'uploaded' }
    d.assets[SHA('e')] = { sha256: SHA('e'), kind: 'video', mime: 'video/mp4', origin: 'uploaded', w: 1920, h: 1080, bytes: 9_600_000 }
  }, { action: 'create', rationale: 'test', quiet: true })
  const ui = new SnapshotStore<UiState>(initialUi())
  const runner = { subscribe: () => () => {}, getVersion: () => 0, submit: vi.fn() }
  const services = { doc, ui, runner, relay: { upload: vi.fn() } } as unknown as Services
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    root = createRoot(el)
    root.render(createElement(ServicesContext.Provider, { value: services }, node))
  })
  return { el, doc }
}

const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!

describe('the Booth on an audio file', () => {
  it('asks once; "No words: music or sound" answers it and the question leaves', async () => {
    const { el, doc } = await mount(createElement(MediaBooth, { mediaId: AUDIO.id, onClose: () => {}, onDelete: () => {} }))
    expect(el.textContent).toContain('Are there words in it that matter?')
    expect(el.textContent).toContain('without your words it knows only this')
    expect(el.textContent).toContain('sound from')
    await act(async () => { button(el, 'No words: music or sound').click() })
    expect(doc.get().media![AUDIO.id]).toMatchObject({ has_speech: false, asked: true })
    expect(el.textContent).not.toContain('Are there words in it that matter?')
    expect(el.textContent).toContain('Music or sound')
  })

  it('Save words is off until there are words, then keeps them on the file; no job runs', async () => {
    const { el, doc } = await mount(createElement(MediaBooth, { mediaId: AUDIO.id, onClose: () => {}, onDelete: () => {} }))
    await act(async () => { button(el, 'Type the words').click() })
    const save = button(el, 'Save words')
    expect(save.disabled).toBe(true)
    expect(save.title).toBe('Type the words first')
    const box = el.querySelector('textarea')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(box, 'Every morning, the same hill.')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(button(el, 'Save words').disabled).toBe(false)
    await act(async () => { button(el, 'Save words').click() })
    expect(doc.get().media![AUDIO.id]).toMatchObject({ words: { text: 'Every morning, the same hill.' }, has_speech: true, asked: true })
    expect(el.textContent).toContain('Saved · 5 words')
  })
})

describe('the Booth on a video file', () => {
  it('shows what Nell read, and Read again is off with its reason', async () => {
    const { el } = await mount(createElement(MediaBooth, { mediaId: VIDEO.id, onClose: () => {}, onDelete: () => {} }))
    expect(el.textContent).toContain('Knowledge agent · Read it')
    expect(el.textContent).toContain('A runner at dawn.')
    expect(el.textContent).toContain('1920×1080')
    const again = button(el, 'Read again')
    expect(again.disabled).toBe(true)
    expect(again.title).toBe('Already read · the same file reads free')
    expect(el.textContent).toContain('Link it as')
    expect(button(el, 'Link…')).toBeTruthy()
  })
})

describe('the cards', () => {
  it('a read video says how many stills; an audio file with no words says the Producer cannot hear it', async () => {
    const v = await mount(createElement(VideoFileCard, { id: VIDEO.id }))
    expect(v.el.textContent).toContain('Read · 1 still')
    expect(v.el.textContent).toContain('1920×1080')
    expect(v.el.textContent).toContain('Link it to what it should inform, or a shot to move like it')
    act(() => root?.unmount())
    root = null
    const a = await mount(createElement(AudioFileCard, { id: AUDIO.id }))
    expect(a.el.textContent).toContain("No words yet · The Producer can't hear it")
    expect(a.el.textContent).toContain('0:00 / 0:20')
    // Play is off while the file is not here yet, and says why.
    const play = a.el.querySelector<HTMLButtonElement>('button.rp')!
    expect(play.disabled).toBe(true)
    expect(play.title).toBe('Still uploading')
  })
})
