// A size's type and safe area drawn over its plate in the image editor (features/art-director.clan, slice B; mock
// artboard 3): the picture is edited without type, and this shows where the line, the logo and the legal will be laid
// again on Apply, and the format's safe area. Drawn in shares of the picture so it scales and pans with the stage
// (the editor's frame is a size container: font sizes are in cqh). Never part of what is applied.

import { useDoc } from '../app/context'
import { useBlobUrl } from '../ui/hooks'
import { formatById } from './formats'
import { layoutInput, layoutType } from './layout'
import { rowFracs } from './rules'
import './campaign.css'

export function SizeOverlay({ sizeId, type = true, safe = true }: { sizeId: string; type?: boolean; safe?: boolean }) {
  const doc = useDoc()
  const size = doc.sizes?.[sizeId]
  const set = size ? doc.format_sets[size.set_id] : undefined
  const laid = size && set && type ? layoutType(layoutInput(doc, set, size)) : []
  const logo = laid.find((l) => l.kind === 'logo')
  const logoUrl = useBlobUrl(logo?.logo)
  if (!size || !set) return null
  const f = formatById(size.format.format_id)
  const fr = f ? rowFracs({ format: f.format }) : [0, 0, 0, 0] as const
  const pc = (n: number) => `${n * 100}%`
  return (
    <div className="ie-sizeover" aria-hidden="true" data-size-overlay="">
      {safe && (fr[0] || fr[1] || fr[2] || fr[3]) ? (
        <div className="cb-safe">
          <span style={{ left: 0, top: 0, right: 0, height: pc(fr[1]) }} />
          <span style={{ left: 0, bottom: 0, right: 0, height: pc(fr[3]) }} />
          <span style={{ left: 0, top: pc(fr[1]), bottom: pc(fr[3]), width: pc(fr[0]) }} />
          <span style={{ right: 0, top: pc(fr[1]), bottom: pc(fr[3]), width: pc(fr[2]) }} />
        </div>
      ) : null}
      {laid.length > 0 && (
        <div className="cb-type">
          {laid.map((l, i) => {
            const style: React.CSSProperties = { left: pc(l.box.x), top: pc(l.box.y), width: pc(l.box.w), height: pc(l.box.h) }
            if (l.kind === 'logo') return <span key={i} className="cb-tl logo ie-tl" style={style}>{logoUrl && <img src={logoUrl} alt="" />}</span>
            return (
              <span key={i} className={`cb-tl ie-tl ${l.kind}`} style={{ ...style, fontSize: `${((l.sizeFrac ?? 0.04) * 100) / 0.72}cqh`, color: l.colour,
                textAlign: l.align === 'centre' ? 'center' : l.align, fontWeight: l.weight === 'bold' ? 700 : 400 }}>
                {l.text}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
