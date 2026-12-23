// The active shot of each set, in this browser (features/set-views.clan): the shot last picked in the Shots workspace.
// The card shows its last view (ui-spec §1.1). Not saved in the document: it is the person's view, like the workspace a
// set opens at (set/sheet.ts). A tiny store for useSyncExternalStore.

const active = new Map<string, string>()
const subs = new Set<() => void>()

export const activeShot = {
  subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn) } },
  of: (setId: string): string | null => active.get(setId) ?? null,
  set(setId: string, camId: string | null) {
    if (camId) active.set(setId, camId)
    else active.delete(setId)
    for (const f of subs) f()
  },
}
