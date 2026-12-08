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
  h.upstream()
    .then(view => { if (live) got(view) })
    // The desktop has no /upstream yet, and a host that cannot answer
    // offers nothing: chrome, never the document.
    .catch(() => { if (live) got(null) })
  return () => { live = false }
}

/** Ask for the link targets and what is related, or nothing yet while the page is still coming in. */
export function readLinks(h: Pick<Host, 'attachTargets' | 'related'>, enabled: boolean, got: (targets: AttachTarget[] | null, related: RelatedView | null) => void): (() => void) | undefined {
  if (!enabled) return undefined
  let live = true
  // Chrome, never the document: a host that cannot answer offers nothing new.
  Promise.all([
    h.attachTargets().catch(() => null),
    h.related().catch(() => null),
  ]).then(([targets, related]) => { if (live) got(targets, related) })
  return () => { live = false }
}


/**
 * With push (features/catalog-push): read the side reads again when `clan-library-changed` names a document
 * `touches` says matters (docFreshness.ts eventTouches), on `resync`, and when the stream is back after a drop
 * (what it missed). Returns how to stop. A host that never pushes never calls `reread`: the stamp does, as before.
 */
export function watchSideReads(h: StreamHost, touches: (docs: readonly string[] | null | undefined) => boolean, reread: () => void): () => void {
  return followStream(h, {
    'clan-library-changed': e => { if (touches(e?.docs)) reread() },
    resync: () => reread(),
  }, { back: reread })
}
