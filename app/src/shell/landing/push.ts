// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What the landing does with the pushed events (features/catalog-push), apart from React so a test can drive it
// with a fake host. useLanding wires it to its reads. A server that sends none of these leaves the 5 s poll.

import type { ClientRecord, LibraryItem, RunInfo } from '../../host'
import { followStream, type StreamHost } from '../stream'
import { settledRefreshes } from './settle'
import type { LeanRead } from './store'

/** How often the landing re-reads while it is the screen. */
export const POLL_MS = 5000
/** How often it re-reads while the stream pushes what changed: a safety net only. */
export const PUSH_POLL_MS = 60_000

/**
 * Whether anything in the listing is running: a run working or waiting, or a job not yet settled. A run's state
 * and a middleware job's end are not library writes, so nothing is pushed for them reliably: the 5 s poll stays.
 */
export function somethingRuns(items: readonly LibraryItem[] | null | undefined): boolean {
  const busy: readonly RunInfo['state'][] = ['working', 'waiting']
  return (items ?? []).some(i => (i.run && busy.includes(i.run.state)) || (i.jobs?.length ?? 0) > 0)
}

/** The landing's poll: slow while the stream pushes and nothing runs, else as it always was. */
export const pollEvery = (live: boolean, running = false): number => (live && !running ? PUSH_POLL_MS : POLL_MS)

/**
 * Whether a read may leave `/apps` and `/clients` out: a document is open (`skip`), the stream pushes their
 * changes (`live`), and there is a last read to keep them from. Anything else asks for everything, as before.
 */
export function leanRead(skip: boolean, live: boolean, lastClients: ClientRecord[] | null | undefined): LeanRead | undefined {
  return skip && live && lastClients ? { skipAppsClients: true, clients: lastClients } : undefined
}

export interface LandingActs {
  /** Read the library again (a lean read when one may be). */
  library: () => void
  /** Read everything again, apps and clients too. */
  whole: () => void
  /** The stream is live, or is not. */
  live: (live: boolean) => void
  /** The listing as last read. */
  items: () => readonly LibraryItem[] | null | undefined
  /** The page is shown: a hidden page reads when it is shown again (its wake), not on every event. */
  shown: () => boolean
}

/**
 * The library on `clan-library-changed`, and on `napkin-job-settled` for a Production project; everything on
 * `apps-changed`, `clients-changed`, `resync` and when the stream is back after a drop. Returns how to stop.
 */
export function followLanding(h: StreamHost, act: LandingActs): () => void {
  const ifShown = (f: () => void) => () => { if (act.shown()) f() }
  return followStream(h, {
    'clan-library-changed': ifShown(act.library),
    'napkin-job-settled': e => { if (settledRefreshes(act.items(), e)) ifShown(act.library)() },
    'apps-changed': ifShown(act.whole),
    'clients-changed': ifShown(act.whole),
    // What this tab missed is not known: read everything, shown or not.
    resync: () => act.whole(),
  }, { live: act.live, back: () => act.whole() })
}
