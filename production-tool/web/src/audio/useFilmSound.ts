// A film's own sound played with its picture (features/audio-studio.clan): the Viewer keeps the time and this follows it.
// With nothing of its own to play it does nothing, and the preview is what it was.

import { useEffect, useMemo, useRef } from 'react'
import type { Id } from '../contracts/types'
import { useDoc } from '../app/context'
import type { Plan } from '../rooms/timelineModel'
import type { ViewerGains } from '../rooms/Viewer'
import { filmMix, withoutMixedTracks } from './filmSound'
import { useMixPlayer } from './useMixPlayer'

export function useFilmSound({ videoId, on, plan, t, playing, muted }: { videoId: Id; on: boolean; plan: Plan; t: number; playing: boolean; muted: boolean }) {
  const doc = useDoc()
  const mix = useMemo(() => (on ? filmMix(doc, videoId) : null), [doc, videoId, on])
  const { player, state, failed } = useMixPlayer(mix, plan.lengthS || undefined)
  const heard = !!mix
  useEffect(() => { player.mute(muted) }, [player, muted])
  // Started, and put back in time when the two clocks part, at most twice a second.
  const last = useRef(0)
  useEffect(() => {
    if (!playing || !heard) { player.stop(); last.current = 0; return }
    if (player.isPlaying && Math.abs(player.nowS() - t) < 0.12) return
    const now = performance.now()
    if (now - last.current < 500) return
    last.current = now
    player.play(t)
  }, [playing, heard, t, player])
  const gains = useMemo<ViewerGains | undefined>(() => (heard ? { native: (s) => player.nativeGain(s), track: (s) => player.trackGain(s) } : undefined), [heard, player])
  const shown = useMemo(() => withoutMixedTracks(plan, mix), [plan, mix])
  return { mix, player, state, failed, gains, plan: shown }
}
