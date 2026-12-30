// The Shots workspace's hook for the room (features/set-views.clan): what the Set room mounts in its left panel, its
// Booth, over its viewport and in its band, and the keys it gives Shots first (C, Numpad 0, Esc, Delete). The parts are
// in views/Shots.tsx.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useDoc, useServices } from '../../app/context'
import type { Built, SetView } from '../engine'
import type { SetEntity } from '../model'
import { reportFailure, type Report } from '../report'
import { ViewBoundary } from '../SetBoundary'
import { activeShot } from './active'
import { progressWords, sending, sendViews, sentWords } from './send'
import { addShot, cameraFromPlan, changeShot, deleteShot, moveShot, shotsOf, type Vec3 } from './shots'
import { BandMenu, LookThrough, ShotInspector, ShotList } from './Shots'
import { ShotMarks } from './ShotMarks'
import { moveLength, moveOf, planPlayer, removeMove } from './moves'
import { shotPhase } from './plan'
import type { SendTarget } from './views'

/** What the room gives the Shots workspace. */
export interface ShotsHost {
  set: SetEntity
  built: Built | null
  /** The room's view (the plan view today; set-node's Orbit later). */
  view: SetView | null
  /** The viewport's size in CSS pixels. */
  viewSize(): { w: number; h: number }
  workspace: 'layout' | 'look' | 'shots'
  /** Go to the Shots workspace (after + Shot from this view in another one). */
  toShots(): void
  say(text: string): void
  /** The phase shown in the room (null: All), and a way to show another (a shot that shows a phase switches the room
   *  to it: features/set-phases-more.clan). */
  phase: string | null
  onPhase(id: string): void
  /** The room's view is the 3D one (the marks stand at their heights). */
  orbit: boolean
}

export interface ShotsParts {
  /** The left panel in Shots. */
  panel: ReactNode
  /** The Booth's inspector in Shots, when a shot is picked. */
  inspector: ReactNode | null
  /** Look through, over the viewport. */
  overlay: ReactNode | null
  /** The shots' cameras, the picked shot's move and Play on the plan, over the view (in Shots). */
  marks: ReactNode | null
  /** The band's ⋯ with Send views to Storyboard. */
  menu: ReactNode
  /** The room's keys go here first: true when Shots took it. */
  onKey(e: KeyboardEvent, inField: boolean): boolean
}

/** A camera the room's own view can say it shows (set-node's Orbit view; optional). */
type CameraView = SetView & { camera?(): { pos: Vec3; look: Vec3; fov: number } | null }

export function useShots(host: ShotsHost): ShotsParts {
  const { set, built, view, workspace, say, phase, onPhase, orbit } = host
  const services = useServices()
  const doc = useDoc()
  const store = services.doc
  const shots = useMemo(() => shotsOf(set), [set])
  const active = useSyncExternalStore(activeShot.subscribe, () => activeShot.of(set.id))
  const picked = active && set.cameras?.[active] ? active : null
  const [looking, setLooking] = useState<string | null>(null)
  const progress = useSyncExternalStore(sending.subscribe, () => sending.of(set.id))
  const report: Report = (e) => services.relay.log(e)
  const lookingAt = looking && set.cameras?.[looking] ? looking : null

  // picking a shot that shows a phase shows that phase in the room, and its checks are that phase's
  const pick = useCallback((id: string | null) => {
    activeShot.set(set.id, id)
    const ph = id && set.cameras?.[id] ? shotPhase(set, set.cameras[id]!) : null
    if (ph) onPhase(ph)
  }, [set, onPhase])

  // Play on the plan (features/set-phases-more.clan): the picked shot's move, a preview only; it stops at the end, when
  // another shot is picked or the workspace changes, or when the move goes.
  const played = useSyncExternalStore(planPlayer.subscribe, planPlayer.of)
  const playMove = picked ? moveOf(set, picked) : null
  const playing = played && played.cam === picked && playMove ? played : null
  useEffect(() => { if (played && (played.cam !== picked || !playMove || workspace !== 'shots')) planPlayer.stop() }, [played, picked, playMove, workspace])
  useEffect(() => () => planPlayer.stop(), [])

  /** + Shot from this view (C): the room's camera when its view has one (Orbit), else what the plan view shows. */
  const fromView = useCallback(async () => {
    const v = view as CameraView | null
    const cam = v?.camera?.() ?? null
    let made: Parameters<typeof addShot>[2] | null = cam ? { pos: cam.pos, look: cam.look, fov: cam.fov, aspect: '16:9' } : null
    if (!made && v) {
      const { w, h } = host.viewSize()
      const c = v.ground(w / 2, h / 2)
      const e = v.ground(w - 1, h / 2)
      // what the plan shows, but never wider than the site (a zoomed-out plan would put the camera hundreds of metres up)
      const site = Math.max(set.site.w, set.site.d) / 2
      if (c) made = cameraFromPlan(c, Math.min(site, e ? Math.max(10, Math.abs(e[0] - c[0])) : site))
    }
    made ??= cameraFromPlan([0, 0], Math.max(set.site.w, set.site.d) / 2)
    const id = await addShot(store, set.id, made)
    if (!id) { say('A set holds at most 100 shots.'); return }
    pick(id)
    if (workspace !== 'shots') host.toShots()
    say(`Saved this view as ${setNameOfCam(store.get().sets?.[set.id] as unknown as SetEntity, id)}.`)
  }, [view, host, set.id, set.site.w, set.site.d, store, pick, workspace, say])

  const send = useCallback(async (target: SendTarget | null, camIds?: string[], where = 'to the storyboard') => {
    const r = await sendViews({ doc: store, relay: services.relay }, set.id, target, camIds)
    say(sentWords(r, where))
  }, [store, services.relay, set.id, say])

  const onKey = useCallback((e: KeyboardEvent, inField: boolean): boolean => {
    if (lookingAt && e.key === 'Escape') { setLooking(null); return true }
    if (playing && e.key === 'Escape') { planPlayer.stop(); return true }
    if (inField || e.metaKey || e.ctrlKey || e.altKey) return false
    if (e.key === 'c' || e.key === 'C') { e.preventDefault(); void fromView(); return true }
    if (workspace !== 'shots') return false
    if ((e.code === 'Numpad0' || e.key === '0') && picked) { e.preventDefault(); setLooking((l) => (l ? null : picked)); return true }
    if ((e.key === 'Delete' || e.key === 'Backspace') && picked && !lookingAt) { e.preventDefault(); void deleteShot(store, set.id, picked); return true }
    return false
  }, [lookingAt, fromView, workspace, picked, store, set.id, playing])

  const shot = shots.find((s) => s.id === picked) ?? null
  const issuesOf = (id: string) => (built?.issues ?? []).filter((i) => i.id === id || i.ids?.includes(id))

  return {
    panel: (
      <ShotList set={set} shots={shots} picked={picked} issuesOf={issuesOf} sendingWords={progress ? progressWords(progress) : null} busy={!!progress && !progress.ended}
        onPick={pick} onLook={(id) => { pick(id); setLooking(id) }} onAdd={() => void fromView()}
        onMove={(id, by) => void moveShot(store, set.id, id, by)} onDelete={(id) => void deleteShot(store, set.id, id)}
        onSend={(target, ids, where) => void send(target, ids, where)} />
    ),
    inspector: workspace === 'shots' && shot ? (
      <ShotInspector set={set} shot={shot} issues={issuesOf(shot.id)} looking={lookingAt === shot.id}
        onLook={() => setLooking((l) => (l ? null : shot.id))}
        onChange={(fields, words) => {
          void changeShot(store, set.id, shot.id, fields, words)
          if (typeof fields.phase === 'string') onPhase(fields.phase)
        }}
        onPlay={(on) => { const m = moveOf(set, shot.id); if (on && m) planPlayer.play(shot.id, moveLength(m.move)); else planPlayer.stop() }}
        onRemoveMove={(id) => { planPlayer.stop(); void removeMove(store, set.id, id, `remove the move of shot "${shot.name}"`) }} />
    ) : null,
    overlay: workspace === 'shots' && lookingAt ? (
      <ViewBoundary key={lookingAt} what="Look through" report={report} back={{ label: 'Step out', go: () => setLooking(null) }}>
        <LookThrough set={set} doc={doc} shot={shots.find((s) => s.id === lookingAt)!} onExit={() => setLooking(null)}
          onFailed={(e) => reportFailure(report, 'Look through could not draw', e)}
          onMoved={(pose) => void changeShot(store, set.id, lookingAt, { pos: pose.pos, look: pose.look }, `move shot "${shots.find((s) => s.id === lookingAt)?.name ?? lookingAt}"`)} />
      </ViewBoundary>
    ) : null,
    marks: workspace === 'shots' && !lookingAt ? <ShotMarks view={view} set={set} shots={shots} picked={picked} phase={phase} orbit={orbit} /> : null,
    menu: <BandMenu set={set} busy={!!progress && !progress.ended} onSend={(t, where) => void send(t, undefined, where)} />,
    onKey,
  }
}

const setNameOfCam = (set: SetEntity | undefined, id: string) => ((set?.cameras?.[id]?.name as string | undefined) ?? id)
