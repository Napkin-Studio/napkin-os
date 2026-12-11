// Where a node from another tool opens in Napkin (features/pt-upstream-node-open.clan; Shrey 2026-12-11: "the brief, research
// and ideation nodes don't open the actual thing"). A node the person linked from Assets › From Napkin holds the library path
// it was read at. A node a spin-off made holds its parent's manifest id (lineage.carried.document_id, its key in
// data.upstream), which the OS cannot open (GET /api/t/{t}/d/<uuid> is a 400, and ?open= lands on the home page): its path is
// the one the host's /upstream gives for that id (ui/shell/lineage.ts paths). No path known: nothing to open yet, never a guess.

import type { BriefNode } from '../contracts/types'
import { useLineage } from '../ui/shell/frameData'

export type UpstreamPaths = Readonly<Record<string, string>>

/** The library path a node's document opens at, or undefined while Napkin has not said. */
export function documentPath(b: Pick<BriefNode, 'source'>, paths: UpstreamPaths | null | undefined): string | undefined {
  if (b.source.how === 'link') return b.source.document_id
  return paths?.[b.source.document_id]
}

/** The open film's upstream paths, from the one lineage read Portals makes; null until read, or outside Napkin. */
export function useUpstreamPaths(): UpstreamPaths | null {
  return useLineage()?.paths ?? null
}
