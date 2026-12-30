// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The hub name's size: 14.5px holds a word of about 9 letters across the circle; a longer word ("BreachDeputy") is set
 *  smaller so it fits whole instead of being cut ("BreachDepu", UAT 2026-12-14), down to 10px, where it may break. */
export function hubFit(name: string): { fontSize: string } | undefined {
  const longest = Math.max(0, ...name.split(/\s+/).map(w => w.length))
  if (longest <= 9) return undefined
  return { fontSize: `${Math.max(10, Math.floor((14.5 * 9 / longest) * 10) / 10)}px` }
}
