// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What an app asks the OS bar to show (features/app-bar-actions.clan).
//
// An app runs in a sandboxed frame, so it cannot draw in the shell's bar, and
// a second bar of its own under it is two bars. Instead the app sends the
// whole list it wants, `clan:bar {v: 1, items}`, whenever it changes and again
// when the shell asks (`clan:bar?`, on every frame load). The shell draws the
// list and sends `clan:bar-action {id}` when a button is pressed; the
// app does what its own button did. A full list is idempotent, so a repeated
// or lost message cannot leave the bar wrong, and a kind the shell does not
// know is left out, so a new kind can be added later without breaking anything.
//
// The `tab` kind is gone (owner removal of top tabs, features/new-ui-shell.clan):
// an app keeps its steps in its own page, and a tab sent by an older app is
// dropped like any unknown kind. `status` is the document's state as the app
// words it ("Draft", "Ready to lock"); the OS bar's slot shows it in its pill.
//
// The OS frame (features/os-bar-portals.clan, docs/os-frame/BUILD-PLAN.md §4)
// adds two kinds and no longer draws app buttons in the bar: an `export` is a
// way to save the document as a file and goes into Share ▾ (the `primary` one
// is "Download PDF", the `client` one fills "Send the client copy"); an
// `action` is something to do to the document and goes into ⋯, under its
// `group`. A `button` from an older app still works: it is shown in ⋯.

export type BarTone = 'ok' | 'warn' | null

export type BarItem =
  /** Something to do. Pressing it only tells the app; the app acts. */
  | { kind: 'button'; id: string; label: string; primary: boolean; disabled: boolean; title: string; menu?: BarMenuItem[]
      /** Pressing it changes it in place (a confirm step: "Draft it again" -> "Click again to redraft"): a menu that holds it
       *  stays open, so the new words are seen and the second press lands (acceptance run A7). */
      stays?: boolean }
  /** A read-only fact: "0 errors · 2 to supply". */
  | { kind: 'chip'; label: string; tone: BarTone; title: string }
  /** The document's state in the app's words, for the slot's pill. At most one. */
  | { kind: 'status'; label: string; tone: BarTone; locked: boolean }
  /** What Continue in says first, when the document is not ready to go on ("Not brief-ready yet: …"). At most one. */
  | { kind: 'gate'; label: string; tone: BarTone }
  /** Where the document is before there is one to act on (the mock's bar per step): `ask` (the prompt:
   *  the name alone) or `working` (the crew at work: the name and a status chip, "Working · step 1/4").
   *  At most one; none means the document itself, with every action. */
  | { kind: 'mode'; mode: 'ask' | 'working'; label: string }
  /** Whether the page itself is running its agents. `working: false` is believed over the host's last-heard
   *  run record, which keeps saying "running" for up to ten minutes after a job ended unseen. At most one. */
  | { kind: 'run'; working: boolean }
  /** A way to save it as a file, for Share ▾. Pressing it tells the app, as a button does. */
  | { kind: 'export'; id: string; label: string; title: string; primary: boolean; client: boolean; disabled: boolean }
  /** Something to do to the document, for ⋯, under its group ("Redo"). `stays` keeps ⋯ open for a confirm step. */
  | { kind: 'action'; id: string; label: string; title: string; group: string; disabled: boolean; stays?: boolean }
  /** Something the app brought in changed (Deck Maker's agency look): a row in Portals' Made from, "<label> changed",
   *  `title` under it, and `action` its button (pressing it tells the app, as a button does). `done`: what the app
   *  says once it was pressed ("Asked: the next build takes it."), in place of the button
   *  (features/portals-update-feedback.clan). */
  | { kind: 'portal'; id: string; label: string; title: string; action: string; done: string }

export type BarStatus = Extract<BarItem, { kind: 'status' }>

/** One choice in a button's menu ("Save · PDF ▾" › HTML file): pressing it tells the app its id, as a button does. */
export interface BarMenuItem { id: string; label: string; title: string }

/** What one bar takes. The rest of an app's list is dropped, in order. */
export const BAR_LIMITS = { button: 10, chip: 4, status: 1, gate: 1, mode: 1, export: 8, action: 8, portal: 3, label: 28, gateLabel: 200, id: 64, title: 140, menu: 6 } as const

/** The buttons drawn in the bar itself; any more go into More. */
export const BAR_BUTTONS_SHOWN = 2

function text(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

/**
 * The items an app asked for, as the bar will take them: text only (never
 * markup), a string id each (unique), a label of at most 28 characters, at
 * most 10 buttons, 4 chips and 1 status. An item the bar would
 * refuse is left out with a word in the console for the app's author, not
 * allowed to break the rest.
 */
export function barFrom(message: unknown): BarItem[] {
  const m = message as { v?: unknown; items?: unknown } | null
  if (!m || m.v !== 1 || !Array.isArray(m.items)) return []
  const out: BarItem[] = []
  const count = { button: 0, chip: 0, status: 0, gate: 0, mode: 0, export: 0, action: 0, portal: 0 }
  const ids = new Set<string>()
  for (const raw of m.items) {
    const it = (raw ?? {}) as Record<string, unknown>
    const kind = it.kind
    if (kind !== 'button' && kind !== 'chip' && kind !== 'status' && kind !== 'gate' && kind !== 'mode' && kind !== 'run' && kind !== 'export' && kind !== 'action' && kind !== 'portal') continue // a kind from the future, or a retired tab
    if (kind === 'run') {
      if (typeof it.working === 'boolean' && !out.some(o => o.kind === 'run')) out.push({ kind, working: it.working })
      continue
    }
    if (kind === 'mode') {
      if ((it.mode === 'ask' || it.mode === 'working') && count.mode < BAR_LIMITS.mode) {
        out.push({ kind, mode: it.mode, label: text(it.label, BAR_LIMITS.label) })
        count.mode++
      }
      continue
    }
    const label = text(it.label, kind === 'gate' ? BAR_LIMITS.gateLabel : BAR_LIMITS.label)
    const title = text(it.title, BAR_LIMITS.title)
    const why = !label ? 'has no label' : count[kind] >= BAR_LIMITS[kind] ? `is past the ${BAR_LIMITS[kind]} ${kind}s a bar takes` : ''
    if (why) { console.warn(`app bar: ${kind} ${JSON.stringify(label)} ${why}; left out`); continue }
    const tone: BarTone = it.tone === 'ok' || it.tone === 'warn' ? it.tone : null
    if (kind === 'chip') {
      out.push({ kind, label, tone, title })
      count.chip++
      continue
    }
    if (kind === 'gate') {
      out.push({ kind, label, tone })
      count.gate++
      continue
    }
    if (kind === 'status') {
      out.push({ kind, label, tone, locked: it.locked === true })
      count.status++
      continue
    }
    const id = typeof it.id === 'string' ? it.id.trim() : ''
    const idWhy = !id || id.length > BAR_LIMITS.id ? 'has no usable id' : ids.has(id) ? 'repeats an id' : ''
    if (idWhy) { console.warn(`app bar: ${kind} ${JSON.stringify(label)} ${idWhy}; left out`); continue }
    ids.add(id)
    count[kind]++
    if (kind === 'export') {
      out.push({ kind, id, label, title, primary: it.primary === true, client: it.client === true, disabled: it.disabled === true })
      continue
    }
    if (kind === 'action') {
      out.push({ kind, id, label, title, group: text(it.group, BAR_LIMITS.label), disabled: it.disabled === true, ...(it.stays === true ? { stays: true } : {}) })
      continue
    }
    if (kind === 'portal') {
      out.push({ kind, id, label, title, action: text(it.action, BAR_LIMITS.label), done: text(it.done, BAR_LIMITS.title) })
      continue
    }
    // A button may open a menu of its own (the research's "Redo ▾", "Save · PDF ▾"): its choices take
    // the same rules as a button (a label, a usable id unique in the whole bar), at most six.
    const menu: BarMenuItem[] = []
    for (const m of Array.isArray(it.menu) ? it.menu : []) {
      const mi = (m ?? {}) as Record<string, unknown>
      const ml = text(mi.label, BAR_LIMITS.label), mid = typeof mi.id === 'string' ? mi.id.trim() : ''
      if (!ml || !mid || mid.length > BAR_LIMITS.id || ids.has(mid) || menu.length >= BAR_LIMITS.menu) { console.warn(`app bar: menu item ${JSON.stringify(ml)} of ${JSON.stringify(label)} left out`); continue }
      ids.add(mid)
      menu.push({ id: mid, label: ml, title: text(mi.title, BAR_LIMITS.title) })
    }
    out.push({ kind, id, label, primary: it.primary === true, disabled: it.disabled === true, title, ...(menu.length ? { menu } : {}), ...(it.stays === true ? { stays: true } : {}) })
  }
  return out
}

type Button = Extract<BarItem, { kind: 'button' }>

/** The app's own word for the document's state, when it sent one. */
export function statusOf(bar: BarItem[]): BarStatus | null {
  return bar.find((i): i is BarStatus => i.kind === 'status') ?? null
}

/** Where the document is, when the app says it is before the document (the prompt, the crew at work). */
export function modeOf(bar: BarItem[]): Extract<BarItem, { kind: 'mode' }> | null {
  return bar.find((i): i is Extract<BarItem, { kind: 'mode' }> => i.kind === 'mode') ?? null
}

/** Whether the page says it runs agents now: true, false, or null when it did not say. */
export function pageWorking(bar: BarItem[]): boolean | null {
  const r = bar.find((i): i is Extract<BarItem, { kind: 'run' }> => i.kind === 'run')
  return r ? r.working : null
}

/**
 * The run the bar shows for a document: the page's own word (`run`) over the host's last-heard record. A page
 * that says it runs no agents drops a "working" run and chip the host still holds; one that says nothing, or
 * says it works, leaves them as they were.
 */
export function believePage<R extends { state: string }, C extends { working?: string | null; agent?: string | null; progress?: readonly [number, number] | null }>(
  bar: BarItem[], run: R | null | undefined, crew: C | undefined,
): { run: R | null | undefined; crew: C | undefined } {
  if (pageWorking(bar) !== false) return { run, crew }
  return {
    run: run?.state === 'working' ? { ...run, state: 'idle' } : run,
    crew: crew?.working ? { ...crew, working: null, agent: null, progress: null } : crew,
  }
}

/** The rows the app adds to Portals' Made from (`portal` items), as Portals takes them. */
export function portalRowsOf(bar: BarItem[]): { id: string; label: string; title: string; action?: string; done?: string }[] {
  return bar.filter((i): i is Extract<BarItem, { kind: 'portal' }> => i.kind === 'portal')
    .map(i => ({ id: i.id, label: i.label, title: i.title, ...(i.action ? { action: i.action } : {}), ...(i.done ? { done: i.done } : {}) }))
}

/** The app's gate line for Continue in, when it sent one. */
export function gateOf(bar: BarItem[]): Extract<BarItem, { kind: 'gate' }> | null {
  return bar.find((i): i is Extract<BarItem, { kind: 'gate' }> => i.kind === 'gate') ?? null
}

/** The buttons past the ones the bar has room for: More carries them, a disabled one not at all. */
export function overflowButtons(bar: BarItem[]): Button[] {
  // A menu button past the two carries its choices into More, each as a button of its own.
  return bar.filter((i): i is Button => i.kind === 'button').slice(BAR_BUTTONS_SHOWN).filter(b => !b.disabled)
    .flatMap(b => b.menu ? b.menu.map(m => ({ kind: 'button' as const, id: m.id, label: m.label, title: m.title, primary: false, disabled: false })) : [b])
}

/** The second of the bar's buttons: the one that moves into the ⋯ menu when the bar is tight (the first, the primary, stays). */
export const secondButton = (bar: BarItem[]): Extract<BarItem, { kind: 'button' }> | null =>
  bar.filter((i): i is Extract<BarItem, { kind: 'button' }> => i.kind === 'button')[1] ?? null

/** A tight bar's Working chip: the step ("4/4") alone, the whole label on its title. */
export const shortStep = (label: string): string => /\d+\s*(?:\/|of)\s*\d+/i.exec(label)?.[0].replace(/\s*of\s*/i, '/') ?? label

type Export = Extract<BarItem, { kind: 'export' }>
type Action = Extract<BarItem, { kind: 'action' }>

/** The app's ways to save it as a file, for Share ▾: the primary (Download PDF), the client copy, and the rest. */
export function exportsOf(bar: BarItem[]): { primary: Export | null; client: Export | null; other: Export[] } {
  const all = bar.filter((i): i is Export => i.kind === 'export')
  const primary = all.find(e => e.primary) ?? null
  const client = all.find(e => e.client && e !== primary) ?? null
  return { primary, client, other: all.filter(e => e !== primary && e !== client && !e.disabled) }
}

/**
 * The app's actions for ⋯, in groups (a group of none first): its `action` items, and the buttons of an app
 * that still sends them (menus flattened, a disabled one left out, as More did).
 */
export function actionsOf(bar: BarItem[]): { group: string; items: Action[] }[] {
  const legacy: Action[] = bar.filter((i): i is Button => i.kind === 'button' && !i.disabled)
    .flatMap(b => b.menu
      ? b.menu.map(m => ({ kind: 'action' as const, id: m.id, label: m.label, title: m.title, group: b.label, disabled: false }))
      : [{ kind: 'action' as const, id: b.id, label: b.label, title: b.title, group: '', disabled: false, ...(b.stays ? { stays: true } : {}) }])
  const all = [...bar.filter((i): i is Action => i.kind === 'action'), ...legacy]
  const groups: { group: string; items: Action[] }[] = []
  for (const a of all) {
    const g = groups.find(x => x.group === a.group) ?? (groups.push({ group: a.group, items: [] }), groups[groups.length - 1])
    g.items.push(a)
  }
  return groups.sort((a, b) => (a.group === '' ? -1 : b.group === '' ? 1 : 0))
}
