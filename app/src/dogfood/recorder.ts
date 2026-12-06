// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The dogfood build's recorder (napkin-web NAPKIN_DOGFOOD=1;
// features/dogfood-telemetry.clan).
//
// The server says whether this build records (`/api/session` → dogfood) and
// whether this person has acknowledged it (consented). Until they have, nothing
// is taken. After, every click and screen in the shell, every click inside an
// app frame (a listener the shell adds to the frame's page, which posts
// `clan:interaction`), and every thumbs-up or -down is queued here and sent in
// batches to /api/dogfood/events. What people send (prompts, saves, uploads)
// the server records itself, at the request. Off — production, the desktop,
// the browser-only build — none of this runs.

import { sessionReply } from '../host/session'

/** Who to write to about the record (the notice says so). */
export const CONTACT = 'hello@napkin.ie'

export interface DogfoodState {
  /** This build records. */
  on: boolean
  /** This person has acknowledged it. */
  consented: boolean
}

export interface ShellEvent {
  kind: string
  name: string
  doc?: string | null
  app?: string | null
  data?: Record<string, unknown>
  at?: string
}

/** Where the person is: the screen, and the document and app open in it. */
export interface Screen {
  screen: string
  doc?: string | null
  app?: string | null
}

type Send = (events: ShellEvent[], leaving: boolean) => void

/** Batches events; sends every `every` ms, at `max` events, and when the page is left. */
export class Recorder {
  private queue: ShellEvent[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly send: Send
  private readonly max: number
  private readonly every: number
  constructor(send: Send, max = 50, every = 5000) {
    this.send = send
    this.max = max
    this.every = every
  }

  push(e: ShellEvent) {
    this.queue.push(e)
    if (this.queue.length >= this.max) this.flush(false)
    else this.timer ??= setTimeout(() => this.flush(false), this.every)
  }

  flush(leaving: boolean) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.queue.length) return
    const batch = this.queue
    this.queue = []
    this.send(batch, leaving)
  }

  get pending(): number { return this.queue.length }
}

/** To the server: fetch with keepalive, or a beacon as the page goes. Never awaited. */
function post(events: ShellEvent[], leaving: boolean) {
  const body = JSON.stringify({ events })
  if (leaving && typeof navigator !== 'undefined' && navigator.sendBeacon) {
    navigator.sendBeacon('/api/dogfood/events', new Blob([body], { type: 'application/json' }))
    return
  }
  fetch('/api/dogfood/events', {
    method: 'POST', credentials: 'same-origin', keepalive: true,
    headers: { 'Content-Type': 'application/json' }, body,
  }).catch(() => { /* recording never gets in the way */ })
}

// ── the shared state ────────────────────────────────────────────────────────

let state: DogfoodState = { on: false, consented: false }
let screen: Screen = { screen: 'home' }
const listeners = new Set<() => void>()
let recorder = new Recorder(post)

export function dogfoodState(): DogfoodState { return state }

export function subscribe(f: () => void): () => void {
  listeners.add(f)
  return () => { listeners.delete(f) }
}

function setState(next: DogfoodState) {
  state = next
  listeners.forEach(f => f())
}

/** Whether events are being taken: a recording build, and this person has agreed. */
export function recording(): boolean { return state.on && state.consented }

/** Queue one event, with the screen it happened on. Dropped unless recording. */
export function record(kind: string, name: string, data?: Record<string, unknown>, where: Screen = screen) {
  if (!recording()) return
  recorder.push({ kind, name, doc: where.doc ?? null, app: where.app ?? null, data: { screen: where.screen, ...data }, at: new Date().toISOString() })
}

/** The person moved: record it, and remember it for what follows. */
export function setScreen(next: Screen) {
  if (next.screen === screen.screen && next.doc === screen.doc && next.app === screen.app) return
  screen = next
  record('nav', next.screen, {}, next)
}

export function currentScreen(): Screen { return screen }

/**
 * A thumbs-up or -down on a screen or an agent's result, recorded the moment
 * it is chosen: most people never write the note (features/dogfood-log-quality.clan).
 */
export function feedback(on: string, thumb: 'up' | 'down', extra?: Record<string, unknown>) {
  record('feedback', on, { thumb, ...extra })
  recorder.flush(false)
}

/** The note someone added to the thumb they chose on `on`. */
export function feedbackNote(on: string, thumb: 'up' | 'down', note: string, extra?: Record<string, unknown>) {
  const text = note.trim()
  if (!text) return
  record('feedback-note', on, { thumb, note: text, ...extra })
  recorder.flush(false)
}

/**
 * The note line a thumb opens, by its placeholder; null when it opens none. On
 * an agent's result only 👎 asks (the mock's state 5: "What was off?").
 */
export function noteFor(noteOn: 'any' | 'down', thumb: 'up' | 'down' | null): string | null {
  if (!thumb) return null
  if (noteOn === 'down') return thumb === 'down' ? 'What was off? (optional)' : null
  return 'Anything to add? (optional)'
}

/**
 * Feedback by pointing at it (pointer.ts; features/feedback-point.clan): what
 * was picked as `name`, the note and its context as `data`; sent at once.
 */
export function feedbackPoint(name: string, data: Record<string, unknown>) {
  record('feedback-point', name.slice(0, 160), data)
  recorder.flush(false)
}

/** Ask the server whether this build records; on the desktop and offline it does not. */
export async function loadDogfood(): Promise<DogfoodState> {
  try {
    // The page's one /api/session answer (host/session.ts).
    const r = await sessionReply()
    if (r.ok && typeof r.body === 'object' && r.body !== null) {
      const s = r.body as { dogfood?: unknown; consented?: unknown }
      setState({ on: s.dogfood === true, consented: s.consented === true })
      if (recording()) startCapture()
    }
  } catch { /* no server: nothing records */ }
  return state
}

/** The person has read the notice: tell the server, then start. */
export async function acknowledge(): Promise<boolean> {
  try {
    const r = await fetch('/api/dogfood/consent', { method: 'POST', credentials: 'same-origin' })
    if (!r.ok) return false
  } catch { return false }
  setState({ ...state, consented: true })
  startCapture()
  record('nav', screen.screen)
  return true
}

// ── capture in the shell ────────────────────────────────────────────────────

/**
 * A name for what was clicked that stays the same from day to day: the
 * control's data-dogfood, aria-label or title; else its text, a part per child
 * element (' · '), with dates and times taken out. A click on no control is
 * 'background', never the page's text. A name is at most 80 characters.
 *
 * Self-contained on purpose: src/shell/bridge/frameCapture.js carries the same
 * function into app frames, so the shell and the frames name things by one rule.
 */
export function nameOf(el: Element | null): string {
  const CONTROLS = '[data-dogfood],button,a,[role="button"],[role="menuitem"],[role="tab"],input,select,textarea,summary,label'
  const WHEN = /\b(?:today|yesterday|tomorrow)\b(?:,?\s*(?:at\s*)?\d{1,2}:\d{2})?|\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+\d{4})?\b|\b\d+\s+(?:minute|hour|day|week|month)s?\s+ago\b|\bjust now\b/gi
  // the text of each element is its own part; text beside it, another
  function parts(node: Node, out: string[]) {
    let run = ''
    for (let i = 0; i < node.childNodes.length; i++) {
      const c = node.childNodes[i]
      if (c.nodeType === 3) run += c.textContent || ''
      else if (c.nodeType === 1) { out.push(run); run = ''; parts(c, out) }
    }
    out.push(run)
  }
  if (!el || !el.closest) return 'page'
  const target = el.closest(CONTROLS)
  if (!target) return 'background'
  let label = target.getAttribute('data-dogfood') || target.getAttribute('aria-label') || target.getAttribute('title') || ''
  if (!label) {
    const out: string[] = []
    parts(target, out)
    label = out
      .map(p => p.replace(WHEN, '').replace(/\s+/g, ' ').replace(/^[\s,·–→↗-]+|[\s,·–→↗-]+$/g, ''))
      .filter(Boolean)
      .join(' · ')
  }
  return target.tagName.toLowerCase() + ': ' + (label.slice(0, 80) || '(no label)')
}

let capturing = false
function startCapture() {
  if (capturing || typeof document === 'undefined') return
  capturing = true
  // a click the page makes itself (the download link) is not the person's
  document.addEventListener('click', e => {
    if (!e.isTrusted) return
    record('click', nameOf(e.target instanceof Element ? e.target : null), { in: 'shell' })
  }, { capture: true, passive: true })
  document.addEventListener('submit', e => {
    if (!e.isTrusted) return
    record('submit', nameOf(e.target instanceof Element ? e.target : null), { in: 'shell' })
  }, { capture: true, passive: true })
  const leave = () => recorder.flush(true)
  window.addEventListener('pagehide', leave)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave() })
}

// ── capture inside app frames ───────────────────────────────────────────────
//
// The frame's own listener is src/shell/bridge/frameCapture.js, which carries
// a copy of `nameOf`; napkin-host puts it in an app's page when the frame's
// options ask for capture (AppRuntime: the build records and the person has
// agreed). tests/dogfood.test.tsx holds the two copies to the same answers.

/** For tests: set the state and the transport directly. */
export function __test(next: DogfoodState, send?: Send) {
  setState(next)
  if (send) recorder = new Recorder(send)
}
