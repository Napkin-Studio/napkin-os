// A shot's camera move in the room (features/set-phases-more.clan): which move is a shot's, where its camera is at a
// time (the engine's moveAt: straight between keys, as camera_path_collides sweeps them, so what Play shows, what the
// plan draws and what is checked are one path), the move in words, and taking a move out (one undo step). The
// Producer writes moves; the person plays and removes them.

import { keysOf, moveAt, moveLength, movesOfCamera, type Pose } from '../../../../set-engine/src/plan/moves'
import type { SetMove } from '../../contracts/types'
import type { DocumentStore } from '../../doc/types'
import { fmt, setOf, setsOf, type SetEntity } from '../model'
import { updateDoc } from '../../doc/store'

export { keysOf, moveLength, type Pose }

/** A shot's move: the first of the set's moves for its camera (one a shot, in the room), with its id; null for none. */
export function moveOf(set: Pick<SetEntity, 'camera_paths'>, camId: string): { id: string; move: SetMove } | null {
  const [hit] = movesOfCamera(set.camera_paths ?? {}, camId) as [string, SetMove][]
  return hit ? { id: hit[0], move: hit[1] } : null
}

/** Where the move's camera is `t` seconds after its first key (held at the ends). */
export function poseAt(move: SetMove, t: number): Pose | null {
  const k = keysOf(move)
  return k.length ? moveAt(move, k[0]!.t + t) : null
}

/** A move in words: "8 s · 5 keys · rises 3 m to 40 m" (falls, or stays at a height). */
export function moveWords(move: SetMove): string {
  const k = keysOf(move)
  if (k.length < 2) return 'not a move yet: it needs two keys'
  const a = k[0]!.pos[1], b = k.at(-1)!.pos[1]
  const height = Math.abs(b - a) < 0.5 ? `at ${fmt(a, 0)} m` : `${b > a ? 'rises' : 'falls'} ${fmt(a, 0)} m to ${fmt(b, 0)} m`
  return `${fmt(moveLength(move))} s · ${k.length} keys · ${height}`
}

/** Take a move out (the inspector's Remove): one undo step. */
export async function removeMove(store: DocumentStore, setId: string, moveId: string, words: string): Promise<boolean> {
  if (!setOf(store.get(), setId)?.camera_paths?.[moveId]) return false
  await updateDoc(store, (d) => {
    const s = setsOf(d)[setId]
    if (!s?.camera_paths) return
    delete s.camera_paths[moveId]
    if (!Object.keys(s.camera_paths).length) delete s.camera_paths
  }, words)
  return true
}

/** The half-width of a camera's view on the ground, radians: its vertical field at its aspect, made horizontal. */
export function halfAcross(fovDeg: number, aspect: number): number {
  return Math.atan(Math.tan(((fovDeg * Math.PI) / 180) / 2) * aspect)
}

/** The words the ask box is filled with by Ask for a move. */
export const askForMove = (shot: string): string => `A camera move for the ${shot} shot: `

// ── Play on the plan ────────────────────────────────────────────────────────────────────────────────────────

/** Play on the plan (features/set-phases-more.clan): which shot's move plays and how far it has got, a small store of
 *  its own so only the marks and the inspector's time draw again each frame (never the room). A preview only. */
type Playing = { cam: string; t: number } | null
let playing: Playing = null
let raf = 0
const playSubs = new Set<() => void>()
const tellPlay = () => { for (const f of playSubs) f() }
export const planPlayer = {
  subscribe(fn: () => void) { playSubs.add(fn); return () => { playSubs.delete(fn) } },
  of: (): Playing => playing,
  /** Play a shot's move of `length` seconds from its start, at real speed; it stops at the end. */
  play(cam: string, length: number) {
    planPlayer.stop()
    const from = performance.now()
    playing = { cam, t: 0 }
    tellPlay()
    const tick = (now: number) => {
      const t = (now - from) / 1000
      if (t >= length) { planPlayer.stop(); return }
      playing = { cam, t }
      tellPlay()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
  },
  stop() {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    if (playing) { playing = null; tellPlay() }
  },
}
