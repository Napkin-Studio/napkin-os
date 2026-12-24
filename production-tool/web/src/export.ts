// Export: a zip of <project>.clan (the document and its decision chain, from
// napkin-wasm), the canvas file (canvas.napkin.json, the own engine's; a scene the
// removed Excalidraw engine saved is converted first; features/engine-adapter.clan,
// pt-cleanup.clan) and assets/<sha256>.<ext>. Without the CLAN
// store (the wasm did not load) it falls back to document.json in the zip.

import { canvasExportFile } from './canvas/adapter'
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { buildExportZip, clanFileName } from '../../clan-store/src'
import type { CanvasSnapshot } from './canvas/controller'
import type { DocAsset } from './contracts/types'
import type { DocumentStore } from './doc/types'
import { getBlob } from './lib/blobs'
import { mediaUrls } from './lib/media'
import { extFor, hexOf } from './lib/hash'
import { idbGet } from './lib/idb'
import { ModelStore } from './model/store'
import { ensureVideoPosters } from './lib/videoPoster'

/** Bytes for an asset: this browser first, then the media base by its hash (never an address the document names). */
export async function assetBytes(a: Pick<DocAsset, 'sha256' | 'origin'>): Promise<Uint8Array | null> {
  const blob = await getBlob(a.sha256)
  if (blob) return new Uint8Array(await blob.arrayBuffer())
  for (const loc of mediaUrls(a)) {
    try {
      const res = await fetch(loc)
      if (res.ok) return new Uint8Array(await res.arrayBuffer())
    } catch { /* try the next */ }
  }
  return null
}

function fileSafe(s: string | undefined): string {
  return (s ?? '').trim().toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 48)
}

type ReadCanvas = (key: string) => Promise<CanvasSnapshot | undefined>
const fromBrowser: ReadCanvas = (key) => idbGet<CanvasSnapshot>('kv', key)

async function canvasFile(canvasKey: string, read: ReadCanvas): Promise<{ name: string; bytes: Uint8Array }> {
  return await canvasExportFile(await read(canvasKey))
}

/** `canvasKey`: where the project's canvas is kept (read with `read`). `title`: the project's name, for the zip's. */
export async function exportBundle(store: DocumentStore, canvasKey: string, title?: string, read: ReadCanvas = fromBrowser): Promise<{ blob: Blob; name: string; missing: number }> {
  await ensureVideoPosters(store)
  const doc = store.get()
  const named = title?.trim() || doc.project.title
  const name = `napkin-${fileSafe(named) || 'project'}-production.zip`
  if (store instanceof ModelStore) {
    const clan = await store.exportClan()
    const { zip, missing, mismatched } = await buildExportZip({ clan, doc: { project: { ...doc.project, title: named }, assets: doc.assets }, resolve: assetBytes })
    const files = unzipSync(zip) as Zippable
    const scene = await canvasFile(canvasKey, read)
    files[scene.name] = scene.bytes
    const out = zipSync(files, { level: 0 })
    const packed = Object.keys(doc.assets).length - missing.length - mismatched.length
    void store.record('create an export', `${clanFileName(named)} and ${packed} assets`)
      .then(() => store.clan.mirrorNow('manual'))
      .catch(() => {})
    return { blob: new Blob([out.slice().buffer as ArrayBuffer], { type: 'application/zip' }), name, missing: missing.length + mismatched.length }
  }
  const files: Record<string, Uint8Array> = {}
  files['document.json'] = strToU8(JSON.stringify(doc, null, 2))
  const scene = await canvasFile(canvasKey, read)
  files[scene.name] = scene.bytes
  let missing = 0
  for (const a of Object.values(doc.assets)) {
    const blob = await getBlob(a.sha256)
    if (!blob) {
      missing++
      continue
    }
    files[`assets/${hexOf(a.sha256)}.${extFor(a.mime)}`] = new Uint8Array(await blob.arrayBuffer())
  }
  const zip = zipSync(files, { level: 0 })
  return { blob: new Blob([zip.slice().buffer as ArrayBuffer], { type: 'application/zip' }), name, missing }
}

/** Just the .clan: the document with its whole decision chain, named after the project. */
export async function exportClanFile(store: ModelStore, title?: string): Promise<{ blob: Blob; name: string }> {
  const name = clanFileName(title?.trim() || store.get().project.title)
  await store.record('create an export', name)
  const bytes = await store.exportClan()
  void store.clan.mirrorNow('manual').catch(() => {})
  return { blob: new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'application/vnd.clan+zip' }), name }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
