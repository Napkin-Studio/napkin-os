// Attached documents reach Claude (features/claude-layer.clan item 5): the smallest real path. A PDF or a plain-text file
// added from the Assets drawer's Upload tab, or dropped on the canvas, becomes a documents[doc_…] entity and a Document
// node on the canvas. A text file is read here in the browser: its excerpt is the text cut at a sentence, no job and no
// Claude. A PDF gets one `read` job (Nell, relay docread.py), which lands its excerpt and page count (jobs/handlers.ts
// landRead). Once the node is linked into what a job is made from, the excerpt goes as background (jobs/context.ts
// documentItems). DOCX and web links are not read in this build: the drawer says to save a PDF.

import type { Id, InputMime, Mime, ProductionDocument } from '../contracts/types'
import { systemUpdate } from './store'
import type { DocumentStore } from './types'
import type { CanvasAdapter, CanvasElement, Pt } from '../canvas/core/canvasAdapter'
import { putBlob } from '../lib/blobs'
import { newId } from '../lib/ulid'
import type { Relay } from '../relay'
import type { JobRunner } from '../jobs/runner'

/** The largest PDF the relay takes (relay-api UploadRequest bytes) and the largest text file read here. */
export const PDF_MAX_BYTES = 32 * 1024 * 1024
export const TEXT_MAX_BYTES = 1024 * 1024
/** What the document keeps of a file (document.schema documents.excerpt). */
export const EXCERPT_MAX = 2000

/** The Document node's card on the canvas. */
export const DOC_CARD = { w: 280, h: 150 } as const

export type DocFileKind = 'pdf' | 'text' | 'docx'

/** What kind of document a file is, by its type or its name; null: not one (a picture, a clip, anything else). */
export function docFileKind(f: Pick<File, 'name' | 'type'>): DocFileKind | null {
  const name = f.name ?? ''
  if (f.type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  if (/\.docx$/i.test(name) || f.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx'
  if (f.type === 'text/plain' || f.type === 'text/markdown' || /\.(txt|md|fountain)$/i.test(name)) return 'text'
  return null
}

/** The document files among dropped or picked ones (pictures go their own way). */
export const documentFiles = (files: Iterable<File> | null | undefined): File[] => [...(files ?? [])].filter((f) => !!docFileKind(f))

/** Why a file cannot be added, in the person's words; undefined: it can. */
export function docRefusal(f: Pick<File, 'name' | 'type' | 'size'>): string | undefined {
  const kind = docFileKind(f)
  if (kind === 'docx') return `${f.name} is a Word file, which can't be read here yet. Save it as a PDF and add that.`
  if (kind === 'pdf' && f.size > PDF_MAX_BYTES) return `${f.name} is over 32 MB. Save the pages that matter as a smaller PDF.`
  if (kind === 'text' && f.size > TEXT_MAX_BYTES) return `${f.name} is over 1 MB of text. Keep the part that matters in a smaller file.`
  if (!kind) return `${f.name} is not a PDF or a text file.`
  return undefined
}

/** A document's title from its file name: "Brand book" from "Brand book.pdf". */
export function titleOf(fileName: string): string {
  const t = fileName.replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return (t || 'Document').slice(0, 120)
}

/** What a text file keeps: its words cut at a sentence (or a line end) before EXCERPT_MAX, else at a word. */
export function excerptOf(text: string, max = EXCERPT_MAX): string {
  const t = text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  if (t.length <= max) return t
  const head = t.slice(0, max)
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.lastIndexOf('\n'))
  if (end > max * 0.5) return head.slice(0, end + 1).trim()
  return `${head.slice(0, max - 1).replace(/\s+\S*$/, '')}…`
}

/** The canvas element that stands for a Document node, if `e` is one. */
export function documentOfElement(e: CanvasElement | undefined): Id | null {
  const c = e?.customData as { kind?: unknown; id?: unknown } | undefined
  return !e?.isDeleted && c?.kind === 'document' && typeof c.id === 'string' ? c.id : null
}

/** How a document reads on its card: "Nell is reading…", "Read · 12 pages", "Not read: <why>", "Not read yet". */
export function readLine(d: Pick<ProductionDocument, 'documents' | 'jobs'>, id: Id): string {
  const doc = d.documents?.[id]
  if (!doc) return ''
  if (doc.read.state === 'reading') return 'Nell is reading…'
  if (doc.read.state === 'read') return `Read · ${doc.pages} ${doc.pages === 1 ? 'page' : 'pages'}`
  if (doc.read.state === 'failed') {
    const job = Object.values(d.jobs ?? {}).filter((j) => j.op === 'read' && j.node?.kind === 'document' && j.node.id === id).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0]
    return `Not read: ${job?.error?.message ?? 'Nell could not read it.'}`
  }
  return 'Not read yet'
}

export interface DocDeps {
  doc: DocumentStore
  relay: Relay
  runner: Pick<JobRunner, 'submit'>
}

/**
 * Add one document: its bytes kept by hash, its entity written (one system write: the person's step is the node on the
 * canvas), and for a PDF one `read` job. A text file is read here and lands read. Resolves the document's id and the read
 * job's, or throws the refusal in the person's words.
 */
export async function addDocument(deps: DocDeps, file: File): Promise<{ id: Id; jobId?: string }> {
  const refused = docRefusal(file)
  if (refused) throw new Error(refused)
  const kind = docFileKind(file)!
  const mime: Mime = kind === 'pdf' ? 'application/pdf' : 'text/plain'
  const blob = file.type === mime ? file : new Blob([file], { type: mime })
  const sha = await putBlob(blob)
  const id = newId('doc')
  const title = titleOf(file.name)
  const fileName = (file.name || `${title}.${kind === 'pdf' ? 'pdf' : 'txt'}`).slice(0, 200)
  const excerpt = kind === 'text' ? excerptOf(await blob.text()) : undefined
  await systemUpdate(deps.doc, (d) => {
    d.assets[sha] ??= { sha256: sha as never, kind: 'document', mime, bytes: blob.size, origin: 'uploaded', rights: 'unknown' }
    d.documents ??= {}
    d.documents[id] = {
      id, v: 1, field_v: {}, title, file_name: fileName, asset: sha as never,
      ...(kind === 'text'
        ? { pages: 1, ...(excerpt ? { excerpt } : {}), read: { state: excerpt ? 'read' : 'failed', pages_read: excerpt ? 1 : 0 } }
        : { pages: 0, read: { state: 'reading', pages_read: 0 } }),
    }
  }, `add the document “${title}”`, kind === 'text' ? 'a text file, read in the browser: its excerpt is its words' : 'a PDF: Nell reads it once')
  if (kind === 'text') return { id }
  // The relay reads only from our store: the bytes go up first, as a picture's do (the contract's upload takes a PDF).
  const up = await deps.relay.upload(blob, mime as unknown as InputMime)
  const asset = { sha256: up.sha256 as never, url: up.url, mime }
  try {
    const jobId = await deps.runner.submit('read', { document: { asset, fileName, title } }, [], { for: 'read', documentId: id })
    return { id, jobId }
  } catch (e) {
    await readFailed(deps.doc, id)
    throw e
  }
}

/** A read that did not work: the document says so ("Not read: …"), and nothing of it goes to a job. */
export async function readFailed(store: DocumentStore, id: Id): Promise<void> {
  const doc = store.get().documents?.[id]
  if (!doc || doc.read.state === 'failed') return
  await systemUpdate(store, (d) => {
    const x = d.documents?.[id]
    if (x) x.read = { state: 'failed', pages_read: 0 }
  }, `the document “${doc.title}” was not read`)
}

/**
 * Put a Document node's card on the canvas (the person's one undo step), centred on `at` or beside the middle of the view,
 * and select it so it can be linked. An existing card for it is returned as it is.
 */
export function placeDocument(canvas: CanvasAdapter, id: Id, at?: Pt): CanvasElement {
  const there = canvas.elements().find((e) => documentOfElement(e) === id)
  if (there) return there
  const v = canvas.visibleBounds()
  const c = at ?? { x: (v.minX + v.maxX) / 2, y: (v.minY + v.maxY) / 2 }
  const el = canvas.node({ x: Math.round(c.x - DOC_CARD.w / 2), y: Math.round(c.y - DOC_CARD.h / 2), width: DOC_CARD.w, height: DOC_CARD.h, customData: { kind: 'document', id } })
  canvas.transact((all) => [...all, el], { undoable: true })
  const placed = canvas.elements().find((e) => e.id === el.id) ?? el
  canvas.select([placed.id])
  return placed
}

/** Add documents and their nodes, side by side from `at`: what was added, and what was refused (in words). */
export async function addDocuments(deps: DocDeps & { canvas?: CanvasAdapter }, files: readonly File[], at?: Pt): Promise<{ ids: Id[]; refused: string[] }> {
  const ids: Id[] = []
  const refused: string[] = []
  for (const [i, f] of files.entries()) {
    try {
      const { id } = await addDocument(deps, f)
      ids.push(id)
      if (deps.canvas) placeDocument(deps.canvas, id, at ? { x: at.x + i * (DOC_CARD.w + 24), y: at.y } : undefined)
    } catch (e) {
      refused.push(e instanceof Error ? e.message : String(e))
    }
  }
  return { ids, refused }
}

