// @vitest-environment happy-dom
// A track's bar on its lane (features/pt-media-inputs.clan part 3; mock 08): placed at its start, as long as it plays,
// named with where it starts and how much plays; its level pill writes once when let go, and waits while a render mixes.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RENDERING_WHY, TrackBar } from './TrackParts'
import type { FilmTrack } from './tracks'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const VO: FilmTrack = { linkId: 'link_1', mediaId: 'media_1', n: 1, title: 'vo-take', fileName: 'vo-take.mp3', sha: 'sha256:d', durationS: 20.3, startS: 0.5, gainDb: -6, levels: [10, 60, 30] }
const PPS = 40

function mount(props: Partial<Parameters<typeof TrackBar>[0]> = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const onLevel = vi.fn()
  const onStart = vi.fn()
  const onPick = vi.fn()
  act(() => root!.render(createElement(TrackBar, {
    t: VO, plan: { link_id: 'link_1', media_id: 'media_1', sha256: 'sha256:d', startS: 0.5, inS: 0, outS: 15.5, gainDb: -6 },
    x: (s: number) => s * PPS, pps: PPS, picked: false, onPick, onLevel, onStart, ...props,
  })))
  return { host, onLevel, onStart, onPick }
}

describe('a track on its lane', () => {
  it('sits at its start, as long as it plays, and says so', () => {
    const { host } = mount()
    const bar = host.querySelector<HTMLElement>('.rm-trk')!
    expect(bar.style.left).toBe(`${0.5 * PPS}px`)
    expect(bar.style.width).toBe(`${15.5 * PPS}px`)
    expect(host.querySelector('.rm-trknm')!.textContent).toBe('vo-take.mp3 · from 0:00.5 · first 15.5 s of 20.3')
    expect(bar.getAttribute('aria-label')).toBe('Track 1, vo-take.mp3, from 0.5 s at −6 dB')
    expect(host.querySelector('.rm-trkdb')!.textContent).toBe('−6 dB')
  })

  it('the level shows as it moves and is written once, when let go', () => {
    const { host, onLevel } = mount()
    const input = host.querySelector<HTMLInputElement>('.rm-lvl input')!
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, '-12')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('.rm-trkdb')!.textContent).toBe('−12 dB')
    expect(onLevel).not.toHaveBeenCalled()
    act(() => { input.dispatchEvent(new Event('pointerup', { bubbles: true })) })
    expect(onLevel).toHaveBeenCalledExactlyOnceWith(-12)
  })

  it('while a render mixes, the level is off and says why', () => {
    const { host } = mount({ disabledWhy: RENDERING_WHY })
    const input = host.querySelector<HTMLInputElement>('.rm-lvl input')!
    expect(input.disabled).toBe(true)
    expect(input.title).toBe('Rendering: wait for it')
  })

  it('a track that starts after the film ends says so, with a way to move it', () => {
    const { host, onPick } = mount({ plan: undefined })
    expect(host.textContent).toContain('vo-take.mp3 starts after the film ends')
    act(() => host.querySelector<HTMLButtonElement>('button')!.click())
    expect(onPick).toHaveBeenCalled()
  })
})
