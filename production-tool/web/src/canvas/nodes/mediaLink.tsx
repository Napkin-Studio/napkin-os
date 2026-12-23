// Linking a media file where it has two uses, and the files a drop could not add (features/pt-media-inputs.clan part 1;
// mock pt-media-inputs-v1 05, 05b and 09). Motion and a voice go as themselves to
// the models that take them and as words to the rest, and the choices say so plainly.

import { useEffect, useState } from 'react'
import { keepInside, roleWords, targetName, usesOf } from './mediaWords'
import { useConfig, useDoc } from '../../app/context'
import { AskAbout } from './AskAbout'
import type { CanvasElement } from '../core/canvasAdapter'
import type { LinkRole } from '../core/links'
import type { MediaKind } from '../../contracts/types'
import { mediaOfElement, type MediaRefusal } from '../../doc/media'

const RoleIcon = ({ role, kind }: { role: LinkRole; kind: MediaKind }) => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {role === 'input' && kind === 'audio' ? <><path d="M5 4h14v16H5z" /><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4" /></>
      : role === 'input' ? <><rect x="4" y="5" width="16" height="14" rx="2" /><circle cx="9.5" cy="10" r="1.5" /><path d="M20 16l-5-5-8 8" /></>
      : role === 'motion' ? <><rect x="3" y="6" width="13" height="12" rx="2" /><path d="M16 10.5l5-3v9l-5-3z" /></>
        : role === 'like' ? <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>
        : role === 'track' ? <path d="M3 12h1M6 9v6M9 6v12M12 9v6M15 4v16M18 8v8M21 11v2" />
          : <><path d="M4 10v4h4l5 4V6L8 10z" /><path d="M16 9a4 4 0 0 1 0 6" /></>}
  </svg>
)

/** Which use a media file is linked with (mock 05): the uses it has here, the first lit; ↑↓ move, Enter links, Esc or
 *  Cancel leave it unlinked. A sound to put in the ad asks what it is and when it plays (features/audio-inputs.clan). While the link is written it says so; a refusal stays on the sheet with its reason. */
export function RolePick({ at, from, to, roles: may, onPick, onCancel }: {
  at: { x: number; y: number }; from: CanvasElement; to: CanvasElement; roles: LinkRole[]
  onPick: (role: LinkRole, about?: string) => Promise<boolean>; onCancel: () => void
}) {
  const doc = useDoc()
  const { config } = useConfig()
  const sound = config.flags.sound === true
  const [asking, setAsking] = useState(false)
  const [hl, setHl] = useState(0)
  const [busy, setBusy] = useState<LinkRole | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const m = doc.media?.[mediaOfElement(from) ?? '']
  const roles = usesOf(m, may, sound)
  const pick = (role: LinkRole, about?: string) => {
    if (busy) return
    if (role === 'track' && sound && about === undefined) return setAsking(true)
    setBusy(role)
    setFailed(null)
    void onPick(role, about).then((ok) => { if (!ok) setFailed('Not linked: see why beside it') }, () => setFailed('Not linked: try again')).finally(() => setBusy(null))
  }
  useEffect(() => {
    if (asking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setHl((h) => (h + (e.key === 'ArrowDown' ? 1 : roles.length - 1)) % roles.length)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        pick(roles[hl])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  if (!m) return null
  return (
    <div className="mf-pop pt-panel" role="dialog" aria-label={`Link ${m.file_name} as`} style={{ left: at.x + 14, top: at.y - 20 }} ref={keepInside}
      onPointerDown={(e) => e.stopPropagation()}>
      <div className="mf-ph">Link <b>{m.file_name}</b> into <b>{targetName(doc, to)}</b>{asking ? '' : ' as'}</div>
      {asking ? <AskAbout into={(to.customData as { kind?: string } | undefined)?.kind} busy={!!busy} onPut={(about) => pick('track', about)} onBack={() => setAsking(false)} /> : roles.map((r, i) => {
        const w = roleWords(r, m, sound)
        return (
          <button key={r} type="button" className={`mf-choice ${i === hl ? 'hl' : ''}`} aria-busy={busy === r} disabled={!!busy && busy !== r}
            onMouseEnter={() => setHl(i)} onClick={() => pick(r)}>
            <span className="ic"><RoleIcon role={r} kind={m.kind} /></span>
            <b>{busy === r ? 'Linking…' : w.title}</b>
            <span>{w.does}</span>
            <small>{w.note}</small>
          </button>
        )
      })}
      {failed && <div className="mf-failed" role="alert">{failed}</div>}
      {!asking && <div className="mf-pf"><span className="k">↑↓ Enter</span><button type="button" className="btn sm ghost" onClick={onCancel}>Cancel</button></div>}
    </div>
  )
}

/** The files a drop could not add, each with why and what to do, and what it did add (mock 09). */
export function RefusedSheet({ at, items, added, onClose }: { at: { x: number; y: number }; items: MediaRefusal[]; added: string[]; onClose: () => void }) {
  const total = items.length + added.length
  return (
    <div className="mf-refused pt-panel" role="alertdialog" aria-label="Files not added" style={{ left: at.x, top: at.y }} ref={keepInside} onPointerDown={(e) => e.stopPropagation()}>
      <h5>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18h.01" /></svg>
        {items.length} of {total} {total === 1 ? 'file' : 'files'} {items.length === 1 ? "wasn't" : "weren't"} added
      </h5>
      <ul>
        {items.map((r) => (
          <li key={r.name + r.why}>
            <span className="ic">{r.tag}</span>
            <b>{r.name}{r.size ? ` · ${r.size}` : ''}</b>
            <span>{r.why}</span>
          </li>
        ))}
      </ul>
      <div className="ft">
        <span>{added.length ? `${added.join(' and ')} ${added.length === 1 ? 'was' : 'were'} added` : 'Nothing was added'}</span>
        <button type="button" className="btn sm" onClick={onClose} autoFocus>OK</button>
      </div>
    </div>
  )
}

