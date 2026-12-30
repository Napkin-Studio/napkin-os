// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Nap Credits (features/nap-credits.clan): one wallet per person (a seat). A person
// sees their own balance and jobs in credits, never money, except the price of a pack
// they buy. napkin-web (usage/credits.rs) decides everything; this file only reads it
// and words it.

/** A person's wallet as napkin-web gives it (GET /api/credits, /api/allowance). */
export interface Wallet { balance: number; added: number; used: number; low: boolean; out: boolean; exempt: boolean }

export interface WalletJob { at: number; task: string; credits: number }

export interface Mine { wallet: Wallet | null; jobs: WalletJob[]; ask?: string }

/** A pack as a person sees it: what they will pay, VAT included. */
export interface PackView { id: string; label: string; credits: number; eur: number; vat_eur: number; total_eur: number; fixed: boolean }

export interface Packs { packs: PackView[]; vat_percent: number; prices_include_vat: boolean; cards: boolean; ask?: string }

/** Asked for when a start was refused (host/http.ts) or a payment came back, so the button reads again. */
export const CREDITS_EVENT = 'napkin:allowance-refresh'

/** How often the button reads the balance (ms). */
export const CREDITS_EVERY_MS = 2 * 60 * 1000

export function readWallet(w: unknown): Wallet | null {
  const o = w as Partial<Wallet> | null
  if (!o || typeof o.balance !== 'number') return null
  return { balance: o.balance, added: Number(o.added) || 0, used: Number(o.used) || 0, low: !!o.low, out: !!o.out, exempt: !!o.exempt }
}

/** 738 → "738", 12.5 → "12.5", 1234.2 → "1,234.2": whole credits read as whole. */
export function credits(n: number): string {
  const r = Math.round(n * 10) / 10
  return r.toLocaleString('en-IE', { minimumFractionDigits: 0, maximumFractionDigits: 1 })
}

export function euros(n: number): string {
  return `€${n.toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** What a job was, in words: `production:frame` → "Production: frame". */
export function taskName(task: string): string {
  const names: Record<string, string> = {
    build_deck: 'Deck', deck: 'Deck', brief: 'Brief Maker', research: 'Research', territory: 'Territory', ideation: 'Ideation',
  }
  if (task.startsWith('production:')) return `Production: ${task.slice('production:'.length).replace(/_/g, ' ')}`
  const head = task.split(/[:_]/)[0] ?? task
  return names[task] ?? names[head] ?? task.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
}

/** When, in a few words: "Today 14:10", "Yesterday", "3 Dec". */
export function when(at: number, now = Date.now()): string {
  const d = new Date(at * 1000), today = new Date(now)
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (sameDay(d, today)) return `Today ${d.toLocaleTimeString('en-IE', { hour: '2-digit', minute: '2-digit' })}`
  const y = new Date(now - 86400000)
  if (sameDay(d, y)) return 'Yesterday'
  return d.toLocaleDateString('en-IE', { day: 'numeric', month: 'short' })
}

/** The one line under the balance. A typical pitch is about 300 credits (plan doc, 2026-12). */
export function standing(w: Wallet): string {
  if (w.exempt && w.out) return 'Past zero. Napkin accounts are never stopped.'
  if (w.out) return 'You’re out of credits: new work can’t start. Work already running finishes.'
  if (w.low) return 'Running low: under 100 credits, about a third of a pitch.'
  const pitches = w.balance / 300
  if (pitches < 1) return 'Less than one typical pitch left.'
  return `About ${pitches < 10 ? Math.floor(pitches * 2) / 2 : Math.round(pitches)} typical pitch${pitches >= 1.5 ? 'es' : ''} left.`
}

/** A pack's price line: "€99.00 + VAT €22.77 = €121.77", or "€99.00 incl. VAT". */
export function priceLine(p: PackView, includeVat: boolean): string {
  if (includeVat) return `${euros(p.total_eur)} incl. VAT`
  if (p.vat_eur <= 0) return euros(p.total_eur)
  return `${euros(p.eur)} + VAT ${euros(p.vat_eur)} = ${euros(p.total_eur)}`
}

async function get<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(`/api${path}`, { credentials: 'same-origin' })
    return r.ok ? (await r.json()) as T : null
  } catch { return null }
}

export async function fetchMine(): Promise<Mine | null> {
  const b = await get<{ wallet?: unknown; jobs?: WalletJob[]; ask?: string }>('/credits')
  if (!b) return null
  return { wallet: readWallet(b.wallet), jobs: Array.isArray(b.jobs) ? b.jobs : [], ask: b.ask }
}

export async function fetchPacks(): Promise<Packs | null> {
  return get<Packs>('/credits/packs')
}

/** Opens Stripe's page for a pack; the error's words when it can't. */
export async function checkout(pack: string): Promise<{ url: string } | { error: string }> {
  try {
    const r = await fetch('/api/credits/checkout', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pack }),
    })
    const b = await r.json().catch(() => ({})) as { url?: string; error?: string }
    if (r.ok && b.url) return { url: b.url }
    return { error: b.error || 'The card payment page could not be opened.' }
  } catch {
    return { error: 'The card payment page could not be opened. Check your connection and try again.' }
  }
}

/** `?credits=paid|cancelled` on the address Stripe sent the person back to. */
export function returnedFromStripe(search = window.location.search): 'paid' | 'cancelled' | null {
  const v = new URLSearchParams(search).get('credits')
  return v === 'paid' || v === 'cancelled' ? v : null
}

/** Take `credits=` off the address so a reload does not say it again. */
export function forgetStripeReturn(): void {
  try {
    const u = new URL(window.location.href)
    if (!u.searchParams.has('credits')) return
    u.searchParams.delete('credits')
    window.history.replaceState(window.history.state, '', u.pathname + (u.search ? u.search : '') + u.hash)
  } catch { /* nothing to tidy */ }
}

// ── The admin's side (People ▸ Credits) ────────────────────────────────────

export interface Rate { from: number; usd_per_credit: number; eur_per_credit: number; by: string }
export interface Pack { id: string; credits: number; eur?: number | null; label: string }
export interface CreditSettings { rates: Rate[]; packs: Pack[]; vat_percent: number; prices_include_vat: boolean; usd_per_eur: number }

export interface PersonRow {
  person: string; agency: string; has_wallet: boolean; balance: number; added: number; used: number; used_month: number
  eur_charged: number; usd_month: number; eur_value_month: number; exempt: boolean
}

export interface AdminCredits {
  month: string; current: string; months: string[]; settings: CreditSettings; rate: Rate; pack_prices: PackView[]
  people: PersonRow[]; changes: { at: string; by: string; what: Record<string, unknown> }[]; cards: boolean; low_credits: number
}

export interface CreditsAdminApi {
  load(month?: string): Promise<AdminCredits>
  setRates(usdPerCredit: number, eurPerCredit: number, usdPerEur?: number): Promise<unknown>
  setPacks(packs: Pack[], vatPercent: number, pricesIncludeVat: boolean): Promise<unknown>
  add(person: string, credits: number, eur: number, note: string): Promise<unknown>
}

export class CreditsError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method, credentials: 'same-origin',
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const b = await r.json().catch(() => ({})) as { error?: string }
  if (!r.ok) throw new CreditsError(b.error || `The server answered ${r.status}.`, r.status)
  return b as T
}

export const httpCreditsAdmin: CreditsAdminApi = {
  load: month => send('GET', `/admin/credits${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  setRates: (u, e, fx) => send('PUT', '/admin/credits/rates', { usd_per_credit: u, eur_per_credit: e, ...(fx ? { usd_per_eur: fx } : {}) }),
  setPacks: (packs, vat, incl) => send('PUT', '/admin/credits/packs', { packs, vat_percent: vat, prices_include_vat: incl }),
  add: (person, n, eur, note) => send('POST', `/admin/credits/person/${encodeURIComponent(person)}/add`, { credits: n, eur, note }),
}

/** What we keep of each credit at these rates: 1 − (cost in in euros) / cost out. */
export function keepShare(usdPerCredit: number, eurPerCredit: number, usdPerEur: number): number | null {
  if (!(usdPerCredit > 0) || !(eurPerCredit > 0) || !(usdPerEur > 0)) return null
  return 1 - (usdPerCredit / usdPerEur) / eurPerCredit
}

/** A typical pitch costs us about $29.70 (plan doc, December 2026 median film). */
export const PITCH_USD = 29.7

/** "0.10" → 0.1; anything else → null. */
export function parseAmount(s: string): number | null {
  const t = s.trim().replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(t)) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}
