// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Open a document at a decision (features/portals-update-feedback.clan): Portals' "Open the
// research at these" opens the source with its Decisions panel at the newest decision it took.
// The open itself is the shell's usual one; this holds the decision until that document is the
// one shown, and AppHost takes it then. One at a time: a later ask replaces an earlier one.

let pending: { path: string; decision: string } | null = null

/** Open `path`, its Decisions panel at `decision`. */
export function openAt(path: string, decision: string, open: (path: string) => void): void {
  pending = { path, decision }
  open(path)
}

/** The decision to open `path` at, once: null when none was asked for it. */
export function takeOpenAt(path: string): string | null {
  if (!pending || pending.path !== path) return null
  const d = pending.decision
  pending = null
  return d
}
