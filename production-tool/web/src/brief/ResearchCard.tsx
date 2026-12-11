// The Research node's card on the canvas (features/pt-upstream-node-open.clan; mock pt-research-node-v2, owner 2026-12-11: approved,
// "a little smaller"). The Research Tool's own look, its report sheet: paper, the ink band with the highlighter rule, mono labels,
// the headline in Geist and its findings as the report draws them (a proposed one in a dashed box, a verified one with its green
// tag). Research's plate is its tab. The whole report is in the Booth when the node is selected (ResearchReport).

import type { BriefNode } from '../contracts/types'
import { NodePlate } from './NodePlate'
import { keptFindings } from './research'
import './research.css'

export function ResearchCard({ node, openUrl, needs = false }: { node: BriefNode; openUrl?: string; needs?: boolean }) {
  const c = node.research
  if (!c) return null
  const v = node.source.version
  const kept = keptFindings(c)
  return (
    <div className="rs-card" data-brief={node.id} data-research={node.id}>
      <NodePlate tool="research" />
      {needs && <span className="bn-needs">Needs your call</span>}
      <div className="rs-cd-hd">
        <div className="rs-eyebrow">Research{c.client ? ` · ${c.client}` : ''}</div>
        <b className="rs-q">{node.title || 'Research'}</b>
        <span className="rs-meta" title="A copy of the research as it was at this version: it does not change when the research does">v{v} · frozen copy{c.pins ? ` · ${c.pins} facts pinned` : ''}</span>
      </div>
      <div className="rs-cd-bd">
        {c.headline ? <><div className="rs-h">Headline</div><p className="rs-headline">{c.headline}</p></> : <p className="rs-none">No report yet: open it in the Research Tool.</p>}
        {kept.slice(0, 2).map((f) => (
          <p key={f.n} className={`rs-fp s-${f.status}`}><span className="rs-st">{f.statement}</span> <span className="tag">Finding {f.n} · {f.status}</span></p>
        ))}
      </div>
      <div className="rs-cd-ft">
        <span>Frozen at v{v} · {kept.length} finding{kept.length === 1 ? '' : 's'}</span>
        {openUrl && <a className="rs-link" href={openUrl} target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()}>Open in Research ↗</a>}
      </div>
    </div>
  )
}

/** The Research node's report in its Booth, on the report's paper sheet (paper in the dark theme too, as the tool's own is). */
export function ResearchReport({ node }: { node: BriefNode }) {
  const c = node.research
  if (!c) return null
  const kept = keptFindings(c)
  const tag = (t?: string) => (t ? <> <span className="rp-tag">{t}</span></> : null)
  return (
    <div className="rs-sheet" data-research-report={node.id}>
      {c.headline && <><div className="rs-h">Headline</div><h2 className="rs-hl2">{c.headline}{tag(c.headline_tag)}</h2></>}
      {c.summary?.length ? <><div className="rs-h">Summary</div><ul className="rs-sum">{c.summary.map((l, i) => <li key={i}>{l.text}{tag(l.tag)}</li>)}</ul></> : null}
      {c.ask?.length ? (
        <div className="rs-sec">
          <div className="rs-eye">00 — The ask</div><h3>What the client asked</h3>
          <div className="rs-ask">{c.ask.map((a) => (
            <div key={a.label} className={`${a.wide ? 'w' : ''} ${a.label === 'The problem' ? 'hl' : ''}`.trim() || undefined}><span className="k">{a.label}{a.said && <em>{a.said}</em>}</span>{a.value}</div>
          ))}</div>
        </div>
      ) : null}
      {kept.length || c.rejected ? (
        <div className="rs-sec">
          <div className="rs-eye">Findings · {kept.length} kept{c.rejected ? ` · ${c.rejected} rejected, not carried` : ''}</div><h3>What it found</h3>
          {kept.map((f) => <p key={f.n} className={`rs-fp s-${f.status}`}>{f.statement} <span className="tag">Finding {f.n} · {f.status}</span></p>)}
        </div>
      ) : null}
      {c.sections?.length ? (
        <div className="rs-sec">
          <div className="rs-eye">The report · {c.sections.length} section{c.sections.length === 1 ? '' : 's'}</div><h3>Section by section</h3>
          {c.sections.map((s, i) => (
            <details key={i} className="rs-det">
              <summary>{s.eyebrow && <span className="rs-eye">{s.eyebrow}</span>}<b>{s.title}</b></summary>
              {(s.claims ?? []).map((l, j) => <p key={j} className="rs-p">{l.text}{tag(l.tag)}</p>)}
              {(s.gaps ?? []).map((g, j) => <div key={`g${j}`} className="rs-gap"><span className="gap-k">Gap</span><span>{g.text}{g.note && <> <span className="muted">{g.note}</span></>}</span></div>)}
            </details>
          ))}
          {c.not_researched?.map((n, i) => <p key={i} className="rs-behind">Not researched: {n}</p>)}
        </div>
      ) : null}
    </div>
  )
}
