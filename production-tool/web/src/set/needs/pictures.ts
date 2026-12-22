// The pictures a read and a build are sent (features/producer-reads-all.clan): cut, sized and uploaded once each. A drawing
// is cut from the file as it was added when this browser has it (fullSize.ts), so its small print is still there; the cut's own
// place on the ground goes with it (ground.ts cutPlan).
import type { AssetRef, SetPlanInput, SetRequirement } from '../../contracts/types'
import { getBlob } from '../../lib/blobs'
import type { Relay } from '../../relay'
import type { SetEntity } from '../model'
import { groundToPx } from '../underlay'
import { fullOf } from './fullSize'
import { cutPlan } from './ground'
import { wordsOf } from './list'
import type { Picture, ReadDeps } from './read'
import type { Source, SourcePicture } from './sources'

/** The long side a picture goes at (relay setread.DRAWING_PX: it sends no larger). */
const SIDE = 1536
/** The most pictures one build call is sent (relay setplan.PICTURES_MAX is 8): the whole, a cut, and what shows the thing. */
const BUILD_PICTURES = 4
type Cut = readonly [number, number, number, number]
const WHOLE: Cut = [0, 0, 1, 1]

/** A part of a picture as a JPEG, at most SIDE px long; a small part is drawn up to twice its size so it can be read. */
export async function cutOut(blob: Blob, cut: Cut): Promise<{ blob: Blob; w: number; h: number }> {
  const bmp = await createImageBitmap(blob)
  try {
    const [x, y] = [cut[0] * bmp.width, cut[1] * bmp.height], w = (cut[2] - cut[0]) * bmp.width, h = (cut[3] - cut[1]) * bmp.height
    const k = Math.min(SIDE / Math.max(w, h), cut === WHOLE ? 1 : 2)
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k))
    const ctx = c.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bmp, x, y, w, h, 0, 0, c.width, c.height)
    const out = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('This picture could not be opened.'))), 'image/jpeg', 0.92))
    return { blob: out, w: bmp.width, h: bmp.height }
  } finally { bmp.close?.() }
}

const kept = new Map<string, Promise<Picture>>()
/** The relay's side of a read: each picture cut and sent once in this page, however many calls show it. */
export function pictureDeps(relay: Relay): Pick<ReadDeps, 'picture' | 'pdf'> {
  const bytes = async (p: { sha?: string; blob?: () => Promise<Blob> }): Promise<Blob> => {
    const b = p.sha ? await fullOf(p.sha) ?? await getBlob(p.sha) : undefined
    const got = b ?? await p.blob?.()
    if (!got) throw new Error('It is not in this browser. Add it again.')
    return got
  }
  const send = async (b: Blob, mime: AssetRef['mime']): Promise<AssetRef> => { const r = await relay.upload(b, mime as Parameters<Relay['upload']>[1]); return { sha256: r.sha256, url: r.url, mime } }
  return {
    picture(p, cut = WHOLE) {
      const make = async (): Promise<Picture> => { const o = await cutOut(await bytes(p), cut); return { asset: await send(o.blob, 'image/jpeg'), w: o.w, h: o.h } }
      if (!p.sha) return make()
      const key = `${p.sha}:${cut.join(',')}`
      let going = kept.get(key)
      if (!going) { going = make(); kept.set(key, going); going.catch(() => kept.delete(key)) }
      return going
    },
    async pdf(p) { return send(await bytes(p), 'application/pdf') },
  }
}
/** For tests: forget what was sent. */
export const forgetPictures = () => kept.clear()

/** The part of the drawing under the plan that covers these lines, as fractions of it, with room round it; null when they
 *  have no places, or they cover most of it anyway. */
export function cutFor(set: Pick<SetEntity, 'site'>, lines: readonly SetRequirement[]): Cut | null {
  const u = set.site.underlay
  if (!u) return null
  const pts = lines.flatMap((l) => {
    const half = Math.max(l.w ?? 0, l.d ?? 0) / 2
    const at = l.at ? [l.at, [l.at[0] - half, l.at[1] - half], [l.at[0] + half, l.at[1] + half]] as [number, number][] : []
    return [...at, ...(l.places ?? []), ...(l.points ?? [])]
  }).map((p) => groundToPx(u, p)).map(([x, y]) => [x / u.px[0], y / u.px[1]] as const).filter(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)
  if (!pts.length) return null
  const r = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100
  const span = (vals: number[]): [number, number] => { const a = Math.min(...vals), b = Math.max(...vals), pad = Math.max(0.06, (b - a) * 0.12); return [r(a - pad), r(b + pad)] }
  const [u1, u2] = span(pts.map((p) => p[0])), [v1, v2] = span(pts.map((p) => p[1]))
  return (u2 - u1) * (v2 - v1) > 0.55 ? null : [u1, v1, u2, v2]
}

/** The pictures that matter to these lines, the most telling first: the drawing under the plan, its cut round them, then the
 *  pictures the lines were read from, other plans before views. */
export async function picturesFor(set: SetEntity, sources: readonly Source[], lines: readonly SetRequirement[], deps: Pick<ReadDeps, 'picture'>): Promise<NonNullable<SetPlanInput['refs']>> {
  const all = sources.flatMap((s) => (s.state === 'not_read' ? [] : (s.pictures ?? []).map((p) => ({ p, drawing: s.kind === 'drawing' }))))
  const under = all.find((x) => x.p.sitePlan)?.p
  const from = new Set(lines.flatMap((l) => (l.sources ?? []).map((s) => s.name)))
  const words = new Set(lines.flatMap((l) => wordsOf(l.what)))
  const score = (x: { p: SourcePicture; drawing: boolean }) => (from.has(x.p.name) ? 4 : 0) + (x.drawing ? 1 : 0) + Math.min(2, wordsOf(x.p.name).filter((w) => words.has(w)).length)
  const others = all.filter((x) => x.p !== under).map((x) => ({ ...x, n: score(x) })).filter((x) => x.n >= 2).sort((a, b) => b.n - a.n)
  const out: NonNullable<SetPlanInput['refs']> = []
  const add = async (p: SourcePicture, cut?: Cut) => {
    try {
      const { asset } = await deps.picture(p, cut)
      const sitePlan = p.sitePlan && (cut ? cutPlan(p.sitePlan, cut) : p.sitePlan)
      out.push({ role: p.role, name: `${p.name}${cut ? ' (closer cut)' : ''}`.slice(-80), asset, ...(sitePlan ? { sitePlan } : {}) })
    } catch { /* the lines carry the numbers; the picture is a help */ }
  }
  if (under) {
    const cut = cutFor(set, lines)
    if (cut) await add(under, cut)
    // (with a cut that covers them, the whole says nothing more; with none, it is the drawing itself)
    else await add(under)
  }
  for (const x of others.slice(0, BUILD_PICTURES - out.length)) await add(x.p)
  return out
}
