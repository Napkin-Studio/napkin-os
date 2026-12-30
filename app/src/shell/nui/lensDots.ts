// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A research's lens dots, read from its data (lenses.ts reads them; deskRoute.ts has the same from the desk).
// Pure: no host, so it is tested on its own.

export type Cov = 'filled' | 'thin' | 'empty' | 'none'

/** The lens dots in a research's data (YAML or JSON text): run lenses filled, skipped ones dashed. */
export function lensDots(text: string): Cov[] {
  const block = (key: string): string[] => {
    const m = new RegExp(`(^|\\n)(\\s*)"?${key}"?\\s*:\\s*\\n?([\\s\\S]*?)(?=\\n\\2[A-Za-z_"]+\\s*:|$)`).exec(text)
    if (!m) return []
    return [...m[3].matchAll(/"?lens"?\s*:\s*"?([A-Za-z_]+)"?/g)].map(x => x[1])
  }
  const run = [...new Set(block('lenses_run'))]
  const skipped = [...new Set(block('lenses_skipped'))].filter(l => !run.includes(l))
  return [...run.map(() => 'filled' as const), ...skipped.map(() => 'none' as const)]
}
