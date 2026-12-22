// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The desk route (`GET /desk?paths=…`, os-layer §12.7; features/catalog-push §6): what the desk and the tool pages
// show of many documents in one read, with no frame token minted and no frame opened. useDeskFacts, useDocCounts,
// useLensDots and useProductionBlank ask it first; a path it cannot answer (`error`, or left out), and every path
// when the host has no such route, is read as before, one document at a time (Host.docOps). Reads asked for in
// the same moment go out as one call. These take the host as an argument, so tests pass a fake.

import type { DecisionsView, DeskAnswer, DeskData, DeskFacts, Host, UpstreamView } from '../../host/types'
import { followStream, type StreamHost } from '../stream'
import { needsOf } from '../decisions/needs'
import type { Cov } from './lensDots'
import { thinOf, type DocFacts } from './deskData'
import { PRODUCTION_BLANK_FILES } from './productionBlank'

export type DeskHost = Partial<Pick<Host, 'desk'>>

interface Batch { paths: Set<string>; waiting: ((got: Record<string, DeskAnswer> | null) => void)[] }
const batches = new WeakMap<object, Batch>()
// A host that answered "no such route": every read after is the old one, for the life of the page.
const unsupported = new WeakSet<object>()

/**
 * The desk's answers for `paths`, keyed by path, or null when the host cannot answer them (no route, or the read
 * failed): the caller reads those documents as before. Asks made in the same tick share one call.
 */
export function askDesk(h: DeskHost, paths: readonly string[]): Promise<Record<string, DeskAnswer> | null> {
  if (!paths.length) return Promise.resolve({})
  if (typeof h.desk !== 'function' || unsupported.has(h)) return Promise.resolve(null)
  let b = batches.get(h)
  if (!b) {
    const batch: Batch = { paths: new Set(), waiting: [] }
    b = batch
    batches.set(h, batch)
    setTimeout(() => { void flush(h, batch) }, 0)
  }
  for (const p of paths) b.paths.add(p)
  const mine = b
  return new Promise(resolve => mine.waiting.push(resolve))
}

async function flush(h: DeskHost, b: Batch) {
  batches.delete(h)
  let got: Record<string, DeskAnswer> | null
  try {
    got = (await h.desk!([...b.paths])) ?? null
    if (got === null) unsupported.add(h)
  } catch {
    got = null // this read only: the next one asks again
  }
  for (const w of b.waiting) w(got)
}

/** The answer's data facts (files, board, lenses, blank), when it has them: a chain that does not read still has its data. */
export function deskData(a: DeskAnswer | null | undefined): DeskData | null {
  return a && !('error' in a) && typeof (a as DeskData).fileCount === 'number' ? (a as DeskData) : null
}

/** The answer's desk facts, when its chain read. */
export function deskFacts(a: DeskAnswer | null | undefined): DeskFacts | null {
  return a && !('error' in a) && !('problem' in a) ? (a as DeskFacts) : null
}

/** The facts one document's chain and upstream give: the old read, from its own `/decisions` and `/upstream`. */
export function factsOf(view: DecisionsView, up: UpstreamView | null): DocFacts {
  const newest = view.decisions.find(b => !b.superseded) ?? view.decisions[0]
  const parent = up?.upstream.find(u => u.direct && u.status === 'changed')
  return {
    editor: newest ? { name: newest.who.name, you: !!newest.who.you, at: newest.decision.timestamp } : null,
    calls: needsOf(view, true), // the desk cannot tell an unfinished draft from one being written: its facts leave it out (desk.rs)
    thin: thinOf(view.attention),
    upstreamChanged: parent ? { title: parent.title || 'What it was made from', ...(parent.path ? { path: parent.path } : {}) } : null,
    locked: !!view.lock.locked && !view.lock.reopened?.length,
    canLock: view.lock.can_lock,
    decisions: view.decisions.length,
  }
}

/**
 * The desk's facts for one document, as `factsOf` makes them from its own chain. The answer is the same for
 * every viewer: the newest decision is "You" when a person made it as `me` (the shell's own actor).
 */
export function deskFactsOf(a: DeskFacts, me: string | null): DocFacts {
  const e = a.editor
  const you = !!e && e.kind === 'person' && !!me && e.actor === me
  const up = a.upstreamChanged
  return {
    editor: e ? { name: you ? 'You' : e.name, you, at: e.at } : null,
    calls: a.calls,
    thin: a.thin,
    upstreamChanged: up ? { title: up.title || 'What it was made from', ...(up.path ? { path: up.path } : {}) } : null,
    locked: a.locked,
    canLock: a.canLock,
    decisions: a.decisions,
  }
}

/** A research's lens dots from its desk answer, as `lensDots` makes them from its data: run filled, then skipped dashed. */
export function deskDots(a: DeskData): Cov[] {
  const run = [...new Set(a.lenses.run)]
  const skipped = [...new Set(a.lenses.skipped)].filter(l => !run.includes(l))
  return [...run.map(() => 'filled' as const), ...skipped.map(() => 'none' as const)]
}

/** Whether a Production film is blank, from its desk answer, as `productionFilmBlank` says from its data and files. */
export function deskFilmBlank(a: DeskData): boolean {
  return a.fileCount <= PRODUCTION_BLANK_FILES && a.dataBlank
}

const actors = new WeakMap<object, Promise<string | null>>()

/** The shell's own actor (`whoAmI`), asked once per host; null when it cannot say. */
export function meOf(h: Partial<Pick<Host, 'whoAmI'>>): Promise<string | null> {
  let p = actors.get(h)
  if (!p) {
    p = typeof h.whoAmI === 'function' ? h.whoAmI().then(m => m.actor, () => null) : Promise.resolve(null)
    actors.set(h, p)
  }
  return p
}

/**
 * Pushed changes for the desk (features/catalog-push): `stale` hears the paths of `watching()` a
 * `clan-library-changed` names, and null (all of them) on `resync` or a reconnect. Returns how to stop.
 */
export function followDesk(h: StreamHost, watching: () => Iterable<string>, stale: (paths: string[] | null) => void): () => void {
  return followStream(h, {
    'clan-library-changed': e => {
      const w = new Set(watching())
      const named = (e?.docs ?? []).filter(d => w.has(d))
      if (named.length) stale(named)
    },
    resync: () => stale(null),
  }, { back: () => stale(null) })
}
