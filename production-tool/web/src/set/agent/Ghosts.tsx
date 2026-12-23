// The proposal's ghosts over the room's viewport (ui-spec §6.2): what the ticked changes would build, drawn from the
// preview (the engine's build of the set with them), dashed in the action colour; what they take out, dashed in the
// alert colour. Hovering a row in the card dims the others. An SVG over the view, in its screen coordinates (it follows
// pan and zoom through the view's store); it takes no pointer.

import { useSyncExternalStore, type ReactElement } from 'react'
import type { Built, SetView } from '../engine'
import type { Vec2 } from '../model'
import { corners } from '../planView'
import type { ChangeRow } from './diff'

const noop = () => () => {}

export function Ghosts({ view, rows, ticked, preview, built, hover }: {
  view: SetView | null
  rows: readonly ChangeRow[]
  ticked: ReadonlySet<string>
  preview: Built | null
  built: Built | null
  hover: string | null
}) {
  useSyncExternalStore(view?.subscribe ?? noop, () => view?.version() ?? 0)
  if (!view || !rows.length) return null
  const pts = (list: readonly Vec2[]) => {
    const out: string[] = []
    for (const [x, z] of list) {
      const p = view.screen(x, z)
      if (!p) return null
      out.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    }
    return out.join(' ')
  }
  const px = (m: number) => {
    const a = view.screen(0, 0), b = view.screen(m, 0)
    return a && b ? Math.max(1.5, Math.abs(b.x - a.x)) : 2
  }
  const shapes = rows.filter((r) => ticked.has(r.id)).flatMap((r) => {
    const b = r.kind === 'removed' ? built?.items.get(r.id) : preview?.items.get(r.id)
    if (!b) return []
    const cls = `sa-ghost ${r.kind} ${hover && hover !== r.id ? 'dim' : ''} ${hover === r.id ? 'on' : ''}`
    const out: ReactElement[] = []
    if (b.poly) { const p = pts(b.poly); if (p) out.push(<polygon key={`${r.id}:poly`} className={cls} points={p} />) }
    if (b.line && b.line.length > 1) { const p = pts(b.line); if (p) out.push(<polyline key={`${r.id}:line`} className={`${cls} line`} points={p} style={{ strokeWidth: px(b.width ?? 2) }} />) }
    b.foots.forEach((f, i) => { const p = pts(corners(f)); if (p) out.push(<polygon key={`${r.id}:${i}`} className={cls} points={p} />) })
    return out
  })
  return (
    <svg className="sa-ghosts" aria-hidden="true" data-set-ghosts={shapes.length}>
      {shapes}
    </svg>
  )
}
