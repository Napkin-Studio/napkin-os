// @vitest-environment happy-dom
// The media linked into a shot, in the Shot Booth (features/pt-media-inputs.clan, part 2; mock 06, 09b, 09d): each with its
// window's In and Out and length; a voice longer than the shot says so in red; arrow keys move a handle and save the window
// on the link (one undo step); × unlinks; Play the window waits for the files.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServicesContext, type Services } from '../app/context'
import { SnapshotStore } from '../doc/store'
import { initialUi, type UiState } from '../doc/ui'
import { snapshotDoc } from '../test/jobFixtures'
import { mainStoryboard } from '../model/selectors'
import { ShotMediaInputs } from './ShotMediaInputs'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const SHA = (c: string) => `sha256:${c.repeat(64)}` as never
const SHOT = 'shot_01K7A00000000000000000SH01'

async function mount() {
  const doc = snapshotDoc()
  await doc.change((d) => {
    const sb = mainStoryboard(d)!
    d.shots[SHOT] = { id: SHOT, v: 1, field_v: {}, storyboard_id: sb.id, rank: 'a0', kind: 'shot', duration_s: 6, action: 'Feet on the wet road.', camera: { size: 'medium', angle: 'eye_level', movement: 'tracking' } } as never
    d.assets[SHA('e')] = { sha256: SHA('e'), kind: 'video', mime: 'video/mp4', origin: 'uploaded' }
    d.assets[SHA('d')] = { sha256: SHA('d'), kind: 'audio', mime: 'audio/mpeg', origin: 'uploaded' }
    d.media = {
      media_01K7A0000000000000000000MV: { id: 'media_01K7A0000000000000000000MV', v: 1, field_v: {}, kind: 'video', title: 'run-ref', file_name: 'run-ref.mp4', asset: SHA('e'), duration_s: 12.4, read: { state: 'read' } },
      media_01K7A0000000000000000000MA: { id: 'media_01K7A0000000000000000000MA', v: 1, field_v: {}, kind: 'audio', title: 'vo-take', file_name: 'vo-take.mp3', asset: SHA('d'), duration_s: 20.3, words: { text: 'Every morning, the same hill.' }, read: { state: 'read' } },
    }
    d.links.link_01K7A00000000000000000MV01 = { id: 'link_01K7A00000000000000000MV01', v: 1, field_v: {}, from: { kind: 'media', id: 'media_01K7A0000000000000000000MV' }, to: { kind: 'shot', id: SHOT }, role: 'motion', window: { in_s: 2, out_s: 7 } }
    d.links.link_01K7A00000000000000000MA01 = { id: 'link_01K7A00000000000000000MA01', v: 1, field_v: {}, from: { kind: 'media', id: 'media_01K7A0000000000000000000MA' }, to: { kind: 'shot', id: SHOT }, role: 'voice', window: { in_s: 3.1, out_s: 10.3 } }
  }, { action: 'create', rationale: 'test', quiet: true })
  const ui = new SnapshotStore<UiState>(initialUi())
  const services = { doc, ui, runner: { subscribe: () => () => {}, getVersion: () => 0, submit: vi.fn() }, relay: {}, remoteConfig: null } as unknown as Services
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    root = createRoot(el)
    root.render(createElement(ServicesContext.Provider, { value: services }, createElement(ShotMediaInputs, { shotId: SHOT })))
  })
  return { el, doc }
}

describe('the media linked into a shot', () => {
  it('shows each window; a voice longer than the shot says what to change', async () => {
    const { el } = await mount()
    const cards = [...el.querySelectorAll('.smi-card')]
    expect(cards).toHaveLength(2)
    const motion = cards.find((c) => c.textContent?.includes('run-ref.mp4'))!
    expect(motion.textContent).toContain('In 2.0 s')
    expect(motion.textContent).toContain('5.0 s of 12.4 s')
    expect(motion.textContent).toContain('Out 7.0 s')
    const voice = cards.find((c) => c.textContent?.includes('vo-take.mp3'))!
    expect(voice.classList.contains('bad')).toBe(true)
    expect(voice.textContent).toContain('The voice is 7.2 s; the shot is 6 s. Trim the voice or make the shot longer.')
    expect(voice.textContent).toContain('“Every morning, the same hill.”')
    const play = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Play the window')!
    expect(play.disabled).toBe(true)
    expect(play.title).toBe('Still uploading')
  })

  it('an arrow on a handle saves the window on the link; × unlinks', async () => {
    const { el, doc } = await mount()
    const out = el.querySelector<HTMLElement>('[aria-label="vo-take.mp3: out"]')!
    await act(async () => { out.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(doc.get().links.link_01K7A00000000000000000MA01.window).toEqual({ in_s: 3.1, out_s: 10.2 })
    const x = el.querySelector<HTMLButtonElement>('[aria-label="Unlink run-ref.mp4 from this shot"]')!
    await act(async () => { x.click() })
    expect(doc.get().links.link_01K7A00000000000000000MV01).toBeUndefined()
  })
})
