// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What an exploration card on the Territories tool page says about its document: how many routes the crew
// brought back and how many are greenlit, read from the document's own data (territories[], greenlit[]).
// And what a board card on the Ideation tool page says: its cards (not set aside), its themes and how many
// campaigns are greenlit (board.ideas{}, board.themes{}, greenlit[]; docs/contracts/ideation.md §3).

export interface TerritoryCount { routes: number; greenlit: number }

/** The items of the top-level list `key` in YAML text: the lines that start one entry, and each entry's lines. */
function entries(text: string, key: string): string[][] {
  const lines = text.split('\n')
  const at = lines.findIndex(l => new RegExp(`^"?${key}"?\\s*:`).test(l))
  if (at < 0) return []
  if (/^[^:]+:\s*\[\s*\]\s*$/.test(lines[at])) return []
  const block: string[] = []
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]) && !/^-/.test(lines[i])) break
    block.push(lines[i])
  }
  const dash = block.filter(l => /^\s*-(\s|$)/.test(l))
  if (!dash.length) return []
  const min = Math.min(...dash.map(l => /^\s*/.exec(l)![0].length))
  const out: string[][] = []
  for (const l of block) {
    if (/^\s*-(\s|$)/.test(l) && /^\s*/.exec(l)![0].length === min) out.push([l])
    else if (out.length) out[out.length - 1].push(l)
  }
  return out
}

/** Routes (the ones still in play, not set aside) and greenlit ids in an exploration's data (JSON or YAML text). */
export function territoryCount(text: string): TerritoryCount {
  try {
    const j = JSON.parse(text) as { territories?: { status?: string }[]; greenlit?: unknown[] }
    return {
      routes: (Array.isArray(j.territories) ? j.territories : []).filter(t => t?.status !== 'killed').length,
      greenlit: Array.isArray(j.greenlit) ? j.greenlit.length : 0,
    }
  } catch { /* not JSON: YAML */ }
  return {
    routes: entries(text, 'territories').filter(e => !e.some(l => /^\s*"?status"?\s*:\s*"?killed"?\s*$/.test(l))).length,
    greenlit: entries(text, 'greenlit').length,
  }
}

/** The sublabel of an exploration card: its routes and greenlit count, then when it was edited. A raw id is never shown. */
export function explorationSub(c: TerritoryCount | undefined, when: string): string {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const what = !c ? '' : c.routes === 0 ? 'No routes yet' : c.greenlit > 0 ? `${plural(c.routes, 'route')} · ${c.greenlit} greenlit` : plural(c.routes, 'route')
  return [what, `edited ${when}`].filter(Boolean).join(' · ')
}

export interface BoardCount { cards: number; themes: number; greenlit: number }

const indentOf = (l: string) => /^\s*/.exec(l)![0].length

/** The lines under the key line `at` (YAML): up to the next line at its own indent or less that is not a list item of it. */
function under(lines: string[], at: number): string[] {
  const ind = indentOf(lines[at]), out: string[] = []
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i]
    if (!l.trim() || /^\s*#/.test(l)) continue
    if (indentOf(l) < ind || (indentOf(l) === ind && !/^\s*-(\s|$)/.test(l))) break
    out.push(l)
  }
  return out
}

/** The entries of the map at `path` in YAML text (`board`, `ideas`): each entry's lines, its key line first. */
function mapEntries(text: string, path: readonly string[]): string[][] {
  let lines = text.split('\n')
  for (const key of path) {
    const keyLine = new RegExp(`^\\s*"?${key}"?\\s*:`)
    const min = Math.min(...lines.filter(l => l.trim() && !/^\s*-(\s|$)/.test(l)).map(indentOf))
    const at = lines.findIndex(l => keyLine.test(l) && indentOf(l) === min)
    if (at < 0 || /:\s*\{\s*\}\s*$/.test(lines[at])) return []
    lines = under(lines, at)
    if (!lines.length) return []
  }
  const keys = lines.filter(l => !/^\s*-(\s|$)/.test(l))
  if (!keys.length) return []
  const min = Math.min(...keys.map(indentOf))
  const out: string[][] = []
  for (const l of lines) {
    if (indentOf(l) === min && !/^\s*-(\s|$)/.test(l)) out.push([l])
    else if (out.length) out[out.length - 1].push(l)
  }
  return out
}

/** A board's cards (live, not set aside), themes and greenlit campaigns, in its data (JSON or YAML text). */
export function boardCount(text: string): BoardCount {
  try {
    const j = JSON.parse(text) as { board?: { ideas?: Record<string, { state?: string }>; themes?: Record<string, unknown> }; greenlit?: unknown[] }
    const ideas = j.board?.ideas && typeof j.board.ideas === 'object' ? Object.values(j.board.ideas) : []
    return {
      cards: ideas.filter(i => i?.state !== 'aside').length,
      themes: j.board?.themes && typeof j.board.themes === 'object' ? Object.keys(j.board.themes).length : 0,
      greenlit: Array.isArray(j.greenlit) ? j.greenlit.length : 0,
    }
  } catch { /* not JSON: YAML */ }
  return {
    cards: mapEntries(text, ['board', 'ideas']).filter(e => !e.some(l => /^\s*"?state"?\s*:\s*"?aside"?\s*$/.test(l))).length,
    themes: mapEntries(text, ['board', 'themes']).length,
    greenlit: entries(text, 'greenlit').length,
  }
}

/** The sublabel of a board card: its cards, themes and greenlit campaigns, then when it was edited. */
export function boardSub(c: BoardCount | undefined, when: string): string {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const what = !c ? '' : c.cards === 0 ? 'No cards yet'
    : [plural(c.cards, 'card'), c.themes ? plural(c.themes, 'theme') : '', c.greenlit ? `${c.greenlit} greenlit` : ''].filter(Boolean).join(' · ')
  return [what, `edited ${when}`].filter(Boolean).join(' · ')
}
