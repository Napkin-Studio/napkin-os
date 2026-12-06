// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The home when the host can list the library, chosen by the route: the desk
// (`#agency` and `#clients` are the one desk now: the agency home and the
// clients wheel folded into it, gaps.md §11), one client's page, or one
// tool's page for a client. Given its data and its doors; it fetches nothing
// but the registry's offers. The Launcher stays as the app library and the
// fallback.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ToolPage } from './ToolPage'
import type { Manage } from './useLanding'
import { agencySummary, newsOf, whoIs, type AgencySummary } from './model'
import { CLIENT_TOOL_ORDER, isRetired, itemsOfTool, liveTools, newDocHref, sendsToBrief, startsFromBrief, toolById, toolHref, toolOfApp, type Tool } from './tools'
import { visibleProductions } from '../nui/productionBlank'
import { useProductionBlank } from '../nui/useProductionBlank'
import { productionOn } from '../../host/http'
import { arrival, isTyping } from './keys'
import type { LandingData } from './store'
import { correctRoute, formatRoute, sameRoute, up, type Route } from '../route'
import { Desk } from '../nui/Desk'
import { ClientView } from '../nui/ClientView'
import type { BrandApi } from '../../host/brandClans'
import { TrashPage } from '../nui/TrashPage'
import { useTrashDesk } from '../nui/trashDesk'
import type { TrashApi } from '../../host/types'
import type { Facts } from '../nui/deskData'
import { useLensDots } from '../nui/lenses'
import { useDocCounts, useTerritoryCounts } from '../nui/useTerritoryCounts'
import { boardCount } from '../nui/territoryCounts'
import './landing.css'

const NONE: never[] = []

interface Props {
  route: Route
  data: LandingData
  go: (r: Route, replace?: boolean) => void
  /** Add a client; the sector typed is kept by the caller (deskData.setSector). */
  onAdd: (name: string, sector: string) => Promise<string | null>
  /** Rename, archive, restore and adopt; absent where the host cannot. */
  manage?: Manage
  /** Start a document of `appId` for a client. */
  onStart: (appId: string, clientId: string) => void
  onOpenDocument: (path: string) => void
  /** Read the studio again now; resolves when the new data is in. */
  onRefresh: () => Promise<void>
  /** What the desk read of recent documents (useDeskFacts). */
  facts?: Facts
  onOpenFile?: () => void
  onOffline?: () => void
  /** The Decisions drawer (the client page's record line opens it). */
  onDecisions?: () => void
  /** The Brand Clan operations of the shell's host (the client page's Brand Clans). */
  brand?: BrandApi
  /** The library's Trash (the host's); the ⋯ on documents, the Trash link and the Trash page need it. */
  trash?: TrashApi
}

export function LandingHome({ route, data, go, onAdd, manage, onStart, onOpenDocument, onRefresh, facts = {}, onOpenFile, onOffline, onDecisions, brand, trash }: Props) {
  const top = useRef<HTMLDivElement>(null)
  const [registryNote, setRegistryNote] = useState<string | null>(null)

  // Escape goes up one level (the desk stays), unless it is closing something of its own.
  const goRef = useRef(go)
  const routeRef = useRef(route)
  useEffect(() => { goRef.current = go; routeRef.current = route })
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || isTyping(e.target)) return
      const r = routeRef.current
      if ((r.level === 'agency' && !r.trash) || r.level === 'clients') return
      e.preventDefault()
      const u = up(r)
      goRef.current(u.level === 'clients' ? { level: 'agency' } : u)
    }
    document.addEventListener('keydown', onEsc)
    return () => document.removeEventListener('keydown', onEsc)
  }, [])

  // Each level's heading takes focus on arrival, so a keyboard or a screen reader lands on it.
  const key = formatRoute(route)
  useEffect(() => { top.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true }) }, [key])

  const who = whoIs(data.person)
  const summary = useMemo(() => agencySummary(data.clients, data.items, data.unassigned), [data])

  // A refresh that finds more needing the person, or a new failure, says so once (polite live region).
  const last = useRef<AgencySummary | null>(null)
  const [news, setNews] = useState('')
  useEffect(() => {
    const said = newsOf(last.current, summary)
    last.current = summary
    // The announcement is a reaction to the data that just arrived.
    if (said) setNews(said)
  }, [summary])
  const installed = useMemo(() => data.apps.map(app_id => ({ app_id })), [data.apps])
  // The Production Tool, when this server serves it to this person: Prod's tile opens /production.
  // null until the server has said: a link to Prod's page (#tool-<client>-prod, the Production Tool's All projects)
  // must not be corrected away while the answer is on its way (features/prod-gallery.clan).
  const [production, setProduction] = useState<boolean | null>(null)
  useEffect(() => { void productionOn().then(setProduction) }, [])
  const live = useMemo(() => liveTools(installed, production === true), [installed, production])
  // A tool with a page here: live, and not one that opens outside the shell for a client (none does now: Prod has its
  // page too, features/prod-gallery.clan).
  const routable = useCallback((id: string) => live.has(id) && toolHref({ id }, 'client') === null, [live])
  // Territories starts from a brief: with none of its documents, or from a "+", the client's Brief opens
  // and says so; nothing empty is made.
  const [fromBrief, setFromBrief] = useState<string | null>(null)
  const startFromBrief = (clientId: string) => {
    const brief = toolById('brief')!
    if (!live.has('brief')) { sayingSoon(brief); return }
    const to: Route = { level: 'tool', client: clientId, tool: 'brief' }
    setFromBrief(formatRoute(to))
    go(to)
  }
  // A tool's "+": Territories starts from a brief (above), Production starts its film on its own page (a full load), an app starts in the shell.
  const startNew = (t: Tool, clientId: string) => {
    if (isRetired(t.id, live)) return
    if (startsFromBrief(t)) { startFromBrief(clientId); return }
    const href = newDocHref(t, clientId)
    if (href) window.location.assign(href)
    else if (t.appId) onStart(t.appId, clientId)
  }

  const openTool = (clientId: string, t: Tool) => {
    const href = toolHref(t, clientId)
    if (href) window.location.assign(href)
    else if (sendsToBrief(t, data.items.filter(i => i.client?.id === clientId && toolOfApp(i.app_id)?.id === t.id).length)) startFromBrief(clientId)
    else go({ level: 'tool', client: clientId, tool: t.id })
  }

  const clientId = route.level === 'client' || route.level === 'tool' ? route.client : null
  const client = clientId ? data.clients.find(c => c.id === clientId) : undefined

  // The Trash, for the page that shows it: a client's page (its link and its ⋯) or the Trash page, a client's or the agency's.
  const refreshRef = useRef(onRefresh)
  useEffect(() => { refreshRef.current = onRefresh })
  const refreshed = useCallback(() => refreshRef.current(), [])
  const onTrashPage = (route.level === 'client' || route.level === 'agency') && route.trash === true
  const trashScope = route.level === 'client' ? (client ? client.id : undefined) : onTrashPage ? null : undefined
  const trashing = useTrashDesk(trashScope === undefined ? undefined : trash, trashScope ?? null, refreshed)

  // A client route must name a client that is here. One that is not (archived,
  // another studio's, mistyped) is corrected to the desk, and a tool that is not
  // live (Prod not served, an app not installed) to its client's page, so the bar,
  // the page and the URL agree. The data on screen may be a few seconds old, and
  // the client may be one just made, so an unknown one is looked for afresh once
  // before the route is corrected.
  const [checked, setChecked] = useState<string | null>(null)
  useEffect(() => {
    if (!clientId) return
    if (client) {
      if (production === null && route.level === 'tool' && route.tool === 'prod') return
      const fixed = correctRoute(route, { client: () => true, tool: routable })
      if (!sameRoute(fixed, route)) go(fixed, true)
      return
    }
    if (checked === clientId) {
      go(correctRoute(route, { client: () => false, tool: () => false }), true)
      return
    }
    let fresh = true
    void onRefresh().finally(() => { if (fresh) setChecked(clientId) })
    return () => { fresh = false }
  }, [clientId, client, route, go, checked, onRefresh, routable, production])

  // What the live region says: the level arrived at, or a word about a tool that is not here yet.
  const [soon, setSoon] = useState<{ key: string; text: string; n: number } | null>(null)
  const sayingSoon = (t: { full: string }) => setSoon(p => ({ key, text: `${t.full} is coming soon. It keeps its place.`, n: (p?.n ?? 0) + 1 }))
  const tool = route.level === 'tool' ? toolById(route.tool) : undefined
  const mine = client ? data.items.filter(i => i.client?.id === client.id) : []
  const ofTool = tool ? itemsOfTool(tool, mine) : []
  // Production's blank films (a new film nothing was added to) are not its work: read each, and leave them out.
  const blank = useProductionBlank(tool?.id === 'prod' ? ofTool : NONE)
  const inTool = tool?.id === 'prod' ? visibleProductions(ofTool, blank) : ofTool
  const lenses = useLensDots(tool?.id === 'research' ? inTool : NONE)
  const counts = useTerritoryCounts(tool?.id === 'territories' ? inTool : NONE)
  const boards = useDocCounts(tool?.id === 'ideation' ? inTool : NONE, boardCount)
  // a repeated word is still a change to the region, so it is said again
  const say = soon?.key === key ? soon.text + (soon.n % 2 ? '' : ' ') : arrival(route, {
    agency: who.agency, client: client?.name, tool: tool?.full, tools: CLIENT_TOOL_ORDER.length, open: inTool.length,
  })

  let body
  if (onTrashPage && trashing && (route.level === 'agency' || client)) {
    const back: Route = route.level === 'client' ? { level: 'client', client: route.client } : { level: 'agency' }
    body = <TrashPage client={route.level === 'client' ? client ?? null : null} agency={who.agency} desk={trashing.desk} state={trashing.state} onBack={() => go(back)} />
  } else if (clientId && client && route.level === 'tool' && tool && routable(tool.id)) {
    body = (
      <ToolPage
        client={client}
        tool={tool}
        items={inTool}
        onNew={() => startNew(tool, client.id)}
        onOpenItem={onOpenDocument}
        onBack={() => go({ level: 'client', client: client.id })}
        lenses={lenses}
        counts={counts}
        boards={boards}
        retired={isRetired(tool.id, live)}
        note={tool.id === 'brief' && fromBrief === key ? 'Territories starts from a brief. Open one, then Portals › Territories.' : undefined}
      />
    )
  } else if (clientId && client) {
    body = (
      <ClientView
        client={client}
        items={mine}
        facts={facts}
        live={live}
        onOpenItem={onOpenDocument}
        onNew={t => startNew(t, client.id)}
        onOpenTool={t => openTool(client.id, t)}
        onSoon={sayingSoon}
        onDecisions={onDecisions}
        brand={brand}
        trash={trashing ?? undefined}
        onOpenTrash={() => go({ level: 'client', client: client.id, trash: true })}
        onRename={manage ? name => manage.rename(client.id, name) : undefined}
        onArchive={manage ? async () => {
          const refused = await manage.archive(client.id)
          if (!refused) go({ level: 'agency' })
          return refused
        } : undefined}
      />
    )
  } else {
    // The desk (while a correction lands, it stands in).
    body = (
      <Desk
        data={data}
        facts={facts}
        live={live}
        first={who.first}
        manage={manage}
        onAdd={onAdd}
        onOpenClient={id => go({ level: 'client', client: id })}
        onOpenTool={(id, t) => openTool(id, t)}
        onSoon={sayingSoon}
        onOpenDocument={onOpenDocument}
        onOpenFile={onOpenFile}
        onOffline={onOffline}
        onSay={setRegistryNote}
      />
    )
  }

  return (
    <div className="nui-home" ref={top}>
      <p className="lc-sr" role="status" aria-live="polite" data-testid="live">{say}</p>
      <p className="lc-sr" role="status" aria-live="polite" data-testid="news">{news}</p>
      <p className="lc-sr" role="status" aria-live="polite" data-testid="registry-note">{registryNote}</p>
      {body}
    </div>
  )
}
