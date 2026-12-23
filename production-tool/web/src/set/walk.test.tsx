// @vitest-environment happy-dom
// W A S D (walk.ts): how far and which way, whatever the frame rate; every way a key could get stuck; and the keys it
// leaves alone.

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWalk, Walker, wayOf } from './walk'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** A clock moved by hand: frames come `ms` apart. */
function clock() {
  let t = 1000, next: (() => void) | null = null
  return {
    now: () => t, frame: (fn: () => void) => { next = fn; return 1 }, cancel: () => { next = null },
    idle: () => next === null,
    wait(ms: number) { t += ms },
    run(ms: number, by: number) { for (let left = ms; left > 0; left -= by) { t += Math.min(by, left); const f = next; next = null; f?.() } },
  }
}
function walker(c: ReturnType<typeof clock>) {
  const at = { right: 0, forward: 0, ends: 0, blocked: false }
  const w = new Walker({ step: (r, f, fast) => { at.right += r * (fast ? 3 : 1); at.forward += f * (fast ? 3 : 1) }, end: () => { at.ends++ }, blocked: () => at.blocked }, c)
  return { w, at }
}

describe('the walk', () => {
  it('two keys go diagonally at the same speed; opposite keys cancel out', () => {
    expect(Math.hypot(...wayOf(['KeyW', 'KeyD'])!)).toBeCloseTo(1)
    expect(wayOf(['KeyW', 'KeyD'])!.every((v) => v > 0)).toBe(true)
    expect(wayOf(['KeyW', 'KeyS'])).toBeNull()
    expect(wayOf(['KeyW', 'KeyS', 'KeyA'])).toEqual([-1, 0])
  })
  it('goes as far in a second at 10, 60 or 144 frames a second', () => {
    for (const by of [100, 1000 / 60, 1000 / 144]) {
      const c = clock(), { w, at } = walker(c)
      w.press('KeyW'); c.run(1000, by); w.release('KeyW')
      expect(at.forward, `${by} ms`).toBeCloseTo(1)
      expect(at.right).toBe(0)
    }
  })
  it('a tap shorter than a frame still moves, by the time it was held', () => {
    const c = clock(), { w, at } = walker(c)
    w.press('KeyD'); c.wait(8); w.release('KeyD')
    expect(at.right).toBeCloseTo(0.008)
  })
  it('Shift part way through goes faster from then on', () => {
    const c = clock(), { w, at } = walker(c)
    w.press('KeyW'); c.run(500, 10); w.shift(true); c.run(500, 10); w.release('KeyW')
    expect(at.forward).toBeCloseTo(2)
  })
  it('ends once when the last key is let go, and asks for no frame while nothing moves', () => {
    const c = clock(), { w, at } = walker(c)
    expect(c.idle()).toBe(true)
    w.press('KeyW'); w.press('KeyA'); c.run(100, 10); w.release('KeyW')
    expect(at.ends).toBe(0)
    c.run(100, 10); w.release('KeyA')
    expect([at.ends, c.idle()]).toEqual([1, true])
    w.press('KeyW'); w.press('KeyS')
    expect(c.idle()).toBe(true)
    w.stop()
    expect(at.ends).toBe(1)   // it went nowhere: nothing to save
  })
  it('a menu that opens stops it; a stalled page does not jump', () => {
    const c = clock(), { w, at } = walker(c)
    w.press('KeyW'); c.run(60_000, 60_000)
    expect(at.forward).toBeLessThanOrEqual(0.5)
    at.blocked = true; c.run(20, 10)
    expect([at.ends, c.idle()]).toEqual([1, true])
  })
})

describe('the keys', () => {
  let root: Root, host: HTMLDivElement, frames: (() => void)[], now: number
  const step = vi.fn(), end = vi.fn()
  const Page = ({ of }: { of: string }) => { useWalk(true, of, { step, end }); return createElement('input') }
  const show = (of: string) => act(() => root.render(createElement(Page, { of })))
  const frame = () => { now += 16; const f = frames; frames = []; f.forEach((x) => x()) }
  const key = (type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}, on: EventTarget = document.body) => {
    const e = new KeyboardEvent(type, { code, key: code.slice(3).toLowerCase(), bubbles: true, cancelable: true, ...init })
    on.dispatchEvent(e)
    return e
  }
  /** Whether it is still moving. */
  const moving = () => { step.mockClear(); frame(); return step.mock.calls.length > 0 }

  beforeEach(() => {
    vi.clearAllMocks(); frames = []; now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn))
    vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    show('orbit')
  })
  afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('hold to move, let go to stop, with the key taken from the room\'s own keys', () => {
    expect(key('keydown', 'KeyW').defaultPrevented).toBe(true)
    expect(moving()).toBe(true)
    key('keyup', 'KeyW')
    expect(moving()).toBe(false)
    expect(end).toHaveBeenCalledTimes(1)
  })
  it('Shift let go before the letter: the letter\'s case changed, the key still comes up', () => {
    key('keydown', 'KeyW', { key: 'W', shiftKey: true })
    expect(moving()).toBe(true)
    expect(step.mock.calls[0]![2]).toBe(true)
    key('keyup', 'ShiftLeft', { key: 'Shift' })
    key('keyup', 'KeyW', { key: 'w' })
    expect(moving()).toBe(false)
  })
  it('goes by the place on the keyboard: AZERTY\'s Z walks forward', () => {
    key('keydown', 'KeyW', { key: 'z' })
    expect(moving()).toBe(true)
  })
  it('stops when the window loses focus, the tab is hidden, a field takes the focus, a dialog opens, or the view changes', () => {
    const stops: [string, () => void][] = [
      ['blur', () => window.dispatchEvent(new Event('blur'))],
      ['hidden', () => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange')) }],
      ['field', () => host.querySelector('input')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))],
      ['view', () => show('plan')],
      ['dialog', () => { const d = document.createElement('div'); d.setAttribute('role', 'dialog'); document.body.append(d) }],
    ]
    for (const [name, stop] of stops) {
      key('keydown', 'KeyW')
      expect(moving(), name).toBe(true)
      stop()
      expect(moving(), name).toBe(false)
      // the key is still down: its repeats do not start it again
      key('keydown', 'KeyW', { repeat: true })
      expect(moving(), `${name}, repeating`).toBe(false)
      key('keyup', 'KeyW')
    }
    // and with the dialog open it does not start
    expect(key('keydown', 'KeyW').defaultPrevented).toBe(false)
    expect(moving()).toBe(false)
  })
  it('leaves Ctrl+D, Cmd and Alt alone, and one pressed part way stops the walk', () => {
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(key('keydown', 'KeyD', mod).defaultPrevented).toBe(false)
      expect(moving()).toBe(false)
    }
    key('keydown', 'KeyD')
    key('keydown', 'ControlLeft', { key: 'Control', ctrlKey: true })
    expect(moving()).toBe(false)
  })
  it('leaves typing alone', () => {
    expect(key('keydown', 'KeyW', {}, host.querySelector('input')!).defaultPrevented).toBe(false)
    expect(moving()).toBe(false)
  })
  it('stops when it goes away', () => {
    key('keydown', 'KeyW'); frame()
    act(() => root.render(null))
    expect(moving()).toBe(false)
    expect(end).toHaveBeenCalledTimes(1)
  })
})
