// Assets and characters (ui-behaviour 3.18; mock production-new-ui-v2 "assets" and "character"): a library
// opened on purpose from the bar's Assets button, so it lives in the canvas's Booth (the Booth rule, Shrey
// 2026-11-17). Tabs: This project (the named references as tiles by role, Unused pictures with Clean up),
// Team library (the agency's shelf, Bring in / Update), Upload, and From Napkin. A tile opens its character
// in the Booth (Assets › @name): views, Make the other views, its role, Use it, Publish.

import { useEffect, useState } from 'react'
import { useDoc, useServices, useUi } from '../../app/context'
import type { CanvasController } from '../../canvas/controller'
import { AGENCY_SHELF, type KeyEntry, type LibraryIndex, type RefRole } from '../../contracts/types'
import { systemUpdate } from '../../doc/store'
import { sweep, unused } from '../../doc/gc'
import { deleteBlob } from '../../lib/blobs'
import { keyNamed, keysList, refsList } from '../../model/selectors'
import { useBlobUrl } from '../hooks'
import { InlineConfirm } from '../Undo'
import { CharacterCard } from './CharacterCard'
import type { AssetsTab } from '../chrome/panels'
import type { NodeEnv } from '../../canvas/nodes/nodes'
import { roleWord } from '../../canvas/naming'
import { BriefsFromNapkin } from '../../brief/FromNapkin'
import { useFrameLibrary } from '../shell/frameData'
import './assets.css'

type Tab = AssetsTab
const TABS: { id: Tab; label: string }[] = [
  { id: 'project', label: 'This project' }, { id: 'library', label: 'Team library' }, { id: 'upload', label: 'Upload' }, { id: 'napkin', label: 'From Napkin' },
]
const errText = (e: unknown) => (e instanceof Error ? e.message : 'That did not work. Try again.')
const GROUPS: { title: string; roles: RefRole[] | 'other' }[] = [
  { title: 'Characters', roles: ['character'] }, { title: 'Locations', roles: ['location'] }, { title: 'Products', roles: ['product'] }, { title: 'References', roles: 'other' },
]

export function AssetsLibrary({ ctrl, env, tab: firstTab, ask = 0, onClose, onPicture, onCanvas, onScript }: {
  ctrl: CanvasController | null
  /** The canvas and store, to place a linked brief; null until the canvas is mounted. */
  env?: NodeEnv | null
  /** The tab to open on (Link a brief… opens From Napkin). */
  tab?: AssetsTab | null
  /** Each ask to open on `tab` (panels.assetsAsk): a new one opens that tab, closing a character card. */
  ask?: number
  /** "← Canvas" and ×: the library closes, the Booth with it. */
  onClose: () => void
  /** Upload: pictures onto the canvas, and a PDF or a text file as a Document node (features/claude-layer.clan item 5).
   *  Resolves what could not be added, in words. */
  onPicture: () => void | Promise<string[] | void>
  /** The pictures on the canvas now (Clean up keeps them). */
  onCanvas: string[]
  /** "Type @name in the script": opens the Script editor. */
  onScript: () => void
}) {
  const doc = useDoc()
  const ui = useUi()
  const [tab, setTab] = useState<Tab>(firstTab ?? 'project')
  const [query, setQuery] = useState('')
  const [uploadNote, setUploadNote] = useState<string[]>([])
  const [card, setCard] = useState<string | null>(null)
  // Opened again for a tab (Link a brief… while the library is open, even on the same tab or over a character's
  // card: UAT round 4 S2-5): that tab, the card closed.
  const [asked, setAsked] = useState(`${firstTab ?? ''}:${ask}`)
  if (`${firstTab ?? ''}:${ask}` !== asked) {
    setAsked(`${firstTab ?? ''}:${ask}`)
    if (firstTab) {
      setTab(firstTab)
      setCard(null)
    }
  }
  const keys = keysList(doc)
  const q = query.trim().toLowerCase()
  const shown = keys.filter((k) => !q || k.key.includes(q))
  const open = card ? keys.find((k) => k.key === card) : undefined
  if (open) return <CharacterCard k={open} ctrl={ctrl} onBack={() => setCard(null)} onClose={onClose} onScript={onScript} />
  return (
    <div className="assets-lib" aria-label="Assets">
      <div className="sp-crumb"><button type="button" onClick={onClose}>← Canvas</button><span>›</span><b>Assets</b>
        <button type="button" className="x" aria-label="Close the assets" title="Close (Esc)" onClick={onClose}>×</button></div>
      <div className="seg-row assetd-tabs" role="tablist" aria-label="Where from">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} aria-pressed={tab === t.id} title={t.label} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>
      {tab === 'project' && (
        <>
          <label className="assetd-search">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="6" cy="6" r="4.3" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M9.3 9.3 L12.5 12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
            <input aria-label="Search pictures, characters, places" placeholder="Search pictures, characters, places" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          </label>
          {!keys.length && <p className="hint">Name a picture on the canvas (select it, then Name…) to keep it here. Your script uses the names.</p>}
          {GROUPS.map((g) => {
            const mine = shown.filter((k) => (g.roles === 'other' ? !['character', 'location', 'product'].includes(k.role) : g.roles.includes(k.role)))
            if (!mine.length) return null
            return (
              <section key={g.title} className="bsec">
                <h4>{g.title} · {mine.length}{g.roles !== 'other' && g.roles.includes('character') && <span className="r"><button type="button" className="side-link" onClick={() => setCard(mine[0].key)}>Open @{mine[0].key}</button></span>}</h4>
                <div className="agrid">{mine.map((k) => <KeyTile key={k.key} k={k} onOpen={() => setCard(k.key)} />)}</div>
              </section>
            )
          })}
          <CleanUp onCanvas={onCanvas} />
          <p className="hint">Drag a picture onto the canvas, or type @ in the script or a shot to use it. Click one to open it.</p>
        </>
      )}
      {tab === 'library' && ctrl && <Library ctrl={ctrl} />}
      {tab === 'upload' && (
        <>
          <div className="drop">Pick a picture, a PDF or a text file. A picture goes on the canvas (on a board it takes the board's role); a PDF or a text file becomes a Document node that Nell reads, used once you link it.</div>
          <button type="button" className="btn-rect wide" onClick={() => { setUploadNote([]); void Promise.resolve(onPicture()).then((r) => setUploadNote(r ?? []), (e) => setUploadNote([e instanceof Error ? e.message : String(e)])) }}>Choose files…</button>
          <p className="hint">A Word file? Save it as a PDF first.</p>
          {uploadNote.map((n) => <p key={n} className="hint doc-refused" role="alert">{n}</p>)}
        </>
      )}
      {tab === 'napkin' && <FromNapkinTab env={env ?? null} />}
      <div className="assetd-foot">{ui.me?.team ? `Shared with everyone at ${ui.me.team}` : 'Your library is yours until you sign in with your agency'}</div>
    </div>
  )
}

/** From Napkin, with the film's client (the library's, else the project's own record): the documents listed are this client's. */
function FromNapkinTab({ env }: { env: NodeEnv | null }) {
  const { client } = useFrameLibrary()
  const own = useDoc().project?.client_id
  return <BriefsFromNapkin env={env} clientId={client?.id ?? own ?? null} clientName={client?.name} />
}

/** One named reference as a tile: its front (or first) picture, @name, what it is and how many views. */
function KeyTile({ k, onOpen }: { k: KeyEntry; onOpen: () => void }) {
  const doc = useDoc()
  const refs = refsList(doc).filter((r) => r.key === k.key)
  const pic = refs.find((r) => r.variant === 'front') ?? refs[0]
  const url = useBlobUrl(pic?.asset)
  return (
    <button type="button" className="a" onClick={onOpen} title={`@${k.key}: open its card (views, voice, wardrobe, where it is used)`}>
      {url ? <img src={url} alt="" /> : <span className="a-empty" />}
      <span>@{k.key}</span>
      <small>{roleWord(k.role)} · {refs.length} {refs.length === 1 ? 'view' : 'views'}{k.library ? ` · v${k.library.ver}` : ''}</small>
    </button>
  )
}

function CleanUp({ onCanvas }: { onCanvas: string[] }) {
  const { doc: docStore, project } = useServices()
  const [cleaning, setCleaning] = useState<string[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const start = () => {
    setNote(null)
    const gone = unused(docStore.get(), onCanvas)
    if (!gone.length) return setNote('Nothing to clean up: every picture is still in use.')
    setCleaning(gone)
  }
  const clean = async (gone: string[]) => {
    setCleaning(null)
    await systemUpdate(docStore, (d) => sweep(d, gone), 'clean up')
    // Blobs are shared by every project: a picture another project still uses keeps its bytes.
    await Promise.all(gone.filter((sha) => !project.usedElsewhere(sha)).map((sha) => deleteBlob(sha)))
    setNote(`Removed ${gone.length} unused ${gone.length === 1 ? 'picture' : 'pictures'}.`)
  }
  return (
    <section className="assetd-clean bsec" aria-label="Unused pictures">
      {/* Its own labelled place, not a lone button under the last group (live test 2026-11-16). */}
      <h4>Unused pictures<span className="r"><button type="button" className="side-link" onClick={start} title="Remove pictures nothing uses any more">Clean up</button></span></h4>
      <p className="hint">Pictures nothing uses any more stay in this browser until you clean them up.</p>
      {cleaning && <InlineConfirm text={`Remove ${cleaning.length} unused ${cleaning.length === 1 ? 'picture' : 'pictures'} from this browser? Named images and anything on the canvas or in the storyboard stay.`} yes="Remove" onYes={() => void clean(cleaning)} onNo={() => setCleaning(null)} />}
      {note && <span className="assetd-meta">{note}</span>}
    </section>
  )
}

function Library({ ctrl }: { ctrl: CanvasController }) {
  const { relay } = useServices()
  const doc = useDoc()
  const [index, setIndex] = useState<LibraryIndex | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    relay.library(AGENCY_SHELF).then(setIndex, (e) => setError(errText(e)))
  }, [relay])
  const importKey = async (key: string) => {
    setBusy(key)
    setError(null)
    try {
      await ctrl.importEntry(await relay.libraryEntry(key, undefined, AGENCY_SHELF))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="assetd-body">
      {error && <div role="alert" className="assetd-error">{error}</div>}
      {!index && !error && <p className="assetd-empty">Loading…</p>}
      {index && !index.keys.length && <p className="assetd-empty">Nothing yet. Publish a reference from This project to use it in your other projects.</p>}
      {index?.keys.map((k) => {
        const mine = keyNamed(doc, k.key)
        const newer = mine?.library && mine.library.ver < k.ver
        return (
          <div key={k.key} className="assetd-key">
            <div className="assetd-thumbs"><LibraryCover url={k.cover?.url} sha={k.cover?.sha256} /></div>
            <div className="assetd-keytext">
              <span className="pt-ref">@{k.key}</span>
              <span className="assetd-meta">v{k.ver} · published by @{k.by}{k.variants?.length ? ` · ${k.variants.length} views` : ''}</span>
              <span className="assetd-actions">
                <button type="button" className="btn xs" disabled={!!busy || (!!mine?.library && !newer)} onClick={() => void importKey(k.key)}>
                  {busy === k.key ? 'Bringing in…' : mine?.library ? (newer ? `Update to v${k.ver}` : 'Up to date') : mine ? 'Bring in (replaces yours)' : 'Bring in'}
                </button>
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function LibraryCover({ url, sha }: { url?: string; sha?: string }) {
  const local = useBlobUrl(sha)
  return <span className="assetd-thumb">{(local ?? url) && <img src={local ?? url} alt="" />}</span>
}
