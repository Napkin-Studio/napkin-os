// Which tool's plate a node from another tool wears (brief/NodePlate.tsx; features/pt-upstream-node-open.clan).
import type { BriefNode } from '../contracts/types'

export type NodeTool = 'brief' | 'research' | 'ideation'

/** A Research node wears Research's plate; a Territories or Ideation node Ideation's (Territories has none since it was removed,
 *  owner 2026-12-11); a Brief node Brief's. */
export const nodeTool = (b: Pick<BriefNode, 'route' | 'research'>): NodeTool => (b.research ? 'research' : b.route ? 'ideation' : 'brief')
