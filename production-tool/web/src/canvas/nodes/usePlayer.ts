// Play on a media card or in its Booth (features/pt-media-inputs.clan): one media element per player, driven by its play
// button. States: idle, loading (busy), playing, failed ("Can't play here"); off while the file is not here yet.

import { useRef, useState } from 'react'

export type PlayState = 'idle' | 'loading' | 'playing' | 'failed'

/** Play on a card or in the Booth: ready, off while the file is not here yet ("Still uploading"), busy while it loads,
 *  playing (pause), failed ("Can't play here"). One element; the play button drives it. */
export function usePlayer(url: string | undefined) {
  const ref = useRef<HTMLMediaElement | null>(null)
  // Kept per file: another file (the card reused for a new one) starts idle at 0.
  const [kept, setKept] = useState<{ url: string | undefined; state: PlayState; at: number }>({ url, state: 'idle', at: 0 })
  const state: PlayState = kept.url === url ? kept.state : 'idle'
  const at = kept.url === url ? kept.at : 0
  const setState = (s: PlayState) => setKept((k) => ({ url, state: s, at: k.url === url ? k.at : 0 }))
  const setAt = (t: number) => setKept((k) => ({ url, state: k.url === url ? k.state : 'idle', at: t }))
  const toggle = () => {
    const el = ref.current
    if (!el || !url) return
    if (state === 'playing') { el.pause(); setState('idle'); return }
    setState('loading')
    el.play().then(() => setState('playing'), () => setState('failed'))
  }
  const bind = {
    ref: (el: HTMLMediaElement | null) => { ref.current = el },
    src: url,
    preload: 'metadata' as const,
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => setAt(e.currentTarget.currentTime),
    onEnded: () => { setState('idle'); setAt(0) },
    onError: () => { if (url) setState('failed') },
  }
  const seek = (s: number) => { if (ref.current) { ref.current.currentTime = s; setAt(s) } }
  return { state, at, toggle, bind, seek, ready: !!url }
}

export type Player = ReturnType<typeof usePlayer>
