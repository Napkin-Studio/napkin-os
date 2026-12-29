// Clean up: pictures nothing uses any more leave the document and this browser.
//
// No counters are kept (they drift with undo, reloads and two tabs). What stays
// is worked out at the moment of the clean-up, from roots: every asset an
// entity of the document names (contract 3), and every image node still on the
// canvas:
//   - named references (refs: their picture, a typography ref's font file); a Brand Clan node's logo;
//   - frames, generations (takes), ad renders, read documents, format sizes, a note's still,
//     exports, finals;
//   - every take of a sound, picked or not (features/audio-studio.clan);
//   - layer stacks (features/delayering.clan): the picture each was split from and its composite, every layer's
//     pixels and its earlier variants, and each relaid size's own background;
//   - jobs' outputs (the record of what was made and paid for).
// Everything else (drawings re-exported since, pictures dropped and taken off
// the canvas, a job's inputs) goes. Jobs stay.

import type { ProductionDocument, Sha256 } from '../contracts/types'

export function roots(d: ProductionDocument, onCanvas: Iterable<Sha256>): Set<Sha256> {
  const keep = new Set<Sha256>(onCanvas)
  const add = (sha: Sha256 | undefined) => { if (sha) keep.add(sha) }
  for (const r of Object.values(d.refs)) {
    add(r.asset)
    add(r.font?.file)
  }
  for (const f of Object.values(d.frames)) add(f.asset)
  for (const g of Object.values(d.generations)) add(g.asset)
  for (const v of Object.values(d.videos)) add(v.end_card?.logo_asset)
  for (const b of Object.values(d.brand_clans ?? {})) add(b.logo?.sha256) // a Brand Clan node's logo (the end card's and sizes' fallback)
  for (const r of Object.values(d.renders)) add(r.asset)
  for (const x of Object.values(d.documents)) add(x.asset)
  // A Video or Audio file node keeps its file, a video's poster and its read's stills (features/pt-media-inputs.clan).
  for (const m of Object.values(d.media ?? {})) { add(m.asset); add(d.assets[m.asset]?.poster); for (const s of m.stills ?? []) add(s.asset) }
  for (const t of Object.values(d.audio_takes ?? {})) add(t.asset) // every take of a sound, picked or not (features/audio-studio.clan)
  for (const s of Object.values(d.sizes)) { add(s.asset); add(s.plate); add(s.full?.asset); add(s.full?.print?.master); add(s.full?.print?.pdf) } // a size's plate is what Edit type and the image editor draw on; its earlier versions are frames (size_id)
  for (const r of Object.values(d.reviews)) add(r.still)
  for (const e of Object.values(d.exports)) add(e.asset)
  for (const f of Object.values(d.finals ?? {})) add(f.asset) // a final keeps its picture (features/prod-assets-route.clan)
  for (const st of Object.values(d.layer_stacks ?? {})) { add(st.source); add(st.composite) }
  for (const l of Object.values(d.stack_layers ?? {})) { add(l.asset); for (const v of l.variants ?? []) add(v.asset) }
  for (const s of Object.values(d.sizes)) add(s.placed?.background)
  for (const j of Object.values(d.jobs)) for (const o of j.outputs ?? []) add(o)
  return keep
}

/** The assets a clean-up would remove, given what is on the canvas now. */
export function unused(d: ProductionDocument, onCanvas: Iterable<Sha256>): Sha256[] {
  const keep = roots(d, onCanvas)
  return Object.keys(d.assets).filter((sha) => !keep.has(sha))
}

/** Take `gone` out of the document's assets (the caller deletes their bytes). */
export function sweep(d: ProductionDocument, gone: readonly Sha256[]) {
  for (const sha of gone) delete d.assets[sha]
}
