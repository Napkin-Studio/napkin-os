// The Booth on a selected Brief node (features/brief-node.clan; mock production-new-ui-v2 brief-node and
// brief-diff): the source card with Open in Brief Maker, the whole spine read-only with where each line came
// from (ⓘ), what the brief feeds, and the person's calls: Check for a newer version (then Update to vN or
// Keep vN, with what changed), and Unlink. Nothing re-runs by itself. A Territories or Ideation node shows its route (campaign)
// first, then the brief it carries; Open in and Check go to the document's library path (features/pt-upstream-node-open.clan).

import { useState } from 'react'
import { useDoc, useServices } from '../app/context'
import { feedLabel } from './feedWords'
import { updateDoc } from '../doc/store'
import { briefFeeds, briefNotice, keepVersion, takeNewer, type BriefNotice } from './model'
import { osBriefSource, type BriefSource } from './os'
import { documentPath, useUpstreamPaths, type UpstreamPaths } from './openPath'
import { RoutePictures, RouteRows } from './RouteCard'
import { routeNoun, routesAppName } from './routes'
import { NodePlate } from './NodePlate'
import { nodeTool } from './nodeTool'
import { ResearchReport } from './ResearchCard'
import { projectSpine, spineLines } from './spine'

const OS = osBriefSource()

/** What the Booth calls a node a Research node feeds: background for its jobs (it is never the node's brief). */
function researchFeedLabel(kind: string): { title: string; sub: string } {
  const title = feedLabel(kind as Parameters<typeof feedLabel>[0]).title
  return { title, sub: kind === 'script' ? 'Linked: background for its jobs, carried on to its storyboard and film' : 'Linked straight: background for its jobs' }
}

export function BriefBooth({ briefId, onClose, src = OS, paths: given }: { briefId: string; onClose: () => void; src?: BriefSource; paths?: UpstreamPaths | null }) {
  const doc = useDoc()
  const { doc: store } = useServices()
  // Where its document opens and is read: the library path (brief/openPath.ts), never a spun-off node's manifest id.
  const known = useUpstreamPaths()
  const paths = given !== undefined ? given : known
  const [notice, setNotice] = useState<BriefNotice | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const b = doc.briefs?.[briefId]
  if (!b) return null
  const v = b.source.version
  const route = b.route
  const path = documentPath(b, paths)
  // A route node says its own tool: Territories, or Ideation for a board's campaign (features/pt-upstream-node-open.clan).
  const app = route ? routesAppName(b.source.app_id) : null
  // A Research node (features/pt-upstream-node-open.clan): the Research Tool's report, background for the jobs it feeds.
  const research = b.research
  const kind = app ?? (research ? 'Research' : 'Brief')
  const lines = spineLines(b.spine, b.confidential)
  const feeds = briefFeeds(doc, briefId)
  const after = notice ? projectSpine(notice.read.data).spine : null
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setSaid(null)
    try { await fn() } catch (e) { setSaid(e instanceof Error ? e.message : 'That did not work. Try again.') } finally { setBusy(false) }
  }
  const check = () => run(async () => {
    if (!path) return
    const now = await src.read(path)
    const n = briefNotice(b, now)
    setNotice(n)
    if (!n) setSaid(b.source.kept === now.dataSha256 ? `${research ? 'The Research Tool' : 'Brief Maker'} still has the version you kept v${v} over.` : `This is the newest version: v${v}.`)
  })
  const unlink = () => run(() => updateDoc(store, (d) => {
    for (const [id, l] of Object.entries(d.links ?? {})) if (l.from.kind === 'brief' && l.from.id === briefId) delete d.links[id]
  }, `unlink the ${research ? 'research' : 'brief'} ${b.title}`, `The person unlinked it: what it fed no longer gets the ${research ? 'research' : 'brief'}`))
  const show = (text: string | undefined, items: string[] | undefined) =>
    items ? <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <span>{text}</span>
  return (
    <div className="bb" data-brief-booth={briefId}>
      <div className="sp-crumb"><button type="button" onClick={onClose}>← Canvas</button><span>›</span><b>{kind}</b>{notice && notice.read.version !== v && <><span>›</span><b>v{v} → v{notice.read.version}</b></>}
        <button type="button" className="x" onClick={onClose} title="Back (Esc)" aria-label={`Close the ${kind.toLowerCase()}`}>×</button></div>
      <div className={`bb-src${route ? ' route' : ''}${research ? ' rs-src' : ''}`}><NodePlate tool={nodeTool(b)} />
        <span className="t"><b>{route ? `${route.name}` : b.title || kind}</b><small>{route ? `${app} · ${b.title} · v${route.version ?? 1} · frozen here` : research ? `Research${research.client ? ` · ${research.client}` : ''} · v${v} · frozen here` : `Brief Maker · v${v} · frozen here`}</small></span>
        {path && <a className="sp-btn" href={src.openUrl(path)} target="_blank" rel="noreferrer">Open in {app ?? (research ? 'Research' : 'Brief Maker')} ↗</a>}</div>
      {notice && after ? (
        <div className="bb-sec">
          <div className="bb-changed" role="status"><b>{notice.text}</b><span className="bb-hint">{notice.detail}</span></div>
          {!research && <h4>Changed · {notice.changes.length}</h4>}
          {notice.changes.map((part) => {
            const was = lines.find((l) => l.part === part)
            const now = spineLines(after).find((l) => l.part === part)
            return (
              <div key={part} className="spine-row"><span className="lbl">{was?.label ?? now?.label ?? part}</span>
                <span>{was && <del>{was.text ?? was.items?.join(' · ')}</del>}{was && now && <br />}{now && <ins>{now.text ?? now.items?.join(' · ')}</ins>}</span><span /></div>
            )
          })}
          <p className="bb-hint">{research ? 'If you update, the jobs it feeds read the newer research from then on. Nothing re-runs by itself.' : 'If you update, what this brief feeds is marked to update; the Director agent proposes the changes. Nothing re-runs by itself.'}</p>
          <div className="bb-acts">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run(async () => { await takeNewer(store, briefId, notice.read); setNotice(null); setSaid(`${notice.read.version === v ? 'Updated' : `Updated to v${notice.read.version}`}.${research ? '' : ' What it feeds is marked to update.'}`) })}>{notice.read.version === v ? 'Update' : `Update to v${notice.read.version}`}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => { await keepVersion(store, briefId, notice.read); setNotice(null); setSaid(`Kept v${v}; recorded in Decisions.`) })}>Keep v{v}</button>
          </div>
        </div>
      ) : (
        <>
        {route && (
          // The campaign first, then the brief it carries (Shrey 2026-12-11): the card's own rows and pictures, whole.
          <div className="bb-sec">
            <h4>The {routeNoun(b.source.app_id)} <span className="r">frozen copy · read-only</span></h4>
            <div className="bb-route">
              <RouteRows route={route} />
              <RoutePictures pictures={route.pictures ?? []} max={8} />
            </div>
          </div>
        )}
        {research ? <ResearchReport node={b} /> : <div className="bb-sec">
          <h4>{route ? 'The brief it carries' : 'The spine'} <span className="r">read-only · ⓘ shows where a line came from</span></h4>
          {lines.map((l) => (
            <div key={l.part} className="spine-row"><span className="lbl">{l.label}</span>
              {l.confidential ? <span className="faint">Confidential: kept out of Napkin’s own records</span> : show(l.text, l.items)}
              <button type="button" className="src-mini" aria-label={`Where ${l.label} came from`} title={`${l.label} · ${b.title} v${v} · Brief Maker, taken ${b.source.at.slice(0, 10)}`}>ⓘ</button></div>
          ))}
        </div>}
        </>
      )}
      <div className="bb-sec">
        <h4>Feeds</h4>
        {feeds.length ? feeds.map((f) => {
          const w = research ? researchFeedLabel(f.kind) : feedLabel(f.kind)
          return <div key={`${f.kind}:${f.id}`} className="brow"><span className="t"><b>{w.title}</b><small>{w.sub}</small></span></div>
        }) : <p className="bb-hint">Not linked yet: drag from its port into a Script (the script, its storyboard and film read it) or a Set (its Producer reads it{research ? ' as background' : ''}).</p>}
        {research
          ? <p className="bb-hint"><b>What a job reads from it:</b> the headline and the findings kept here (verified and proposed; never rejected), as a background document, the way a linked PDF goes, within each job’s budget for background. Never the facts or their sources. It never blocks a job or asks.</p>
          : <p className="bb-hint">The Director agent gets this spine with every job it plans, and a Set’s Producer with every ask. The Review agent only flags a broken mandatory or don’t in Decisions, with an amber mark on the cut or size; it never blocks or asks.</p>}
      </div>
      {said && <p className="bb-hint" role="status">{said}</p>}
      <div className="bb-acts">
        {!route && <button type="button" className="sp-btn" disabled={busy || !path} title={path ? undefined : `Napkin has not said where this ${research ? 'research' : 'brief'} is yet, so it cannot be checked. Open the project from Napkin.`} onClick={() => void check()}>Check for a newer version</button>}
        {feeds.length > 0 && <button type="button" className="sp-btn" disabled={busy} onClick={() => void unlink()}>Unlink</button>}
      </div>
    </div>
  )
}
