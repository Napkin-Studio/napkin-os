// The shots drawn over the room's view in the Shots workspace (features/set-phases-more.clan): each shot's camera as a
// numbered dot with a wedge as wide as its lens (dimmed when it shows another phase than the one in the room), the
// picked shot's move (its line straight between keys, as the checks read it, an arrow on each leg and each key's time
// and height), and, while Play on the plan runs, where the camera is now. In Plan and in Orbit (Orbit at the real
// heights), in the view's screen coordinates (it follows pan and zoom through the view's store); it takes no pointer.

import { useSyncExternalStore, type ReactElement } from 'react'
import type { SetView } from '../engine'
import { fmt, type SetEntity } from '../model'
import { halfAcross, keysOf, moveOf, planPlayer, poseAt } from './moves'
import { shotPhase } from './plan'
import type { Shot } from './shots'

const noop = () => () => {}
type P = { x: number; y: number }

export function ShotMarks({ view, set, shots, picked, phase, orbit }: {
  view: SetView | null
  set: SetEntity
  shots: readonly Shot[]
  picked: string | null
  /** The phase shown in the room (null: All). */
  phase: string | null
  /** The 3D view: points at their heights. */
  orbit: boolean
}) {
  useSyncExternalStore(view?.subscribe ?? noop, () => view?.version() ?? 0)
  // Play on the plan: seconds into the picked shot's move, or null when it is not playing
  const played = useSyncExternalStore(planPlayer.subscribe, planPlayer.of)
  const playAt = played && played.cam === picked ? played.t : null
  if (!view || !shots.length) return null
  const at = (x: number, z: number, y = 0): P | null => view.screen(x, z, orbit ? y : 0)
  // a metre on the screen near a point, for sizes that read at any zoom
  const out: ReactElement[] = []
  const wedge = (pos: readonly number[], look: readonly number[], fov: number, aspect: number, len: number): string | null => {
    const a = Math.atan2(look[2]! - pos[2]!, look[0]! - pos[0]!), h = halfAcross(fov, aspect)
    const p = at(pos[0]!, pos[2]!, pos[1]!)
    const q1 = at(pos[0]! + len * Math.cos(a - h), pos[2]! + len * Math.sin(a - h), pos[1]!)
    const q2 = at(pos[0]! + len * Math.cos(a + h), pos[2]! + len * Math.sin(a + h), pos[1]!)
    return p && q1 && q2 ? `${p.x},${p.y} ${q1.x},${q1.y} ${q2.x},${q2.y}` : null
  }
  const reach = Math.max(6, Math.min(30, Math.max(set.site.w, set.site.d) / 12))
  shots.forEach((s, k) => {
    const c = s.cam
    if (s.kind !== 'eye' || !c.pos || !c.look) return
    const on = s.id === picked
    const theirs = shotPhase(set, c)
    const dim = !!(theirs && phase && theirs !== phase)
    const w = wedge(c.pos, c.look, typeof c.fov === 'number' ? c.fov : 45, s.aspect, reach)
    const p = at(c.pos[0], c.pos[2], c.pos[1])
    if (!p) return
    out.push(
      <g key={`cam:${s.id}`} className={`vw-cammark ${on ? 'on' : ''} ${dim ? 'dim' : ''}`} data-shot-mark={s.id}>
        {w && <polygon className="vw-camwedge" points={w} />}
        <circle className="vw-camdot" cx={p.x} cy={p.y} r={9} />
        <text className="vw-camn" x={p.x} y={p.y} dy="0.35em">{k + 1}</text>
      </g>,
    )
  })
  const shot = shots.find((s) => s.id === picked)
  const mv = shot ? moveOf(set, shot.id) : null
  if (mv) {
    const keys = keysOf(mv.move)
    const pts = keys.map((q) => at(q.pos[0], q.pos[2], q.pos[1]))
    if (pts.every((q): q is P => !!q) && pts.length > 1) {
      out.push(<polyline key="move" className="vw-moveline" points={pts.map((q) => `${q.x},${q.y}`).join(' ')} data-shot-move={mv.id} />)
      for (let j = 1; j < pts.length; j++) {
        const a = pts[j - 1]!, b = pts[j]!, an = Math.atan2(b.y - a.y, b.x - a.x), r = 6
        if (Math.hypot(b.x - a.x, b.y - a.y) < 18) continue
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
        out.push(<polygon key={`arrow:${j}`} className="vw-movearrow" points={[0, 2.5, -2.5].map((d) => `${mx + r * Math.cos(an + d)},${my + r * Math.sin(an + d)}`).join(' ')} />)
      }
      pts.forEach((q, j) => {
        out.push(
          <g key={`key:${j}`} className="vw-movekey">
            <circle cx={q.x} cy={q.y} r={4.5} />
            <text x={q.x + 9} y={q.y} dy="0.35em">{fmt(keys[j]!.t - keys[0]!.t)} s · {fmt(keys[j]!.pos[1], 0)} m</text>
          </g>,
        )
      })
    }
    if (playAt !== null && shot) {
      const pose = poseAt(mv.move, playAt)
      const look = pose?.look ?? (shot.cam.look as number[] | undefined)
      if (pose && look) {
        const w = wedge(pose.pos, look, pose.fov ?? (typeof shot.cam.fov === 'number' ? shot.cam.fov : 45), shot.aspect, reach * 1.3)
        const p = at(pose.pos[0], pose.pos[2], pose.pos[1])
        if (p) {
          out.push(
            <g key="play" className="vw-playmark" data-shot-play={fmt(playAt)}>
              {w && <polygon points={w} />}
              <circle cx={p.x} cy={p.y} r={8} />
              <text x={p.x} y={p.y - 16}>{fmt(pose.pos[1], 0)} m</text>
            </g>,
          )
        }
      }
    }
  }
  return <svg className="vw-marks" aria-hidden="true" data-shot-marks={shots.length}>{out}</svg>
}
