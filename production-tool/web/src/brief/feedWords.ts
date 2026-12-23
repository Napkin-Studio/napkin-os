// What the Booth calls a node a Brief node feeds (brief/BriefBooth.tsx).
import type { LinkEndpoint, ProductionDocument } from '../contracts/types'
import { osBriefSource } from './os'
import { documentPath, type UpstreamPaths } from './openPath'

const OS = osBriefSource()

/** Where Open in <tool> goes for a Brief node: its document's library path (brief/openPath.ts); none while it is not known. */
export function briefOpenUrl(d: ProductionDocument, briefId: string, paths: UpstreamPaths | null): string | undefined {
  const b = d.briefs?.[briefId]
  const path = b ? documentPath(b, paths) : undefined
  return path ? OS.openUrl(path) : undefined
}

/** What a node the brief feeds is called in the Booth. */
export function feedLabel(kind: LinkEndpoint['kind']): { title: string; sub: string } {
  switch (kind) {
    case 'script': return { title: 'Script', sub: 'Linked: in its scope, carried on to its storyboard and film' }
    case 'storyboard': return { title: 'Storyboard', sub: 'Linked straight: replaces the script’s brief here' }
    case 'video': return { title: 'Film', sub: 'Linked straight: replaces the script’s brief here' }
    case 'format_set': return { title: 'Art Director', sub: 'Linked straight: its sizes read this brief' }
    case 'set': return { title: 'Set', sub: 'Linked straight: its Producer reads this brief with every ask' }
    default: return { title: kind, sub: 'Linked' }
  }
}
