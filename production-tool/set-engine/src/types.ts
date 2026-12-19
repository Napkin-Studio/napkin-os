// Shared shapes. A plan is JSON written by people, by Claude and by files: until the gate (plan/validate.ts) has
// read it, nothing about it is known, and after it an item's fields are those its kind's schema allows. `Json` is
// that open value; the typed shapes below are what the engine itself makes.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any

/** A plan item after the gate: its id, its kind, and the fields its kind's schema allows, in their one form. */
export interface Item {
  id: string
  kind: string
  [field: string]: Json
}

/** What a check found. id and ids are the plan's own keys exactly as written (data, never put in a prompt); msg
 *  and fix are cleaned text with every piece of plan text quoted. Other fields are the check's numbers. */
export interface Issue {
  check: string
  id: string
  msg: string
  level: 'error' | 'warn' | 'info'
  fix?: string
  ids?: string[]
  field?: string
  count?: number
  /** A proposal (without base_version) that would fix it, applied through the same pin-checked path (owner, O6). */
  fix_patch?: { set?: Record<string, Record<string, Json>>; add?: Json[]; remove?: string[]; why?: Record<string, string> }
  [extra: string]: Json
}

export type Level = Issue['level']
