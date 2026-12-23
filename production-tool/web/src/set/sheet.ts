// Which set's room is open (one at a time) and the workspace each set opens at (features/set-node.clan; like
// campaign/sheet.ts). The room is an overlay over the canvas opened through this store: no route, no StageName,
// no CardKind change (PLAN D2). A tiny store for useSyncExternalStore.

export type Workspace = 'layout' | 'look' | 'shots'
export const WORKSPACES: readonly { id: Workspace; label: string; key: string }[] = [
  { id: 'layout', label: 'Layout', key: '1' },
  { id: 'look', label: 'Look', key: '2' },
  { id: 'shots', label: 'Shots', key: '3' },
]

let open: string | null = null
/** The workspace each set was last on, in this browser: the room opens there again ("opens at its last workspace"). */
const last = new Map<string, Workspace>()
const subs = new Set<() => void>()
const emit = () => { for (const f of subs) f() }

export const setSheet = {
  subscribe(fn: () => void) {
    subs.add(fn)
    return () => { subs.delete(fn) }
  },
  open: () => open,
  openRoom(setId: string) {
    open = setId
    emit()
  },
  close() {
    open = null
    emit()
  },
  workspace: (setId: string): Workspace => last.get(setId) ?? 'layout',
  setWorkspace(setId: string, w: Workspace) {
    last.set(setId, w)
    emit()
  },
}
