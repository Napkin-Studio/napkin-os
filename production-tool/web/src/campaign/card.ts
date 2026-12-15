// The Art Director card's geometry (features/art-director.clan, round 2): its size on the canvas and its
// tiles' boxes. Pure, so make.ts places a new card at its size without importing the card itself.

import type { Size } from '../contracts/types'
import { channelOf, formatById, LANES } from './formats'

export const CARD_W = 520
const HEAD_H = 86
const ROW_H = 80
const FOOT_H = 56
const TILE_H = 44
const TILE_MAX_W = 132

/** A size's lane: a film size is film; a still is its format's channel (a still of a film format is social). */
function laneOf(s: Pick<Size, 'media' | 'format'>): string {
  if (s.media === 'video') return 'film'
  const f = formatById(s.format.format_id)
  const c = f ? channelOf(f.format) : 'social'
  return c === 'film' ? 'social' : c
}

/** The channels a set's sizes fall in, in lane order, each with its sizes. */
export function cardGroups<S extends Pick<Size, 'media' | 'format'>>(sizes: readonly S[]): { channel: string; label: string; sizes: S[] }[] {
  return LANES.map((l) => ({ channel: l.channel as string, label: l.label, sizes: sizes.filter((s) => laneOf(s) === l.channel) })).filter((g) => g.sizes.length > 0)
}

/** The card's size on the canvas: fixed width, one row per channel. */
export function cardSize(sizes: readonly Pick<Size, 'media' | 'format'>[]): { w: number; h: number } {
  return { w: CARD_W, h: HEAD_H + Math.max(1, cardGroups(sizes).length) * ROW_H + FOOT_H }
}

/** How much a row of tiles shrinks to fit the card (gaps of 8 px, 16 px padding each side); 1 when it fits. */
export function rowScale(sizes: readonly Pick<Size, 'delivery'>[]): number {
  const total = sizes.reduce((n, s) => n + miniBox(s).w, 0) + 8 * Math.max(0, sizes.length - 1)
  return Math.min(1, (CARD_W - 32) / Math.max(1, total))
}

/** A size's tile, at its true shape, never wider than maxW. */
export function miniBox(s: Pick<Size, 'delivery'>, h = TILE_H, maxW = TILE_MAX_W): { w: number; h: number } {
  const r = s.delivery.width / Math.max(1, s.delivery.height)
  return r * h > maxW ? { w: maxW, h: Math.max(6, Math.round(maxW / r)) } : { w: Math.max(6, Math.round(r * h)), h }
}
