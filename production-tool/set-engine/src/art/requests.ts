// The art-request boundary (features/set-engine.clan, PLAN §8 risk 3). Compile never draws: where a surface wants
// a sign or a picture it records a request and hands the prefab an ArtRef, an empty handle the part carries. The
// main thread later resolves the requests, in the order compile made them, against an Atlas (art/resolve.ts), and
// fills each ArtRef with its cell (page, rect, px…). So compile needs no DOM and can move into a worker as a file
// move, and the texture-budget passes re-draw the art without compiling the plan again.
//
// Whether a surface gets art at all is decided here, from data alone, exactly as the prototype's atlas decided it
// (a sign whose text is blank after cleaning, without blank_ok, draws nothing; signs.js text()), because a prefab
// builds a different part with art than without (a fence panel's wrap, a pole banner's colour).
import { clean } from '../text/clean'
import type { Json } from '../types'

/** A sign shows at most this many characters (a full menu board); the rest is left off and said. */
export const MAX_GRAPHEMES = 500

/** What a surface's art resolved to: its cell in the atlas. Filled by art/resolve.ts; empty until then. */
export interface ArtRef {
  /** The request this handle answers (its index in C.art). */
  req: number
  /** The surface's id as the atlas knows it (the first surface to use a shared cell). */
  id?: string
  page?: number
  /** u, v, w, h in the page (0..1). */
  rect?: [number, number, number, number]
  /** The cell's size in pixels. */
  px?: [number, number]
  /** A picture's own size in pixels (the file's, before any shrinking). */
  srcPx?: [number, number]
  /** The pixels the surface wanted (before the file's own size capped it). */
  want?: [number, number]
  ppm?: number
  text?: string
  fit?: Json
  /** A picture drawn as its own material (no atlas): its key. Compile never makes one; kept for build(). */
  image?: string
}

export interface TextSpec {
  text?: string; sub?: string; bg?: string; fg?: string; align?: 'left' | 'center' | 'right'; min_px?: number; blank_ok?: boolean; copies?: number; lang?: string
}
export interface ImageOpts { fit?: string; safe?: number; key?: string; owner?: string; bg?: string; item?: string }
export type ArtRequest =
  | { n: number; kind: 'text'; id: string; w: number; h: number; spec: TextSpec; draws: boolean; ref: ArtRef | null }
  | { n: number; kind: 'image'; id: string; w: number; h: number; key: string; opts: ImageOpts; draws: true; ref: ArtRef }

const GSEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null
export const graphemes = (s: string): string[] => GSEG ? [...GSEG.segment(s)].map((x) => x.segment) : [...s]

/** Whether a text sign draws anything: the atlas draws nothing (and says sign_empty) for a sign whose text is blank
 *  after cleaning, unless blank_ok. */
export function textDraws(spec: TextSpec): boolean {
  const text = clean(String(spec.text === undefined ? '' : spec.text).slice(0, MAX_GRAPHEMES * 8))
  const gs = graphemes(text), shown = gs.length > MAX_GRAPHEMES ? gs.slice(0, MAX_GRAPHEMES).join('') : text
  return !!shown.trim() || !!spec.blank_ok
}

/** The requests one compile makes, in order. */
export class ArtRequests {
  list: ArtRequest[] = []
  /** A text sign: its handle, or null when the sign draws nothing (the request is still made, so the atlas says so). */
  text(id: string, w: number, h: number, spec: TextSpec): ArtRef | null {
    const n = this.list.length, draws = textDraws(spec), ref = draws ? { req: n } : null
    this.list.push({ n, kind: 'text', id, w, h, spec, draws, ref })
    return ref
  }
  /** A picture (its key in the images map) on a w × h metre surface. */
  image(id: string, key: string, w: number, h: number, opts: ImageOpts): ArtRef {
    const n = this.list.length, ref = { req: n }
    this.list.push({ n, kind: 'image', id, w, h, key, opts, draws: true, ref })
    return ref
  }
}
