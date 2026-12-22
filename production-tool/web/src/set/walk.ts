// W A S D: the person moves through the set (features/set-node.clan). The keys move the camera, never an item: forward,
// back, left and right of where it faces, for as long as they are held. The room's Plan and Orbit views and Look
// through each say what a step does; which keys are down, the clock and when to stop are here.
//
// Keys are read by where they are on the keyboard (e.code), not by the letter: Shift pressed or let go in between
// changes the letter, and on an AZERTY keyboard the same four places are Z Q S D.

import { useEffect, useRef } from 'react'
import { textOf } from '../ui/chrome/escapeBack'

/** Each key's way: [right, forward]. */
const WAYS: Partial<Record<string, readonly [number, number]>> = { KeyW: [0, 1], KeyS: [0, -1], KeyA: [-1, 0], KeyD: [1, 0] }
export const isWalkKey = (code: string): boolean => !!WAYS[code]

/** The way the held keys go together, one long: a diagonal is no faster. Null when they cancel out or none is held. */
export function wayOf(held: Iterable<string>): readonly [number, number] | null {
  let r = 0, f = 0
  for (const c of held) { r += WAYS[c]?.[0] ?? 0; f += WAYS[c]?.[1] ?? 0 }
  const l = Math.hypot(r, f)
  return l ? [r / l, f / l] : null
}

export interface WalkSteps {
  /** Move by this much: seconds of walking to the right and forward (a diagonal's are shorter each). */
  step(right: number, forward: number, fast: boolean): void
  /** The walk is over (called once, and only when it moved). */
  end(): void
}
interface Clock { now(): number; frame(fn: () => void): number; cancel(id: number): void }
const pageClock: Clock = { now: () => performance.now(), frame: (fn) => requestAnimationFrame(fn), cancel: (id) => cancelAnimationFrame(id) }

/** The longest one step may be (seconds): a page that stalled does not jump across the site. */
const LONGEST = 0.5

/** The keys held and the loop that moves while they are. Distance is time held, whatever the frame rate: every change
 *  of keys first moves by the time since the last frame. No frame is asked for while nothing moves. */
export class Walker {
  private readonly to: WalkSteps & { blocked?(): boolean }
  private readonly clock: Clock
  private readonly held = new Set<string>()
  private fast = false
  private last = 0
  private raf: number | null = null
  private moved = false

  constructor(to: WalkSteps & { blocked?(): boolean }, clock: Clock = pageClock) { this.to = to; this.clock = clock }

  press(code: string) {
    if (!isWalkKey(code) || this.held.has(code)) return
    this.advance()
    this.held.add(code)
    this.run()
  }
  release(code: string) {
    if (!this.held.has(code)) return
    this.advance()
    this.held.delete(code)
    if (this.held.size) this.run()
    else this.finish()
  }
  shift(fast: boolean) {
    if (fast === this.fast) return
    this.advance()
    this.fast = fast
  }
  /** Let go of every key: the window lost focus, a menu opened, the view changed. */
  stop() {
    if (!this.held.size) return
    this.held.clear()
    this.finish()
  }

  private advance() {
    const t = this.clock.now(), s = Math.min(LONGEST, (t - this.last) / 1000), way = wayOf(this.held)
    this.last = t
    if (!way || s <= 0) return
    this.moved = true
    this.to.step(way[0] * s, way[1] * s, this.fast)
  }
  private run() {
    if (!wayOf(this.held)) this.rest()
    else this.raf ??= this.clock.frame(this.tick)
  }
  private readonly tick = () => {
    this.raf = null
    if (this.to.blocked?.()) { this.stop(); return }
    this.advance()
    this.run()
  }
  private rest() {
    if (this.raf !== null) this.clock.cancel(this.raf)
    this.raf = null
  }
  private finish() {
    this.rest()
    if (!this.moved) return
    this.moved = false
    this.to.end()
  }
}

const OVERLAY = '.float, [role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"], [data-escape-holds]'
/** A menu, popover or dialog open outside the room (ui/chrome/escapeBack.ts overlayOpen, less the room's own parts). */
export const overlayOutside = (room: Element | null) => [...document.querySelectorAll(OVERLAY)].some((x) => x !== room && !room?.contains(x))

/** Walk with W A S D while `on`. `of` is what is being walked in: when it changes, the walk stops. */
export function useWalk(on: boolean, of: unknown, steps: WalkSteps) {
  const latest = useRef(steps)
  useEffect(() => { latest.current = steps })
  useEffect(() => {
    if (!on) return
    const blocked = () => overlayOutside(document.querySelector('[data-set-room]'))
    const walker = new Walker({ step: (r, f, fast) => latest.current.step(r, f, fast), end: () => latest.current.end(), blocked })
    const stop = () => walker.stop()
    const down = (e: KeyboardEvent) => {
      walker.shift(e.shiftKey)
      // with Ctrl, Cmd or Alt a letter is a command (Ctrl+D duplicates), and a Mac says no keyup for it while Cmd is held
      if (e.ctrlKey || e.metaKey || e.altKey) { stop(); return }
      if (!isWalkKey(e.code) || e.defaultPrevented || textOf(e.target) || blocked()) return
      e.preventDefault()   // taken here: the room's own keys leave it
      if (!e.repeat) walker.press(e.code)
    }
    const up = (e: KeyboardEvent) => { walker.shift(e.shiftKey); walker.release(e.code) }
    const focus = (e: FocusEvent) => { if (textOf(e.target)) stop() }
    const hidden = () => { if (document.visibilityState === 'hidden') stop() }
    // before the room's own keys (the capture phase)
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', stop)
    document.addEventListener('focusin', focus)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', stop)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('visibilitychange', hidden)
      stop()
    }
  }, [on, of])
}
