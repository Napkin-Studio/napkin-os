// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The clients' look, set by an admin per agency (owner, 9 Nov 2026): a
// reviewed config beside the agency registry (palette.ts). Each agency maps
// its clients, by client id or by the slug of the client's name, to a display
// name (which overrides the stored name wherever it shows) and two colours:
// `base` fills the client's disc, `accent` is its monogram's ink. A client
// with no entry takes a colour hashed from its id onto the mock's palette.
// The Brand Clan replaces this later: everything reads it through clientBrand.

import { agencyIdOf } from './palette'

export interface ClientColours { name?: string; base: string; accent: string }

/** Admin-maintained, like the roster: a change here is a reviewed change. Seeded from the approved mock. */
export const CLIENT_REGISTRY: Readonly<Record<string, Readonly<Record<string, ClientColours>>>> = {
  tbwa: {
    'mcdonalds-ireland': { base: '#DA291C', accent: '#FFC72C' },
    'ballymaloe-foods': { base: '#7A1E1E', accent: '#F3D9A4' },
    'diageo-guinness-0-0': { base: '#111111', accent: '#C9A86A' },
    'bord-bia-origin-green': { base: '#1F6B3A', accent: '#CDE8B5' },
  },
  wk: {
    'mcdonalds-ireland': { base: '#DA291C', accent: '#FFC72C' },
    'ballymaloe-foods': { base: '#7A1E1E', accent: '#F3D9A4' },
    'diageo-guinness-0-0': { base: '#111111', accent: '#C9A86A' },
    'bord-bia-origin-green': { base: '#1F6B3A', accent: '#CDE8B5' },
  },
}

/** "McDonald's Ireland" → "mcdonalds-ireland"; "Diageo · Guinness 0.0" → "diageo-guinness-0-0". */
export function slugOf(name: string): string {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

let agency: string | null = null

/** Whose registry applies: the signed-in person's agency (App.tsx sets it with the agency layer). */
export function setClientAgency(personId: string | null | undefined): void {
  agency = agencyIdOf(personId)
}

/** The admin's entry for a client in the current agency, by id, then by its name's slug; null when there is none. */
export function clientBrand(client: { id: string; name: string }, agencyId: string | null = agency): ClientColours | null {
  const reg = agencyId ? CLIENT_REGISTRY[agencyId] : undefined
  if (!reg) return null
  return reg[client.id] ?? reg[slugOf(client.name)] ?? null
}

/** A client's colour: the disc's fill and the ink of its monogram. */
export interface ClientLook { cl: string; ink: string }

/**
 * The mock's client colours (McDonald's, Ballymaloe, Guinness, Bord Bia), then
 * four more in the same register. No backend holds a client's colour yet
 * (ClientRecord has none; the Brand Clan kit is unmerged): a client takes one
 * by its id, so it keeps it on every screen and every visit.
 */
export const CLIENT_LOOKS: readonly ClientLook[] = [
  { cl: '#DA291C', ink: '#FFC72C' },
  { cl: '#7A1E1E', ink: '#F3D9A4' },
  { cl: '#111111', ink: '#C9A86A' },
  { cl: '#1F6B3A', ink: '#CDE8B5' },
  { cl: '#1E3A8A', ink: '#FDE68A' },
  { cl: '#5B2A86', ink: '#F5D0FE' },
  { cl: '#0F6B5C', ink: '#BFF3E6' },
  { cl: '#9A3412', ink: '#FED7AA' },
]

/** FNV-1a over the id: the same id, the same colour, everywhere. */
export function hashLook(id: string): ClientLook {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return CLIENT_LOOKS[h % CLIENT_LOOKS.length]
}

/** A client's colours: the admin's registry entry, else the hashed palette colour (hashLook).
 *  The studio and the Production Tool both read it here, so a client's chip is the same in each (os-bar-portals). */
export function clientLook(id: string, name = ''): ClientLook {
  const b = clientBrand({ id, name })
  return b ? { cl: b.base, ink: b.accent } : hashLook(id)
}

/** Up to two characters for a circle: the same rule as the host's `initials_of`. */
export function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(Boolean)
  const chars = (w: string, n: number) => Array.from(w).slice(0, n).join('')
  if (words.length === 0) return ''
  if (words.length === 1) return chars(words[0], 2).toUpperCase()
  return (chars(words[0], 1) + chars(words[1], 1)).toUpperCase()
}
