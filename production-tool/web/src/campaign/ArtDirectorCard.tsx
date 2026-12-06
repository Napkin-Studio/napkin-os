// The Art Director node's card on the canvas (features/art-director.clan, round 2; mock artboard 1): a
// format set's sizes as small tiles by channel, with ready / needs a look / making counts, and Open. It is
// drawn over its element (a transparent node box) like the Brief and Brand Clan cards: the canvas below
// selects and moves it, the card takes the pointer only on its buttons.

import type { Size } from '../contracts/types'
import { useBlobUrl } from '../ui/hooks'
import type { BoardCounts } from './boardWords'
import { cardGroups, miniBox, rowScale } from './card'

const DOT: Record<string, string> = { ready: 'ok', look: 'look', making: 'run' }

function MiniPic({ size, k }: { size: Size; k: number }) {
  const url = useBlobUrl(size.media === 'image' ? size.asset : undefined)
  const m = miniBox(size)
  const b = { w: Math.max(4, Math.round(m.w * k)), h: Math.max(4, Math.round(m.h * k)) }
  return (
    <span className={`artcard-tile ${size.status === 'making' ? 'making' : ''}`} style={{ width: b.w, height: b.h }} title={size.format.format_id}>
      {url ? <img src={url} alt="" draggable={false} /> : size.media === 'video' ? <span className="artcard-film">▶</span> : null}
      {size.status && DOT[size.status] && <i className={`artcard-dot ${DOT[size.status]}`} />}
    </span>
  )
}

export function ArtDirectorCard({ title, sizes, counts, stale, selected, onOpen }: {
  title: string
  sizes: readonly Size[]
  counts: BoardCounts
  stale: number
  selected: boolean
  onOpen(): void
}) {
  const groups = cardGroups(sizes)
  return (
    <div className={`artcard ${selected ? 'selected' : ''}`}>
      <header className="artcard-head">
        <div className="artcard-row">
          <span className="artcard-eye">Art Director</span>
          <span className="pt-grow" />
          {counts.ready > 0 && <span className="artcard-chip ok">{counts.ready} ready</span>}
          {counts.look > 0 && <span className="artcard-chip look">{counts.look} {counts.look === 1 ? 'needs' : 'need'} a look</span>}
          {counts.making > 0 && <span className="artcard-chip run">{counts.making} making</span>}
          {counts.failed > 0 && <span className="artcard-chip look">{counts.failed} failed</span>}
        </div>
        <b className="artcard-title">{title} · {sizes.length} {sizes.length === 1 ? 'size' : 'sizes'}</b>
        <span className="artcard-sub">{stale > 0 ? `${stale} out of date: the master changed. Open to update them.` : 'Every size of this master, by channel'}</span>
      </header>
      <div className="artcard-groups">
        {groups.map((g) => (
          <div key={g.channel} className="artcard-group">
            <span className="artcard-glabel">{g.label} · {g.sizes.length}</span>
            <div className="artcard-tiles">{g.sizes.map((s) => <MiniPic key={s.id} size={s} k={rowScale(g.sizes)} />)}</div>
          </div>
        ))}
      </div>
      <footer className="artcard-foot">
        <button type="button" className="btn sm primary artcard-open" onPointerDown={(e) => e.stopPropagation()} onClick={onOpen}>Open Art Director ⤢</button>
        <span className="faint">or double-click</span>
      </footer>
    </div>
  )
}
