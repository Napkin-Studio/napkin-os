// The Set node's card on the canvas (ui-spec §1.1; mockup 0-canvas): name, size and people facts, Open; the active
// camera's view picture, else the plan view; the workspace badge, check counts as pills and the pin count; shots sent and
// refs in. Drawn over its element like the Art Director card: the canvas below selects and moves it, the card takes
// the pointer only on its buttons. The plan view loads the engine by dynamic import, with its own view instance.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ProductionDocument } from '../contracts/types'
import { useBlobUrl } from '../ui/hooks'
import { checkCounts } from './checks'
import { loadSetEngine, type Built } from './engine'
import { isPinned, peopleWords, siteWords, toPlan, type SetEntity } from './model'
import { linkedRefs } from './refs'
import type { Workspace } from './sheet'
import { activeShot } from './views/active'
import { progressWords, sending } from './views/send'
import { sentCount } from './views/shots'
import { activeView } from './views/views'

const WS_WORD: Record<Workspace, string> = { layout: 'Layout', look: 'Look', shots: 'Shots' }

/** The picture of the active view: the active shot's last view, else the newest (set-views: views/views.ts activeView). */
function useViewRef(doc: ProductionDocument, set: SetEntity): { asset?: string; name: string } | null {
  const active = useSyncExternalStore(activeShot.subscribe, () => activeShot.of(set.id))
  return activeView(doc, set, active)
}

/** The plan view as a picture, drawn by the engine on its own offscreen canvas (never shared with an open room). */
function usePlanPicture(set: SetEntity, w: number, h: number): { url: string | null; built: Built | null } {
  const [url, setUrl] = useState<string | null>(null)
  const [built, setBuilt] = useState<Built | null>(null)
  const plan = useMemo(() => toPlan(set), [set])
  useEffect(() => {
    let alive = true
    let made: string | null = null
    void (async () => {
      const engine = await loadSetEngine()
      const b = await engine.compile(plan)
      if (!alive) return
      setBuilt(b)
      if (typeof document === 'undefined') return
      const c = document.createElement('canvas')
      const v = engine.view(c)
      v.resize(w, h)
      v.frame(null, plan.site, b)
      const dark = document.documentElement.dataset.theme === 'dark'
      v.draw(plan, b, { mode: 'plan', selected: [], hover: null, hidden: new Set(), ghost: null, issue: null, lane: 4, dark, boxes: true })
      const blob = await v.snapshot(w, h)
      v.dispose()
      if (!alive || !blob) return
      made = URL.createObjectURL(blob)
      setUrl(made)
    })().catch(() => undefined)
    return () => { alive = false; if (made) URL.revokeObjectURL(made) }
  }, [plan, w, h])
  return { url, built }
}

export function SetCard({ doc, set, workspace, selected, onOpen }: {
  doc: ProductionDocument
  set: SetEntity
  workspace: Workspace
  selected: boolean
  onOpen(): void
}) {
  const view = useViewRef(doc, set)
  const progress = useSyncExternalStore(sending.subscribe, () => sending.of(set.id))
  const viewUrl = useBlobUrl(view?.asset)
  const { url: planUrl, built } = usePlanPicture(set, 328, 184)
  const counts = checkCounts(built?.issues ?? [])
  const pins = Object.values(set.items).filter((it) => isPinned(it)).length
  const refsIn = linkedRefs(doc, set.id).length
  // the shots made, and how many were sent on (#561: it counted links, so five shots read "0 shots out")
  const shots = Object.keys(set.cameras ?? {}).length
  return (
    <div className={`setcard ${selected ? 'selected' : ''}`}>
      <header className="setcard-head">
        <b className="setcard-name">{set.name}</b>
        <span className="setcard-facts pt-mono">{siteWords(set.site)}{built && built.people > 0 ? ` · ${peopleWords(built.people)}` : ''}</span>
        <span className="pt-grow" />
        <button type="button" className="btn sm setcard-open" onPointerDown={(e) => e.stopPropagation()} onClick={onOpen}>Open</button>
      </header>
      <div className="setcard-pic">
        {viewUrl ? <img src={viewUrl} alt="" draggable={false} /> : planUrl ? <img src={planUrl} alt="" draggable={false} /> : <span className="setcard-blank" />}
        <span className="setcard-tag pt-mono">{view ? `view · ${view.name}` : 'plan'}</span>
        {progress && <span className="setcard-sending pt-mono" role="status">{progressWords(progress)}</span>}
      </div>
      <footer className="setcard-foot">
        <span className="setcard-ws">{WS_WORD[workspace]}</span>
        {counts.errors > 0 && <span className="setcard-pill err">✕ {counts.errors}</span>}
        {counts.warnings > 0 && <span className="setcard-pill warn">▲ {counts.warnings}</span>}
        {pins > 0 && <span className="setcard-pill">{pins} pinned</span>}
        <span className="pt-grow" />
        <span className="pt-mono faint setcard-io">{shots ? `${sentCount(set)} of ${shots} ${shots === 1 ? 'shot' : 'shots'} sent` : 'No shots yet'} · {refsIn} {refsIn === 1 ? 'ref' : 'refs'} in</span>
      </footer>
    </div>
  )
}
