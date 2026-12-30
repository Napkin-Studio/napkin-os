// Assets › From Napkin (features/brief-node.clan; live test 2026-11-18: "you can link one later from Assets ›
// From Napkin" led to an empty tab). One place for what comes from the other tools (features/pt-from-napkin-any.clan;
// owner, UAT 2026-12-14: one button, three options): Brief · Research · Ideation board, each the agency's documents of that
// kind, this client's first. Link puts the node on the canvas beside the film's Script and links it in: a brief as its Brief
// node, a research as its Research node (brief/canvas.ts linkBriefLater), a board as one route card per greenlit campaign
// (brief/routeNode.ts linkBoardLater). One already on this canvas shows it instead. Read-only here: the tools write them.

import { useEffect, useMemo, useState } from 'react'
import { useDoc } from '../app/context'
import type { NodeEnv } from '../canvas/nodes/nodes'
import { fitClear } from '../canvas/boards/boards'
import type { CanvasElement } from '../canvas/core/canvasAdapter'
import { briefElement, linkBriefLater } from './canvas'
import { upstreamNodes } from './model'
import { pageBriefSource, type BriefSource, type NapkinKind, type OsBriefItem } from './os'
import { linkBoardLater } from './routeNode'
import { briefChoices, offersStartFromBrief } from './start'
import { NodePlate } from './NodePlate'
import type { NodeTool } from './nodeTool'
import './brief.css'

const message = (e: unknown) => (e instanceof Error ? e.message : 'That could not be linked. Try again.')

const KINDS: { id: NapkinKind; label: string; heading: string; plate: NodeTool; foot: string }[] = [
  { id: 'brief', label: 'Brief', heading: 'Briefs', plate: 'brief', foot: 'A linked brief is a frozen copy: it stays as it is until you update it from its Booth.' },
  { id: 'research', label: 'Research', heading: 'Research', plate: 'research', foot: 'A linked research is a frozen copy: jobs read its headline and kept findings as background.' },
  { id: 'board', label: 'Ideation board', heading: 'Ideation boards', plate: 'ideation', foot: 'Each greenlit campaign comes as its own card, a frozen copy carrying the board’s brief and research.' },
]

type List = { items: OsBriefItem[]; empty?: string }

export function BriefsFromNapkin({ env, src: given, clientId, kind: firstKind = 'brief' }: {
  env: NodeEnv | null
  src?: BriefSource
  /** The film's client, when the library knows it: its documents come first. */
  clientId?: string | null
  /** The choice it opens on. */
  kind?: NapkinKind
}) {
  const doc = useDoc()
  const src = useMemo(() => given ?? pageBriefSource(), [given])
  const [offers, setOffers] = useState<boolean | null>(null)
  const [kind, setKind] = useState<NapkinKind>(firstKind)
  // Each kind's list, read the first time it is chosen; a client learnt later reads them again, its documents first.
  const listKey = clientId ?? ''
  const [lists, setLists] = useState<{ key: string; byKind: Partial<Record<NapkinKind, List>> }>({ key: listKey, byKind: {} })
  if (lists.key !== listKey) setLists({ key: listKey, byKind: {} })
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  // How long the document has been on its way (UAT round 3 R3-6, UX 8: "Linking…" for over a minute with nothing else
  // said). Napkin's document read is the slow part; the line says so while it waits.
  const [waited, setWaited] = useState(0)
  useEffect(() => {
    if (!busy) return
    const t = setInterval(() => setWaited((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [busy])
  useEffect(() => {
    let live = true
    void offersStartFromBrief(src).then((yes) => { if (live) setOffers(yes) })
    return () => { live = false }
  }, [src])
  const list = lists.key === listKey ? lists.byKind[kind] : undefined
  useEffect(() => {
    if (!offers || list) return
    let live = true
    void briefChoices(src, kind, clientId).then((got) => { if (live) setLists((l) => (l.key === listKey ? { key: l.key, byKind: { ...l.byKind, [kind]: got } } : l)) })
    return () => { live = false }
  }, [offers, list, src, kind, clientId, listKey])

  if (offers === null) return <p className="hint" role="status">Looking in Napkin…</p>
  if (!offers) return <p className="hint">Nothing from Napkin here: this page cannot read Napkin’s briefs, research or boards.</p>
  const k = KINDS.find((x) => x.id === kind)!
  /** This document's nodes on the canvas: its Brief or Research node, or a board's campaigns. */
  const nodesOf = (documentId: string) => upstreamNodes(doc).filter((b) => b.source.document_id === documentId)
  const elsOf = (documentId: string): CanvasElement[] => (env ? nodesOf(documentId).map((b) => briefElement(env, b.id)).filter((e): e is CanvasElement => !!e) : [])
  const scriptWords = (scriptId: string) => {
    const t = env?.doc.get().scripts[scriptId]?.title
    return t && t !== 'Script' ? `Script · ${t}` : 'the Script'
  }
  const link = async (b: OsBriefItem) => {
    if (!env || busy) return
    setBusy(b.documentId)
    setSaid(`Reading “${b.title}” from Napkin…`)
    setWaited(0)
    try {
      const read = await src.read(b.documentId)
      setSaid(`Putting “${b.title}” on the canvas…`)
      if (kind === 'board') {
        const r = await linkBoardLater(env, read)
        const n = r.ids.length
        const linked = Object.values(r.linked)
        const one = n === 1 ? env.doc.get().briefs?.[r.ids[0]]?.route?.name : undefined
        setSaid(!n ? r.note ?? ''
          : linked.length === n ? (one ? `Linked “${one}” into ${scriptWords(linked[0])}. Every agent now reads it.` : `Linked ${n} campaigns from “${b.title}”, each into its own Script. Every agent now reads them.`)
          : `${n === 1 ? `“${one ?? b.title}” is` : `${n} campaigns from “${b.title}” are`} on the canvas${linked.length ? `, ${linked.length} linked` : ''}. ${r.note ?? ''}`.trim())
        return
      }
      const r = await linkBriefLater(env, read)
      // Into view with the Script it feeds (it lands left of the Script, maybe off screen).
      const els = [briefElement(env, r.briefId), r.scriptId ? env.canvas.elements().find((e) => !e.isDeleted && (e.customData as { id?: string } | undefined)?.id === r.scriptId) : undefined].filter((e): e is NonNullable<typeof e> => !!e)
      if (els.length) fitClear(env.canvas, els, { zoomFactor: 0.8 })
      setSaid(r.scriptId ? `Linked “${b.title}” into ${scriptWords(r.scriptId)}. Every agent now reads it.` : `“${b.title}” is on the canvas. ${r.note ?? ''}`.trim())
    } catch (e) {
      setSaid(message(e))
    } finally {
      setBusy(null)
    }
  }
  const show = (b: OsBriefItem) => {
    const els = elsOf(b.documentId)
    if (env && els.length) {
      env.canvas.select(els.map((e) => e.id))
      fitClear(env.canvas, els, { zoomFactor: 0.8 })
    }
  }
  return (
    <section className="bsec fn-briefs" aria-label="From Napkin">
      <div className="seg-row sm fn-kinds" role="group" aria-label="What to link">
        {KINDS.map((x) => (
          <button key={x.id} type="button" aria-pressed={kind === x.id} onClick={() => { setKind(x.id); setSaid(null) }}>{x.label}</button>
        ))}
      </div>
      <h4>{k.heading} · {list?.items.length ?? 0}</h4>
      {!list && <p className="hint" role="status">Looking in Napkin…</p>}
      {list && !list.items.length && <p className="hint">{list.empty}</p>}
      <div className="fn-list">
        {(list?.items ?? []).map((b) => {
          const there = nodesOf(b.documentId).length > 0
          return (
            <div key={b.documentId} className="fn-row">
              <NodePlate tool={k.plate} />
              <span className="t"><b>{b.title}</b>{b.client && <small>{b.client.name}</small>}</span>
              {there
                ? <button type="button" className="sp-btn" onClick={() => show(b)} title="On the canvas: show it">Show</button>
                : <button type="button" className="sp-btn" disabled={!env || !!busy} title={env ? 'Put it beside the Script and link it in' : 'Open this project on the new canvas to link it'}
                    onClick={() => void link(b)}>{busy === b.documentId ? 'Linking…' : 'Link'}</button>}
            </div>
          )
        })}
      </div>
      {said && <p className="assetd-meta" role="status">{said}{busy && waited >= 3 ? ` Napkin is still sending it (${waited} s).` : ''}</p>}
      <p className="hint">{k.foot}</p>
    </section>
  )
}
