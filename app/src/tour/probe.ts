// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Asking where an element is, on the page or inside the tool's frame.
//
// The tool's frame is sandboxed and cross-origin, so the shell cannot look in. It asks, by postMessage
// (docs/contracts/clan-fields.md §7): {clan:tour-find, seq, sel, union, scroll}; the frame answers
// {clan:tour-rect, seq, rect|null} in its own viewport pixels, again on scroll, resize or change, until
// {clan:tour-stop}. This file only ever posts those two. It never reloads the frame, clicks, or navigates.
// A frame that does not answer in 400 ms is treated as not showing it (the step shows its picture).

import type { Rect, Target, TourFind, TourRect, TourStop } from './types'

export const FIND_TIMEOUT_MS = 400

interface WindowLike { postMessage(m: unknown, origin: string): void }
export interface FrameLike { contentWindow: WindowLike | null; getBoundingClientRect(): { left: number; top: number } }

export interface Deps {
  frame(): FrameLike | null
  /** Listens for messages; returns the way to stop. */
  listen(h: (e: { source: unknown; data: unknown }) => void): () => void
  /** The first visible match of each selector in the top page (or all of them boxed, with union). */
  queryPage(sel: readonly string[], union: boolean): Rect | null
  after(ms: number, f: () => void): () => void
  /** Checks the page's targets again every so often. */
  every(ms: number, f: () => void): () => void
}

const same = (a: Rect | null, b: Rect | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

export const boxOf = (rs: readonly Rect[]): Rect | null => {
  if (!rs.length) return null
  const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y))
  const x2 = Math.max(...rs.map(r => r.x + r.w)), y2 = Math.max(...rs.map(r => r.y + r.h))
  return { x, y, w: x2 - x, h: y2 - y }
}

export class Probe {
  private seq = 0
  private stops: (() => void)[] = []
  private posted = false
  private readonly d: Deps
  constructor(d: Deps) { this.d = d }

  /**
   * Follows a target: `on` hears its rect (null when it is not on screen, or the frame did not answer) now and whenever it
   * moves. Returns the way to stop, which also tells the frame to stop.
   */
  watch(target: Target, on: (r: Rect | null) => void): () => void {
    this.stop()
    const seq = ++this.seq
    let last: Rect | null | undefined
    const emit = (r: Rect | null) => { if (last === undefined || !same(last, r)) { last = r; on(r) } }
    if (target.in === 'page') {
      const look = () => emit(this.d.queryPage(target.sel, !!target.union))
      look()
      this.stops.push(this.d.every(250, look))
    } else {
      const frame = this.d.frame()
      const win = frame?.contentWindow
      if (!frame || !win) { emit(null); return () => {} }
      const stopListen = this.d.listen(e => {
        if (e.source !== win) return
        const m = e.data as Partial<TourRect> | null
        if (!m || m.type !== 'clan:tour-rect' || m.seq !== seq) return
        const r = m.rect
        const ok = r && [r.x, r.y, r.w, r.h].every(n => typeof n === 'number' && Number.isFinite(n))
        const o = frame.getBoundingClientRect()
        emit(ok ? { x: r.x + o.left, y: r.y + o.top, w: r.w, h: r.h } : null)
      })
      const find: TourFind = { type: 'clan:tour-find', seq, sel: target.sel, union: !!target.union, scroll: true }
      win.postMessage(find, '*')
      this.posted = true
      this.stops.push(stopListen, this.d.after(FIND_TIMEOUT_MS, () => emit(last === undefined ? null : last)))
    }
    return () => { if (this.seq === seq) this.stop() }
  }

  /** The first answer only (a rect, or null). */
  findRect(target: Target): Promise<Rect | null> {
    return new Promise(resolve => {
      let done = false
      const off = this.watch(target, r => { if (!done) { done = true; resolve(r); queueMicrotask(off) } })
    })
  }

  /** Stops following, and tells the frame to stop answering. */
  stop() {
    for (const s of this.stops.splice(0)) s()
    if (this.posted) {
      this.posted = false
      const stop: TourStop = { type: 'clan:tour-stop' }
      this.d.frame()?.contentWindow?.postMessage(stop, '*')
    }
  }
}

const visible = (el: Element): Rect | null => {
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return null
  if (r.right < 0 || r.bottom < 0 || r.left > window.innerWidth || r.top > window.innerHeight) return null
  const cs = getComputedStyle(el)
  if (cs.visibility === 'hidden' || cs.display === 'none') return null
  return { x: r.left, y: r.top, w: r.width, h: r.height }
}

/** The first visible match of each selector in the top page. A selector that is not valid CSS matches nothing. */
export function queryPage(sel: readonly string[], union: boolean): Rect | null {
  const found: Rect[] = []
  for (const s of sel) {
    let els: Element[] = []
    try { els = Array.from(document.querySelectorAll(s)) } catch { /* a bad selector matches nothing */ }
    for (const el of els) {
      const r = visible(el)
      if (r) { found.push(r); break }
    }
    if (found.length && !union) break
  }
  return union ? boxOf(found) : found[0] ?? null
}

let frameEl: HTMLIFrameElement | null = null

/** The open tool's frame (AppRuntime sets it on every load and clears it on unmount). */
export function setTourFrame(el: HTMLIFrameElement | null) { frameEl = el }

export const probe = new Probe({
  frame: () => frameEl,
  listen: h => {
    const f = (e: MessageEvent) => h({ source: e.source, data: e.data })
    window.addEventListener('message', f)
    return () => window.removeEventListener('message', f)
  },
  queryPage,
  after: (ms, f) => { const t = setTimeout(f, ms); return () => clearTimeout(t) },
  every: (ms, f) => { const t = setInterval(f, ms); return () => clearInterval(t) },
})

export const watch = (target: Target, on: (r: Rect | null) => void) => probe.watch(target, on)
export const findRect = (target: Target) => probe.findRect(target)
export const stop = () => probe.stop()
