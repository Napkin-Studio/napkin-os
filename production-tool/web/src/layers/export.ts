// Download layers (features/delayering.clan; owner Q5, 2026-12-06: a zip of PNG layers, no PSD). The zip holds
// layers/NN-<name>.png bottom first (each as its own pixels, cropped to what shows), composite.png when the
// stack has one, and stack.json: the picture's size and, per layer, its file, name, kind, box, rotation,
// opacity, visibility and any words, so a designer can rebuild the picture in any tool.

import { strToU8, zipSync, type Zippable } from 'fflate'
import { layersOf } from './model'
import type { LayerMaps } from './types'

export type BytesOf = (sha: string) => Promise<Uint8Array | null>

/** A file-safe name, at most 40 characters, cut at a word. */
function slug(s: string): string {
  const all = s.trim().toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')
  const cut = all.length > 40 ? all.slice(0, 40).replace(/-[^-]*$/, '') : all
  return cut || 'layer'
}

export interface LayersZip { zip: Uint8Array; name: string; missing: string[] }

export async function layersZip(maps: LayerMaps, stackId: string, bytesOf: BytesOf, title = 'picture'): Promise<LayersZip> {
  const stack = maps.layer_stacks[stackId]
  if (!stack) throw new Error(`no stack ${stackId}`)
  const layers = layersOf(maps, stackId)
  const files: Zippable = {}
  const missing: string[] = []
  const entries = []
  const width = Math.max(2, String(layers.length - 1).length)
  for (const [i, l] of layers.entries()) {
    const file = `layers/${String(i).padStart(width, '0')}-${slug(l.name)}.png`
    const bytes = await bytesOf(l.asset)
    if (bytes) files[file] = bytes
    else missing.push(l.asset)
    entries.push({
      file: bytes ? file : null, name: l.name, kind: l.kind, box: l.box, rotation: l.rotation, opacity: l.opacity, visible: l.visible,
      ...(l.guessed ? { guessed: true } : {}), ...(l.text ? { words: l.text.words, words_confirmed: l.text.confirmed } : {}),
    })
  }
  let composite: string | null = null
  if (stack.composite) {
    const bytes = await bytesOf(stack.composite)
    if (bytes) { files['composite.png'] = bytes; composite = 'composite.png' } else missing.push(stack.composite)
  }
  const manifest = { w: stack.w, h: stack.h, source: stack.source, model: stack.model ?? null, composite, order: 'bottom first', layers: entries }
  files['stack.json'] = strToU8(JSON.stringify(manifest, null, 1) + '\n')
  return { zip: zipSync(files, { level: 0 }), name: `${slug(title)}-layers.zip`, missing }
}
