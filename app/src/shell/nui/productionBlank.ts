// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Which Production projects on a client's Production page are blank films: a new film nothing was added to
// (features/prod-gallery.clan). The Production Tool makes its document the moment a film starts, titled
// "Untitled project" with every entity map written empty, so the host's listing counts it as work; the
// Production Tool's own rule for a film with content is production-tool/web/src/projects/summary.ts hasContent
// (any asset, or any entity), and Production also keeps a film with a mark on its canvas (a file beside the data,
// counted by the manifest's file_count). The shell cannot import it, so it keeps this copy, and both sides test it against
// production-tool/contracts/examples/film-blank.data.json and film-one-shot.data.json. A top-level map this copy
// does not know of counts as content, so a map Production adds later errs on showing the film, never hiding it.
// The reading itself is useProductionBlank.ts (it needs the host; this file does not, so it is tested on its own).

/** The title the Production Tool gives a new film until it is named (production-tool/web/src/projects/summary.ts UNTITLED). */
export const PRODUCTION_UNTITLED = 'Untitled project'

/** The top-level keys of a Production document that are not its work: which contract, which app, the project's
 *  own record, and what it was spun off from (host-written). Everything else is an entity map or the assets. */
const NOT_WORK = new Set(['contract_version', 'app', 'project', 'upstream', '$schema'])

const emptyValue = (v: unknown): boolean =>
  v === null || v === undefined || (Array.isArray(v) ? v.length === 0 : typeof v === 'object' && Object.keys(v as object).length === 0)

/** Whether a Production document's data (JSON or the YAML the SDK writes) holds no work: every key but
 *  NOT_WORK is empty. Text it cannot make out is not blank. */
export function productionDataBlank(text: string): boolean {
  try {
    const j = JSON.parse(text) as unknown
    if (!j || typeof j !== 'object' || Array.isArray(j)) return false
    return Object.entries(j as Record<string, unknown>).every(([k, v]) => NOT_WORK.has(k) || emptyValue(v))
  } catch { /* not JSON: YAML */ }
  const lines = text.split('\n')
  let keys = 0
  for (let n = 0; n < lines.length; n++) {
    const m = /^("?)([^\s"#:][^":]*)\1:(?:\s+(.*?))?\s*$/.exec(lines[n])
    if (!m) {
      // A top-level line that is not a key (a document marker aside) is something this reading does not know.
      if (/^[^\s#-]/.test(lines[n]) || /^-(?!--)/.test(lines[n])) return false
      continue
    }
    keys++
    const [, , key, rest = ''] = m
    if (NOT_WORK.has(key)) continue
    if (['{}', '[]', 'null', '~'].includes(rest)) continue
    if (rest !== '') return false
    // `key:` with nothing after it: content when the next line belongs to it (indented, or a list item).
    const next = lines.slice(n + 1).find(l => l.trim() !== '' && !/^\s*#/.test(l))
    if (next !== undefined && /^(\s|-\s|-$)/.test(next)) return false
  }
  return keys > 0
}

/** The files a blank Production film's .clan holds: the manifest, the two spec files, the four agent files, the app
 *  manifest, the data and the view. Anything a person adds beside the data (the canvas, human/assets/canvas.ybin.zst,
 *  where drawings and canvas text live) makes more. production-tool/web/src/projects/blankFixtures.test.ts checks a
 *  new blank film still has this many; if the template ever gains a file, blank films show (never work hidden). */
export const PRODUCTION_BLANK_FILES = 10

/** Whether a Production film is blank: its data holds no work and it has no file beside a blank film's. A film whose
 *  file count is not known is not blank. */
export function productionFilmBlank(dataText: string, fileCount: number | undefined): boolean {
  return fileCount !== undefined && fileCount <= PRODUCTION_BLANK_FILES && productionDataBlank(dataText)
}

/** The Production projects a client's Production page shows: not a blank film, and a film still called
 *  "Untitled project" only once its read says it is not blank (so no card shows and then goes). */
export function visibleProductions<T extends { path: string; title: string }>(items: readonly T[], blank: Readonly<Record<string, boolean>>): T[] {
  return items.filter(i => i.title !== PRODUCTION_UNTITLED || blank[i.path] === false)
}
