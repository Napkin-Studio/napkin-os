// Which master the Art Director sheet is open for (one at a time), which set's Art Director screen is
// open, and the view choices this browser keeps (safe areas shown). A tiny store for useSyncExternalStore.

import type { MasterInfo } from './master'

/** nearId: the canvas element to place the board beside; node: the node card's entity, when the sheet is
 *  opened from its editor (the Film editor) and the element is found on the canvas. */
export interface SheetOpen { master: MasterInfo; nearId?: string; node?: { kind: string; id: string } }

let open: SheetOpen | null = null
let safeAreas = true
/** The format set whose Art Director screen is open (features/art-director.clan), one at a time. */
let director: string | null = null
const subs = new Set<() => void>()
const emit = () => { for (const f of subs) f() }

export const campaignSheet = {
  subscribe(fn: () => void) {
    subs.add(fn)
    return () => { subs.delete(fn) }
  },
  get: () => open,
  open(o: SheetOpen) {
    open = o
    emit()
  },
  close() {
    open = null
    emit()
  },
  director: () => director,
  openDirector(setId: string) {
    director = setId
    emit()
  },
  closeDirector() {
    director = null
    emit()
  },
  safeAreas: () => safeAreas,
  toggleSafeAreas() {
    safeAreas = !safeAreas
    emit()
  },
}
