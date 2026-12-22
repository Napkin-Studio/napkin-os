// Assets › From Napkin (features/brief-node.clan; live test 2026-11-18: "you can link one later from Assets ›
// From Napkin" led to an empty tab). One place for what comes from the other tools (features/pt-from-napkin-any.clan;
// owner, UAT 2026-12-14: one button, three options): Brief · Research · Ideation board, each the agency's documents of that
// kind. This client's only (UAT 2026-12-21, #523: another client's briefs were one click from this client's canvas); other
// clients' come from the search or "Show … for all clients", as the shell's Link research has it, and linking one asks first.
// Link puts the node on the canvas beside the film's Script and links it in: a brief as its Brief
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

const KINDS: { id: NapkinKind; label: string; heading: string; many: string; plate: NodeTool; foot: string }[] = [
  { id: 'brief', label: 'Brief', heading: 'Briefs', many: 'briefs', plate: 'brief', foot: 'A linked brief is a frozen copy: it stays as it is until you update it from its Booth.' },
  { id: 'research', label: 'Research', heading: 'Research', many: 'research', plate: 'research', foot: 'A linked research is a frozen copy: jobs read its headline and kept findings as background.' },
  { id: 'board', label: 'Ideation board', heading: 'Ideation boards', many: 'Ideation boards', plate: 'ideation', foot: 'Each greenlit campaign comes as its own card, a frozen copy carrying the board’s brief and research.' },
]

type List = { items: OsBriefItem[]; empty?: string }

export function BriefsFromNapkin({ env, src: given, clientId, clientName, kind: firstKind = 'brief' }: {
  env: NodeEnv | null
  src?: BriefSource
  /** The film's client, when the library knows it: its documents are the ones listed. */
  clientId?: string | null
  clientName?: string
  /** The choice it opens on. */
  kind?: NapkinKind
}) {
  const doc = useDoc()
  const src = useMemo(() => given ?? pageBriefSource(), [given])
  const [offers, setOffers] = useState<boolean | null>(null)
  const [kind, setKind] = useState<NapkinKind>(firstKind)
  // Other clients' documents: only when the person looks for them, by a search or by asking for all.
  const [all, setAll] = useState(false)
  const [query, setQuery] = useState('')
  const [asking, setAsking] = useState<string | null>(null)
  // Each kind's list, read the first time it is chosen; a client learnt later reads them again.
  const listKey = clientId ?? ''
  const [lists, setLists] = useState<{ key: string; by: Record<string, List> }>({ key: listKey, by: {} })
  if (lists.key !== listKey) { setLists({ key: listKey, by: {} }); setAll(false); setQuery(''); setAsking(null) }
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
  const q = query.trim().toLowerCase()
  const at = lists.key === listKey ? lists.by : {}
  const mine = at[kind]
  const every = at[`${kind}:all`]
  const wide = all || !!q
  useEffect(() => {
    if (!offers) return
    let live = true
    const read = (as: string, everyone: boolean) => void briefChoices(src, kind, clientId, everyone)
      .then((got) => { if (live) setLists((l) => (l.key === listKey ? { key: l.key, by: { ...l.by, [as]: got } } : l)) })
    if (!mine) read(kind, false)
    if (wide && !every) read(`${kind}:all`, true)
    return () => { live = false }
  }, [offers, mine, every, wide, src, kind, clientId, listKey])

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
  const own = (b: OsBriefItem) => (b.client?.id ?? null) === (clientId ?? null)
  const here = clientName || 'this client'
  /** Another client's document asks before it is linked into this client's film. */
  const press = (b: OsBriefItem) => { if (clientId && b.client && !own(b)) setAsking(b.documentId); else void link(b) }
  const hit = (b: OsBriefItem) => !q || b.title.toLowerCase().includes(q) || (b.client?.name ?? '').toLowerCase().includes(q)
  // One list at a time: this client's (with the others that match a search under it), or everyone's.
  const list = all ? every : mine
  const rows = (list?.items ?? []).filter((b) => !all || hit(b))
  const others = !all && q ? every?.items.filter((b) => !own(b) && hit(b)) : undefined
  const show = (b: OsBriefItem) => {
    const els = elsOf(b.documentId)
    if (env && els.length) {
      env.canvas.select(els.map((e) => e.id))
      fitClear(env.canvas, els, { zoomFactor: 0.8 })
    }
  }
  const row = (b: OsBriefItem) => {
    const there = nodesOf(b.documentId).length > 0
    return (
      <div key={b.documentId} className="fn-row">
        <NodePlate tool={k.plate} />
        <span className="t"><b>{b.title}</b>{b.client ? <small>{b.client.name}</small> : wide && <small>No client</small>}
          {asking === b.documentId && <small className="fn-ask" role="alert">This is {b.client?.name ?? 'another client'}’s. Link it into {clientName ? `${clientName}’s` : 'this client’s'} film?</small>}</span>
        {there
          ? <button type="button" className="sp-btn" onClick={() => show(b)} title="On the canvas: show it">Show</button>
          : asking === b.documentId
            ? <>
                <button type="button" className="sp-btn" onClick={() => setAsking(null)}>Cancel</button>
                <button type="button" className="sp-btn" onClick={() => { setAsking(null); void link(b) }}>Link it</button>
              </>
            : <button type="button" className="sp-btn" disabled={!env || !!busy} title={env ? 'Put it beside the Script and link it in' : 'Open this project on the new canvas to link it'}
                onClick={() => press(b)}>{busy === b.documentId ? 'Linking…' : 'Link'}</button>}
      </div>
    )
  }
  return (
    <section className="bsec fn-briefs" aria-label="From Napkin">
      <div className="seg-row sm fn-kinds" role="group" aria-label="What to link">
        {KINDS.map((x) => (
          <button key={x.id} type="button" aria-pressed={kind === x.id} onClick={() => { setKind(x.id); setSaid(null); setAsking(null) }}>{x.label}</button>
        ))}
      </div>
      <h4>{k.heading} · {all ? 'all clients · ' : ''}{rows.length}</h4>
      {!list && <p className="hint" role="status">Looking in Napkin…</p>}
      {list && !rows.length && <p className="hint">{list.items.length ? `No ${k.many} match “${query.trim()}”.` : list.empty}</p>}
      <div className="fn-list">{rows.map(row)}</div>
      <div className="fn-other">
        <input className="input" type="search" value={query} placeholder={all ? 'Search by name or client' : `Search ${k.many} for other clients`} aria-label={all ? 'Search by name or client' : `Search ${k.many} for other clients`}
          onChange={(e) => { setQuery(e.target.value); setAsking(null) }} onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation() }} />
        <button type="button" className="side-link" onClick={() => { setAll(!all); setQuery(''); setAsking(null) }}>{all ? (clientId ? `Only ${here}` : 'Only those without a client') : `Show ${k.many} for all clients`}</button>
      </div>
      {!all && q && (
        <>
          <h4>Other clients · {others?.length ?? 0}</h4>
          {!every ? <p className="hint" role="status">Looking in Napkin…</p>
            : !others?.length && <p className="hint">{every.items.length || !every.empty ? `No other client’s ${k.many} match “${query.trim()}”.` : every.empty}</p>}
          <div className="fn-list">{(others ?? []).map(row)}</div>
        </>
      )}
      {said && <p className="assetd-meta" role="status">{said}{busy && waited >= 3 ? ` Napkin is still sending it (${waited} s).` : ''}</p>}
      <p className="hint">{k.foot}</p>
    </section>
  )
}
