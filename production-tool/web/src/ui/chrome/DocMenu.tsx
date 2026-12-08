// The film's menus in the OS frame (features/os-bar-portals.clan; docs/os-frame/BUILD-PLAN.md §2.6). They were one
// ▾ menu on the film's name (features/production-new-ui.clan); now:
//   ⋯ (part 'more'):  Open a file… · Rename · Duplicate · Save now · (the page's own rows) · Data sharing · Move to Trash…
//                     and New and All projects where the plate's card cannot hold them (no library: standalone dev)
//   Share ▾ (part 'share'): Download all media (zip) · Download a copy (.clan + assets) · Copy link · other formats
//   Continue in's rows are Portals' (New deck from this project, Link a brief…: ui/shell/FramePortals.tsx).
// Two-line rows as the mock's .pop .mi.

import { useRef, useState, type ReactNode } from 'react'
import { useDoc, useServices, useShell, useUi } from '../../app/context'
import { DataSharing } from '../DataSharing'
import { MenuItem } from '../Float'
import { saveTime, useSave } from '../useSave'
import { useProjectName } from '../useDownload'
import { exportBundle, download } from '../../export'
import { downloadAllMedia } from '../../media/download'
import { mediaItems, viewsOnCanvas } from '../../media/names'
import { idbGet } from '../../lib/idb'
import type { CanvasSnapshot } from '../../canvas/controller'
import { libraryHref } from '../shell/bar'
import { NodeIcon } from './Bar'
import { LinkIcon } from './MoreMenu'
import { TRASH_GO, TRASH_HINT, TRASH_LABEL, TRASH_SUB, trashQuestion } from '../../projects/deleteWords'
import { askAssign } from './handoffModel'

const SOON = 'Not in this version yet'

/** The menu's rows. `part`: ⋯ ('more') or Share ▾ ('share'). `page` is the open page's own rows (Script's Copy link
 *  to this, Shots from…), with its title. `card`: the plate's card holds New and All projects, so ⋯ does not. */
export function DocMenu({ close, page, part = 'more', card = false }: { close: () => void; page?: { title: string; head?: ReactNode; rows?: ReactNode }; part?: 'more' | 'share'; card?: boolean }) {
  const { project, doc: docStore } = useServices()
  const shell = useShell()
  // All projects is the studio's library (the tool has no list of its own); none when the tool runs on its own.
  const library = libraryHref()
  const saving = useSave()
  const ui = useUi()
  const name = useProjectName()
  const allow = ui.me?.allow
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  // All projects goes to the client's Production page in the studio: the client the film's record names, else the
  // one the library files it under, else the one this page was opened for; with none, the studio's landing.
  const allProjects = async () => {
    const client = docStore.get().project?.client_id || (await shell.clientOfOpen().catch(() => undefined)) || shell.deps.clientId
    location.assign(libraryHref(client) ?? library!)
  }
  const [sharing, setSharing] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const run = async (what: string, fn: () => Promise<string | null>) => {
    setBusy(what)
    setNote(null)
    try {
      const said = await fn()
      if (said) setNote(said)
      else close()
    } catch {
      setNote('That did not work. Try again.')
    } finally {
      setBusy(null)
    }
  }
  const openPicker = () => fileRef.current?.click()
  const picker = (
    <input ref={fileRef} type="file" hidden accept=".zip,.clan,application/zip,application/vnd.clan+zip" aria-label="Open a .clan file"
      onChange={(e) => {
        const f = e.target.files?.[0]
        e.target.value = ''
        if (f) void run('open', async () => { await shell.openFile(f, f.name); return null })
      }} />
  )
  const status = note && <div className="pt-menuhead" role="status">{note}</div>

  if (part === 'share') {
    return (
      <div className="dm-sub" data-view="share">
        <ShareRows busy={busy} run={run} />
        {status}
      </div>
    )
  }

  return (
    <>
      {!card && <MenuItem icon="+" hint="A blank canvas" onSelect={() => { close(); void shell.newProject() }}>New</MenuItem>}
      <MenuItem icon="↥" disabled={!!busy} hint="A .clan or an Export zip becomes a new project" onSelect={openPicker}>{busy === 'open' ? 'Opening…' : 'Open a file…'}</MenuItem>
      {library && !card && <MenuItem icon="▤" hint="Every project you can open, in the library" onSelect={() => { close(); void allProjects() }}>All projects</MenuItem>}
      {renaming !== null ? (
        <form className="pt-menuform" onSubmit={(e) => { e.preventDefault(); const n = renaming.trim(); if (n) void shell.rename(project.id, n).then(close, () => setNote('Could not rename it. Try again.')); else setRenaming(null) }}>
          <input className="input" autoFocus onFocus={(e) => e.currentTarget.select()} aria-label="The project's name" value={renaming} maxLength={120} onChange={(e) => setRenaming(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null) } }} />
          <button type="submit" className="btn sm">Rename</button>
        </form>
      ) : <MenuItem icon="✎" onSelect={() => setRenaming(name ?? '')}>Rename</MenuItem>}
      <MenuItem icon="⧉" disabled={!!busy} hint="Opens the copy" onSelect={() => void run('dup', async () => {
        // The copy is made from the saved project (shell.duplicate closes this one first), then opened.
        const copy = await shell.duplicate(project.id)
        await shell.open(copy.id)
        return null
      })}>{busy === 'dup' ? 'Duplicating…' : 'Duplicate'}</MenuItem>
      {saving.can && (
        <MenuItem icon="⤒" hint={saving.state.kind === 'saved' ? `Ctrl+S · saved ${saveTime(saving.state.at)}` : saving.state.kind === 'failed' ? 'Ctrl+S · the last save failed' : 'Ctrl+S'}
          disabled={saving.state.kind === 'saving'} onSelect={() => { close(); void saving.save() }}>
          {saving.state.kind === 'saving' ? 'Saving…' : 'Save now'}
        </MenuItem>
      )}
      {saving.can && shell.deps.server?.signedIn && (
        <MenuItem icon="→" hint="Hand it to someone: they see it under Assigned to me in Napkin Studio" onSelect={() => { close(); askAssign() }}>Assign…</MenuItem>
      )}
      {page && (page.head || page.rows) && (
        <>
          <div className="pt-menusep" />
          <div className="fhead">{page.title}</div>
          {page.head && <div className="pt-morehead">{page.head}</div>}
          {page.rows}
        </>
      )}
      <div className="pt-menusep" />
      {allow && <MenuItem icon="⇄" hint="Who receives what your agency puts in" onSelect={() => setSharing(true)}>Data sharing</MenuItem>}
      {deleting ? (
        <div className="pt-menuhead" role="alertdialog" aria-label={trashQuestion(name ?? 'this project')}>
          <b>{trashQuestion(name ?? 'this project')}</b> {TRASH_SUB}
          <span className="pt-menuacts">
            <button type="button" className="btn sm danger" autoFocus onClick={() => { close(); void shell.remove(project.id).catch(() => undefined) }}>{TRASH_GO}</button>
            <button type="button" className="btn sm ghost" onClick={() => setDeleting(false)}>Cancel</button>
          </span>
        </div>
      ) : <MenuItem icon="×" danger hint={TRASH_HINT} onSelect={() => setDeleting(true)}>{TRASH_LABEL}</MenuItem>}
      {status}
      {picker}
      {sharing && allow && <DataSharing allow={allow} onClose={() => { setSharing(false); close() }} />}
    </>
  )
}

/** Share ▾: every way the film leaves the tool. Production has no film PDF, so its first row is the media (D3,
 *  docs/os-frame/BUILD-PLAN.md §7); then a copy of the project, the link, and the formats not built yet, said so. */
function ShareRows({ busy, run }: { busy: string | null; run: (what: string, fn: () => Promise<string | null>) => Promise<void> }) {
  const { doc: docStore, project } = useServices()
  const doc = useDoc()
  const name = useProjectName()
  // What the zip holds (media/names.ts), not every asset: masks and drawings are not media (UAT round 1: "34 files", 29 in the zip).
  const files = mediaItems(doc, name).length
  return (
    <>
      <MenuItem icon={<ExportIcon kind="zip" />} disabled={!!busy} hint={`${files} files`} onSelect={() => void run('media', async () => {
        const canvas = await idbGet<CanvasSnapshot>('kv', project.canvasKey).catch(() => undefined)
        const r = await downloadAllMedia(docStore.get(), name, viewsOnCanvas(docStore.get(), canvas?.elements ?? []))
        if (!r.packed) return 'Nothing to save in this browser'
        return r.missing ? `Saved ${r.packed} · ${r.missing} not in this browser` : null
      })}>{busy === 'media' ? 'Packing…' : 'Download all media (zip)'}</MenuItem>
      <MenuItem icon={<ExportIcon kind="clan" />} disabled={!!busy} hint="The project as .clan + assets: anyone with Napkin can open it" onSelect={() => void run('clan', async () => {
        const { blob, name: file } = await exportBundle(docStore, project.canvasKey, name)
        download(blob, file)
        return null
      })}>{busy === 'clan' ? 'Packing…' : 'Download a copy'}</MenuItem>
      <MenuItem icon={<LinkIcon />} hint="Opens for people at your agency who can see the film" onSelect={() => void run('link', () => copyLink(location.href))}>Copy link</MenuItem>
      <div className="pt-menusep" />
      <div className="fhead">Other formats</div>
      <MenuItem icon={<NodeIcon kind="script" size={16} />} disabled hint={`${SOON} · the Script editor exports PDF and Fountain`} onSelect={() => {}}>Script as PDF</MenuItem>
      <MenuItem icon={<NodeIcon kind="script" size={16} />} disabled hint={SOON} onSelect={() => {}}>Script as Fountain</MenuItem>
      <MenuItem icon={<NodeIcon kind="storyboard" size={16} />} disabled hint={SOON} onSelect={() => {}}>Storyboard as PDF</MenuItem>
      <MenuItem icon={<ExportIcon kind="publish" />} disabled hint="Publish a reference from Assets" onSelect={() => {}}>Publish selected to team library</MenuItem>
    </>
  )
}

async function copyLink(url: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(url)
    return 'Link copied'
  } catch {
    return 'Copy the address bar'
  }
}

function ExportIcon({ kind }: { kind: 'zip' | 'clan' | 'publish' }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flexShrink: 0 }}>
      {kind === 'zip' && <><rect x="2.5" y="2" width="11" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M8 5v5M5.8 8 L8 10.2 L10.2 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></>}
      {kind === 'clan' && <path d="M8 1.8 L13.5 5 V11 L8 14.2 L2.5 11 V5 Z M2.5 5 L8 8.2 L13.5 5 M8 8.2 V14.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />}
      {kind === 'publish' && <><rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M8 11V5.5M5.8 7.6 L8 5.4 L10.2 7.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></>}
    </svg>
  )
}
