// A layered picture on the canvas (features/delayering.clan design.ux.canvas): it looks the same (the composite), its
// version strip says "9 layers", and its More menu downloads them as a zip of PNG layers (owner Q5: no PSD).

import type { ProductionDocument } from '../contracts/types'
import { download } from '../export'
import { getBlob } from '../lib/blobs'
import { currentPictureFrame } from '../model/selectors'
import { layersZip } from './export'
import { layerCount } from './model'

/** How many layers the picture's open version keeps (0: none). */
export function layerCountOf(d: ProductionDocument, nodeId: string): number {
  const f = currentPictureFrame(d, nodeId)
  return f?.stack_id && d.layer_stacks?.[f.stack_id] ? layerCount({ stack_layers: d.stack_layers ?? {} }, f.stack_id) : 0
}

/** Download layers: the open version's stack as a zip, named after the project. */
export async function downloadLayers(d: ProductionDocument, nodeId: string, title: string): Promise<void> {
  const f = currentPictureFrame(d, nodeId)
  if (!f?.stack_id) throw new Error('This picture has no layers yet. Split it in the Image editor first.')
  const { zip, name, missing } = await layersZip({ layer_stacks: d.layer_stacks ?? {}, stack_layers: d.stack_layers ?? {} }, f.stack_id,
    async (sha) => { const b = await getBlob(sha); return b ? new Uint8Array(await b.arrayBuffer()) : null }, title)
  if (missing.length && missing.length >= layerCount({ stack_layers: d.stack_layers ?? {} }, f.stack_id)) throw new Error('The layers are not in this browser yet.')
  download(new Blob([zip.slice().buffer as ArrayBuffer], { type: 'application/zip' }), name)
}
