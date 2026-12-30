// Open a file (features/project-home.clan): an Export zip (export.ts: the .clan,
// assets/<sha256>.<ext> and canvas.napkin.json; or document.json when it was made
// without the .clan engine) or a bare .clan becomes a new project. Its pictures
// go into the shared blob store (each checked against its hash) and its canvas
// is put back: the .clan's own scene first (its checkpoint), else the zip's canvas
// file. An older zip's canvas.excalidraw is an Excalidraw scene, marked so, and the
// own engine converts it as it opens (canvas-engine/src/import/excalidraw.ts;
// Excalidraw itself was removed, features/pt-cleanup.clan).

import { unzipSync } from 'fflate'
import { sha256Hex } from '../../../clan-store/src'
import type { CanvasSnapshot } from '../canvas/controller'
import type { ProductionDocument } from '../contracts/types'

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  // Audio files brought as inputs (features/pt-media-inputs.clan).
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
}

export interface Unpacked {
  /** The .clan bytes, when there is one. */
  clan?: Uint8Array
  /** The plain-data document (an export made without the .clan engine). */
  json?: ProductionDocument
  canvas?: CanvasSnapshot
  /** Pictures and clips whose bytes match their name's hash. */
  assets: { sha256: string; bytes: Uint8Array; mime: string }[]
  /** Assets left out because their bytes did not match their hash. */
  mismatched: number
  /** A name from the file, for when the document gives none. */
  fileName: string
}

export class NotAProject extends Error {}

/** The zip's canvas file as a snapshot: the own engine's projection, else an older export's Excalidraw scene. */
function canvasOf(entries: Record<string, Uint8Array>): CanvasSnapshot | undefined {
  const read = (name: string) => {
    try {
      return entries[name] ? (JSON.parse(new TextDecoder().decode(entries[name])) as Partial<CanvasSnapshot>) : null
    } catch {
      return null // no canvas then; the document still comes in
    }
  }
  const own = read('canvas.napkin.json')
  if (own?.elements) return { engine: 'own', elements: own.elements, files: {} }
  const old = read('canvas.excalidraw')
  if (old) return { engine: 'excalidraw', elements: old.elements ?? [], files: old.files ?? {} }
  return undefined
}

export async function unpackFile(bytes: Uint8Array, fileName: string): Promise<Unpacked> {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch {
    throw new NotAProject('That is not an Export zip or a .clan file.')
  }
  const name = fileName.replace(/\.(zip|clan)$/i, '').replace(/^napkin-(.*)-production$/, '$1').trim()
  // A bare .clan is itself a zip, with its manifest at the top.
  if ('manifest.yaml' in entries) return { clan: bytes, assets: [], mismatched: 0, fileName: name }

  const out: Unpacked = { assets: [], mismatched: 0, fileName: name }
  const clanName = Object.keys(entries).find((k) => !k.includes('/') && k.endsWith('.clan'))
  if (clanName) out.clan = entries[clanName]
  else if (entries['document.json']) {
    try {
      out.json = JSON.parse(new TextDecoder().decode(entries['document.json'])) as ProductionDocument
    } catch {
      throw new NotAProject('The zip\'s document.json could not be read.')
    }
  } else throw new NotAProject('That zip has no .clan in it: choose an Export zip or a .clan file.')

  out.canvas = canvasOf(entries)
  for (const [path, data] of Object.entries(entries)) {
    const m = /^assets\/([0-9a-f]{64})\.(\w+)$/.exec(path)
    if (!m) continue
    if ((await sha256Hex(data)) !== m[1]) {
      out.mismatched++
      continue
    }
    out.assets.push({ sha256: `sha256:${m[1]}`, bytes: data, mime: MIME[m[2].toLowerCase()] ?? 'application/octet-stream' })
  }
  return out
}
