// A node's tab is its tool's plate (features/pt-upstream-node-open.clan; Shrey 2026-12-11: "Plates of all the tools (the tab at
// the top) should look same to the plate of the tool", then "make it a little smaller"). The plate is the OS bottom line's own
// (app/src/frame/BottomLine.tsx Plate, app/src/frame/frame.css): the same classes, ground, lettering and mark, only placed and
// scaled down on its wrapper (.nd-plate in brief.css), so it cannot drift from the frame. Territories nodes from older projects
// take Ideation's plate: Territories has none since it was removed (owner 2026-12-11).

import { TOOL_NAME } from '@napkin/app/frame/tools'
import '@napkin/app/frame/frame.css'
import type { NodeTool } from './nodeTool'

export function NodePlate({ tool }: { tool: NodeTool }) {
  return (
    <span className="nd-plate" aria-hidden="true">
      <span className={`fr-plate fr-t-${tool}`} data-tool={tool}>
        <span className="fr-plate-n">{TOOL_NAME[tool]}{tool === 'brief' && <i className="fr-fs">.</i>}</span>
      </span>
    </span>
  )
}
