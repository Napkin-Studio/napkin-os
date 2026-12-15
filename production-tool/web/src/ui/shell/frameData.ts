// What the OS frame shows of the open film beyond the film itself (features/os-bar-portals.clan,
// docs/os-frame/BUILD-PLAN.md §2.6): its client and this client's other productions, for the client chip and the
// plate's card; and whose Decisions the bottom line opens (an editor may hold its own, as the Script editor does).

import { useEffect, useState, useSyncExternalStore } from 'react'
import { useServices, useShell } from '../../app/context'
import type { SavedProject } from '../../contracts/types'
import { readLineage, type FilmLineage } from './lineage'

export interface FrameLibrary {
  /** The person's productions on the server; null until read, or where there is none (standalone dev). */
  rows: SavedProject[] | null
  /** The open film's client, as the library names it. */
  client: { id: string; name: string } | null
}

const reads = new Map<string, Promise<SavedProject[]>>()

/** The library, read when a film opens (and again when another opens). A read that fails leaves it unknown. */
export function useFrameLibrary(): FrameLibrary {
  const shell = useShell()
  const { project } = useServices()
  const [rows, setRows] = useState<SavedProject[] | null>(null)
  useEffect(() => {
    let live = true
    // One read per film opened: the bar (the client chip) and the line (the plate's card) share it.
    let read = reads.get(project.id)
    if (!read) { read = shell.serverProjects(); reads.set(project.id, read); read.catch(() => reads.delete(project.id)) }
    read.then((r) => { if (live) setRows(r) }, () => { if (live) setRows(null) })
    return () => { live = false }
  }, [shell, project.id])
  const client = rows?.find((r) => r.id === project.id)?.client ?? null
  return { rows, client }
}

const lineages = new Map<string, Promise<FilmLineage | null>>()

/** Where the film came from and what was made from it (Portals' Made from and Made into), read once per film
 *  opened; null until read, and where Napkin cannot say. */
export function useLineage(): FilmLineage | null {
  // No project (a part drawn alone, as in its tests): nothing to read.
  const id = useServices().project?.id
  const [got, setGot] = useState<{ id: string; v: FilmLineage | null } | null>(null)
  useEffect(() => {
    if (!id) return
    let live = true
    let read = lineages.get(id)
    if (!read) { read = readLineage(id); lineages.set(id, read) }
    read.then((v) => { if (live) setGot({ id, v }) })
    return () => { live = false }
  }, [id])
  return id && got?.id === id ? got.v : null
}

/** A film's address in the tool: /production/d/<id>. */
export function filmHref(id: string, base: string = import.meta.env.BASE_URL): string {
  return `${base.replace(/\/+$/, '')}/d/${encodeURIComponent(id)}`
}

/** Whose Decisions the bottom line opens: the app's drawer, unless an editor on screen holds its own. */
export interface OwnDecisions { on: boolean; toggle: () => void }
let own: OwnDecisions | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

/** An editor's own Decisions, while it is on screen (the Script editor narrows its drawer to "Why?"). */
export function setOwnDecisions(next: OwnDecisions | null): void {
  if (own === next) return
  own = next
  emit()
}

export function useOwnDecisions(): OwnDecisions | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => own, () => own)
}
