// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The open document's side reads for the bar's menus (ContinueIn.tsx's hooks).
//
// Each read here waits while `enabled` is false: the open document's page is
// still coming in (shell/frameGate.ts), and these reads used to hold it up.
// The menus show their empty state meanwhile and fill in once it has loaded.
// They take the host as an argument and import none, so the tests can count
// what is asked without a page.

import type { AttachTarget, Host, RelatedView, SpinoffTarget, UpstreamView } from '../host/types'
import { followStream, type StreamHost } from '../shell/stream'
import { coalesced } from '../shell/inflight'

/** Ask for Continue in's targets, or nothing yet while the page is still coming in. The returned function drops a late answer. */
export function readSpinoffTargets(h: Pick<Host, 'spinoffTargets'>, enabled: boolean, got: (targets: SpinoffTarget[]) => void): (() => void) | undefined {
  if (!enabled) return undefined
  let live = true
  h.spinoffTargets()
    .then(targets => { if (live) got(targets) })
    // A host that cannot answer simply offers nothing; this is chrome, not
    // the document, and must never take the app down with it.
    .catch(() => { if (live) got([]) })
  return () => { live = false }
}

/** Ask what the open document was made from, or nothing yet while the page is still coming in. */
export function readUpstream(h: Pick<Host, 'upstream'>, enabled: boolean, got: (view: UpstreamView | null) => void): (() => void) | undefined {
  if (!enabled) return undefined
  let live = true
  // One upstream read in flight at a time: a change while one is waiting asks once more after it.
  coalesced(h, 'upstream', () => h.upstream())
    .then(view => { if (live) got(view) })
    // The desktop has no /upstream yet, and a host that cannot answer
    // offers nothing: chrome, never the document.
    .catch(() => { if (live) got(null) })
  return () => { live = false }
}

/**
 * Ask for the link targets and what is related, or nothing yet while the page is still coming in. Without
 * `targetsToo` only what is related is asked, and `got` hears null targets (the ones held stand).
 */
export function readLinks(h: Pick<Host, 'attachTargets' | 'related'>, enabled: boolean, got: (targets: AttachTarget[] | null, related: RelatedView | null) => void, targetsToo = true): (() => void) | undefined {
  if (!enabled) return undefined
  let live = true
  // Chrome, never the document: a host that cannot answer offers nothing new.
  Promise.all([
    targetsToo ? coalesced(h, 'attachTargets', () => h.attachTargets()).catch(() => null) : Promise.resolve(null),
    coalesced(h, 'related', () => h.related()).catch(() => null),
  ]).then(([targets, related]) => { if (live) got(targets, related) })
  return () => { live = false }
}

/** Which side reads to read again: links and source (`/related`, `/upstream`), and the link targets (`/attach-targets`). */
export interface Reread { links: boolean; targets: boolean }

/** How long pushed changes are gathered before the side reads are read again: a burst of writes reads once. */
export const REREAD_MS = 300

/**
 * With push (features/catalog-push): read the side reads again for `clan-library-changed` as `which` says
 * (docFreshness.ts linksAgain, targetsAgain), and all of them on `resync` and when the stream is back after a
 * drop (what it missed). Changes within REREAD_MS of each other are read once. Returns how to stop. A host that
 * never pushes never calls `reread`: the stamp does, as before.
 */
export function watchSideReads(h: StreamHost, which: (docs: readonly string[] | null | undefined) => Reread, reread: (r: Reread) => void): () => void {
  let due: Reread = { links: false, targets: false }
  let timer: ReturnType<typeof setTimeout> | null = null
  const add = (r: Reread) => {
    due = { links: due.links || r.links, targets: due.targets || r.targets }
    if (!due.links && !due.targets) return
    timer ??= setTimeout(() => {
      timer = null
      const now = due
      due = { links: false, targets: false }
      reread(now)
    }, REREAD_MS)
  }
  const all = () => add({ links: true, targets: true })
  const stop = followStream(h, {
    'clan-library-changed': e => add(which(e?.docs)),
    resync: all,
  }, { back: all })
  return () => {
    stop()
    if (timer) clearTimeout(timer)
  }
}
