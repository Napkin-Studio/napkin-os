// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Portals' What changed (features/portals-update-feedback.clan): a source's decisions since the
// one a document took last, in the Decisions story's own words (decisions/story/words.ts), so the
// two never word the same decision two ways. Link and version records fold into one line.

import type { Host, StoryView } from '../host'
import type { WhatChanged } from '../frame/portalsModel'
import { beforeOf, hhmm, lineOf } from './decisions/story/words'

/** Rows that record a link or a version, not work on the source: folded. */
const RECORDS = new Set(['used', 'attach', 'detach', 'spinoff', 'lock', 'unlock'])
/** Rows that bring in facts or findings. */
const FACTS = new Set(['research', 'finding', 'extract', 'capture'])

/** The story's rows since, newest first, worded; the count alone when there is no story. */
export function whatChangedOf(story: StoryView | null, noun: string): WhatChanged {
  if (!story) return { lines: [], more: 0, noFacts: false, countOnly: true }
  const rows = story.rows.map((r, i) => ({ r, i }))
  const kept = rows.filter(({ r }) => !RECORDS.has(r.step))
  const lines = kept.reverse().map(({ r, i }) => {
    const l = lineOf(r, noun, beforeOf(story.rows, i))
    return { id: r.id, at: hhmm(r.at), text: `${l.who} ${l.what}`.trim() }
  })
  const noFacts = rows.length > 0 && !rows.some(({ r }) => FACTS.has(r.step) || Object.keys(r.tally ?? {}).some(k => FACTS.has(k)))
  return { lines, more: rows.length - kept.length, noFacts }
}

/** How Portals reads What changed: the source's story since `last` when the story is on, else the count only. */
export function changesReader(host: Pick<Host, 'getSourceStory'>, storyOn: boolean) {
  return (documentId: string, last: string | null | undefined, _count: number, noun: string): Promise<WhatChanged> => {
    if (!storyOn || !host.getSourceStory) return Promise.resolve(whatChangedOf(null, noun))
    return host.getSourceStory(documentId, last ?? undefined).then(s => whatChangedOf(s, noun), () => whatChangedOf(null, noun))
  }
}
