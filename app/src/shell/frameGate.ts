// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Whether the open document's page has come in (features/doc-open-speed.clan).
//
// While a document opens, its frame is the one request that matters. The shell
// used to fire every side read the moment the frame mounted (links, related,
// Continue in, decisions, upstream, edit mode): 38-43 calls at once on UAT,
// and `related` held the document 1.5 s, so the frame's own page waited behind
// them and the person saw blank paper for 4-8 s. Now the side reads wait for
// the page's load, and the loading sign stays over the frame until then.
//
// Only the first load of each open counts: a reload inside an open document
// (a new version of its page) keeps the gate open and shows no sign. A page
// that never says it loaded is let go after FRAME_SAFETY_MS, so the menus
// still fill in and the sign never stays up for good.
//
// No React and no DOM here: AppHost holds one gate per mounted document view,
// and the tests drive it with a fake clock.

/** How long the shell waits for a page's load before it lets the side reads go and drops the sign. */
export const FRAME_SAFETY_MS = 6000

export interface GateClock {
  set: (fn: () => void, ms: number) => unknown
  clear: (timer: unknown) => void
}

const realClock: GateClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: t => clearTimeout(t as ReturnType<typeof setTimeout>),
}

export class FrameGate {
  private path: string | null = null
  private ready = false
  private timer: unknown = null
  /** A load heard before the shell said which document it is showing (a page that came back very fast). */
  private early: string | null = null
  private readonly subs = new Set<() => void>()
  private readonly clock: GateClock
  private readonly ms: number

  constructor(clock: GateClock = realClock, ms: number = FRAME_SAFETY_MS) {
    this.clock = clock
    this.ms = ms
  }

  /**
   * The document on screen. A new one waits for its page (a document with no
   * page has nothing to wait for); the one already tracked keeps what it had,
   * so a reload inside it, or opening it again, changes nothing.
   */
  track(path: string, hasPage = true): void {
    if (path === this.path) return
    this.stop()
    this.path = path
    this.ready = !hasPage || this.early === path
    this.early = null
    if (!this.ready) this.timer = this.clock.set(() => this.release(path), this.ms)
    this.emit()
  }

  /** The page of `path` loaded (the frame's load event). */
  loaded(path: string): void {
    if (path !== this.path) { this.early = path; return }
    this.release(path)
  }

  /** Whether the side reads of `path` may go (and its loading sign come down). */
  isReady(path: string): boolean {
    return path === this.path && this.ready
  }

  /** The view went away: nothing is tracked, no timer runs. */
  dispose(): void {
    this.stop()
    this.path = null
    this.ready = false
    this.early = null
  }

  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn)
    return () => { this.subs.delete(fn) }
  }

  private release(path: string): void {
    if (path !== this.path || this.ready) return
    this.stop()
    this.ready = true
    this.emit()
  }

  private stop(): void {
    if (this.timer != null) this.clock.clear(this.timer)
    this.timer = null
  }

  private emit(): void {
    for (const fn of [...this.subs]) fn()
  }
}
