// The Shots workspace (features/set-views.clan; ui-spec §8.1, §8.2, §8.4): the shot list on the left (one camera per
// shot, in the order the views go out), + Shot from this view (C), the shot's inspector in the Booth (lens in mm on a
// 36 mm filmback, height in words and metres, aspect, note), Look through (Numpad 0 or a double-click: the viewport
// becomes the camera, masked to its aspect with thirds and title-safe guides; dragging and W A S D move it; Esc steps
// out), and Send to Storyboard under the list and on the band's ⋯. The room mounts it through useShots (a few lines in SetRoom).
//
// Camera controls in v1 (set-views decision): Plan (the room's) and the look-through moves (turn, orbit about what it
// looks at, move sideways and up, move forward). Fly, Walk and shot templates come later (set-clip writes moves).

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useDoc } from '../../app/context'
import { Float } from '../../ui/Float'
import { useBlobUrl } from '../../ui/hooks'
import { fmt, type SetEntity } from '../model'
import { isWalkKey, useWalk } from '../walk'
import { artImages, planKey, shotPhase, studioPlan } from './plan'
import { phaseColour, phasesOf } from '../phases'
import { fillAsk } from '../agent/store'
import { askForMove, moveLength, moveOf, moveWords, planPlayer, poseAt } from './moves'
import { defaultStoryboard, loadStudio } from './send'
import {
  aimed, ASPECTS, aspectId, atHeight, dolly, fovOf, heightWords, LENSES, lensWords, mmOf, moveBy, orbit, RUN_MPS, sentCount, settled, shotFacts, stride, truck, turn, WALK_MPS, type CamPose, type Shot, type Vec3,
} from './shots'
import { shotTargets, storyboardTargets, type SendTarget } from './views'
import './views.css'


// ── the band's ⋯ ─────────────────────────────────────────────────────────────────────────────────────────────

export function BandMenu({ set, busy, onSend }: { set: SetEntity; busy: boolean; onSend(target: SendTarget, where: string): void }) {
  const doc = useDoc()
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const boards = storyboardTargets(doc, set.id)
  const none = !Object.keys(set.cameras ?? {}).length
  return (
    <>
      <button ref={btn} type="button" className="sr-more" aria-label="More" aria-haspopup="menu" aria-expanded={open} data-tip="More" onClick={() => setOpen(!open)}>⋯</button>
      <Float anchor={btn} open={open} onClose={() => setOpen(false)} align="end" label="More" className="pt-menu vw-menu">
        <div className="vw-mhead pt-mono faint">Send views to Storyboard</div>
        {boards.length ? boards.map((b) => (
          <button key={b.id} type="button" role="menuitem" className="pt-menurow" disabled={busy || none} title={none ? 'Save a shot first (C)' : undefined}
            onClick={() => { setOpen(false); onSend({ kind: 'storyboard', id: b.id }, `to “${b.title}”`) }}>
            Send views to Storyboard · {b.title}{b.linked && <span className="pt-mono faint"> linked</span>}
          </button>
        )) : <button type="button" role="menuitem" className="pt-menurow" disabled>No storyboard in this project yet</button>}
      </Float>
    </>
  )
}

// ── the shot list (left panel) ───────────────────────────────────────────────────────────────────────────────

export function ShotList({ set, shots, picked, issuesOf, sendingWords, busy, onPick, onLook, onAdd, onMove, onDelete, onSend }: {
  set: SetEntity
  shots: Shot[]
  picked: string | null
  issuesOf(id: string): { level: string }[]
  sendingWords: string | null
  /** A send is going: the button waits for it. */
  busy: boolean
  onPick(id: string): void
  onLook(id: string): void
  onAdd(): void
  onMove(id: string, by: -1 | 1): void
  onDelete(id: string): void
  onSend(target: SendTarget | null, ids: string[], where: string): void
}) {
  return (
    <div className="vw-list" data-shots={set.id}>
      <div className="vw-add">
        <button type="button" className="btn sm primary" onClick={onAdd} data-tip="Save the viewport as a camera (C)">+ Shot from this view <kbd>C</kbd></button>
      </div>
      {shots.length > 0 && <SendShots set={set} shots={shots} busy={busy} onSend={(t, where) => onSend(t, shots.map((s) => s.id), where)} />}
      {sendingWords && <p className="vw-sending pt-mono" role="status">{sendingWords}</p>}
      {shots.length ? (
        <ol className="vw-rows" aria-label="Shots">
          {shots.map((s, i) => <ShotRow key={s.id} set={set} shot={s} n={i + 1} last={i === shots.length - 1} on={s.id === picked} issues={issuesOf(s.id)}
            onPick={() => onPick(s.id)} onLook={() => onLook(s.id)} onMove={(by) => onMove(s.id, by)} onDelete={() => onDelete(s.id)}
            onSend={(t, where) => onSend(t, [s.id], where)} />)}
        </ol>
      ) : (
        <p className="sl-empty faint">No shots yet. Frame the set in the viewport and press <kbd>C</kbd>: each shot is one camera, and its view goes to the Storyboard.</p>
      )}
      {shots.length > 0 && <p className="vw-foot faint">A sent view is built from the phase its shot shows: one build for each phase the shots use.</p>}
    </div>
  )
}

/** A phase by id, with its colour, as the room's phase bar shows it (null: All). */
function phaseLook(set: SetEntity, id: string | null): { name: string; colour: string | null } {
  const list = phasesOf(set), k = id ? list.findIndex((p) => p.id === id) : -1
  return k < 0 ? { name: 'All', colour: null } : { name: list[k]!.name, colour: phaseColour(k) }
}

/** Send every shot to the Storyboard, and how many have gone (#561: the way on was only in the band's ⋯). */
function SendShots({ set, shots, busy, onSend }: { set: SetEntity; shots: Shot[]; busy: boolean; onSend(target: SendTarget, where: string): void }) {
  const doc = useDoc()
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const boards = storyboardTargets(doc, set.id)
  const to = boards.find((b) => b.id === defaultStoryboard(doc, set.id))
  const sent = sentCount(set)
  const send = (b: { id: string; title: string }) => { setOpen(false); onSend({ kind: 'storyboard', id: b.id }, `to “${b.title}”`) }
  if (!boards.length) return <p className="vw-sent faint" data-shots-sent={sent}>To send these on, add a Storyboard to the canvas first.</p>
  return (
    <div className="vw-send">
      <button ref={btn} type="button" className="btn sm" disabled={busy} aria-haspopup={to ? undefined : 'menu'} aria-expanded={to ? undefined : open}
        onClick={() => (to ? send(to) : setOpen(!open))}>Send {shots.length === 1 ? 'the shot' : `all ${shots.length} shots`} to Storyboard{to ? '' : '…'}</button>
      <Float anchor={btn} open={open} onClose={() => setOpen(false)} label="Send to which storyboard" className="pt-menu vw-menu">
        {boards.map((b) => <button key={b.id} type="button" role="menuitem" className="pt-menurow" onClick={() => send(b)}>{b.title}{b.linked && <span className="pt-mono faint"> linked</span>}</button>)}
      </Float>
      <span className="vw-sent faint" data-shots-sent={sent}>{sent ? `${sent} of ${shots.length} sent` : 'None sent yet'}</span>
    </div>
  )
}

function ShotRow({ set, shot, n, last, on, issues, onPick, onLook, onMove, onDelete, onSend }: {
  set: SetEntity; shot: Shot; n: number; last: boolean; on: boolean; issues: { level: string }[]
  onPick(): void; onLook(): void; onMove(by: -1 | 1): void; onDelete(): void; onSend(target: SendTarget, where: string): void
}) {
  const doc = useDoc()
  const asset = shot.view ? doc.refs?.[shot.view.ref]?.asset : undefined
  const url = useBlobUrl(asset)
  const more = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState<'menu' | 'shots' | null>(null)
  const level = issues.some((i) => i.level === 'error') ? 'error' : issues.some((i) => i.level === 'warn') ? 'warn' : null
  const sb = defaultStoryboard(doc, set.id)
  const boards = storyboardTargets(doc, set.id)
  const sbTitle = boards.find((b) => b.id === sb)?.title
  const targets = open === 'shots' ? shotTargets(doc, set.id) : []
  return (
    <li className={`vw-row ${on ? 'on' : ''}`} data-shot={shot.id} aria-current={on || undefined} onClick={onPick} onDoubleClick={onLook}>
      <span className="vw-thumb" aria-hidden="true">{url ? <img src={url} alt="" draggable={false} /> : <i className="pt-mono">{n}</i>}</span>
      <span className="vw-text">
        <b className="vw-name">{shot.name}</b>
        <span className="vw-facts pt-mono">{shotFacts(shot).split(' · ').map((f, i) => <span key={i}>{f}</span>)}</span>
        <ShotPills set={set} shot={shot} />
      </span>
      {level && <i className={`sl-dot ${level}`} aria-label={level === 'error' ? 'This camera has an error' : 'This camera has a warning'} />}
      <button ref={more} type="button" className="sl-col" aria-label={`${shot.name}: more`} aria-haspopup="menu" aria-expanded={!!open} onClick={(e) => { e.stopPropagation(); setOpen(open ? null : 'menu') }}>⋯</button>
      <Float anchor={more} open={!!open} onClose={() => setOpen(null)} align="end" label={`${shot.name}: more`} className="pt-menu vw-menu">
        {open === 'shots' ? (
          <>
            <div className="vw-mhead pt-mono faint">Send this view to a shot (its layout)</div>
            {targets.length ? targets.map((t) => (
              <button key={t.id} type="button" role="menuitem" className="pt-menurow" onClick={() => { setOpen(null); onSend({ kind: 'shot', id: t.id }, `to ${t.label}`) }}>{t.label}{t.linked && <span className="pt-mono faint"> linked</span>}</button>
            )) : <button type="button" role="menuitem" className="pt-menurow" disabled>No shots on a storyboard yet</button>}
          </>
        ) : (
          <>
            <button type="button" role="menuitem" className="pt-menurow" onClick={() => { setOpen(null); onLook() }}>Look through</button>
            <button type="button" role="menuitem" className="pt-menurow" disabled={!sb} title={sb ? undefined : 'Pick a storyboard from ⋯ in the band'}
              onClick={() => { setOpen(null); if (sb) onSend({ kind: 'storyboard', id: sb }, `to “${sbTitle}”`) }}>Send this view to Storyboard{sbTitle ? ` · ${sbTitle}` : ''}</button>
            <button type="button" role="menuitem" className="pt-menurow" onClick={(e) => { e.stopPropagation(); setOpen('shots') }}>Send this view to a shot…</button>
            <button type="button" role="menuitem" className="pt-menurow" disabled={n === 1} onClick={() => { setOpen(null); onMove(-1) }}>Move earlier</button>
            <button type="button" role="menuitem" className="pt-menurow" disabled={last} onClick={() => { setOpen(null); onMove(1) }}>Move later</button>
            <button type="button" role="menuitem" className="pt-menurow danger" onClick={() => { setOpen(null); onDelete() }}>Delete shot</button>
          </>
        )}
      </Float>
    </li>
  )
}

/** A row's pills (features/set-phases-more.clan): the phase the shot shows, and its move. */
function ShotPills({ set, shot }: { set: SetEntity; shot: Shot }) {
  const ph = phaseLook(set, shotPhase(set, shot.cam))
  const mv = moveOf(set, shot.id)
  return (
    <span className="vw-pills">
      <span className="vw-pill" data-shot-shows={shotPhase(set, shot.cam) ?? 'all'}>{ph.colour && <i className="sv-phasedot" style={{ background: ph.colour }} aria-hidden="true" />}Shows {ph.name}</span>
      {mv && <span className="vw-pill mv" data-shot-has-move={mv.id}>↗ move {fmt(moveLength(mv.move))} s</span>}
    </span>
  )
}

// ── the shot's inspector (Booth) ─────────────────────────────────────────────────────────────────────────────

function NumberField({ label, value, unit, step, min, max, onCommit }: { label: string; value: number; unit: string; step: number; min: number; max: number; onCommit(v: number): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = String(Math.round(value * 100) / 100)
  const commit = (t: string) => {
    const v = Number(t.replace(',', '.'))
    if (t.trim() === '' || !Number.isFinite(v)) return
    const c = Math.max(min, Math.min(max, v))
    if (Math.abs(c - value) > 1e-9) onCommit(c)
  }
  return (
    <label className="si-num">
      <span className="sr-only">{label}</span>
      <input type="text" inputMode="decimal" value={draft ?? shown} onFocus={() => setDraft(shown)} onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => { setDraft(null); commit(e.target.value) }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const v = Math.max(min, Math.min(max, value + (e.key === 'ArrowUp' ? step : -step))); setDraft(null); onCommit(Math.round(v * 100) / 100) }
        }} />
      <i className="si-unit">{unit}</i>
    </label>
  )
}

type ShotInspectorProps = {
  set: SetEntity; shot: Shot; issues: { level: string; msg: string }[]; looking: boolean
  onLook(): void
  onChange(fields: Record<string, unknown>, words: string): void
  /** Play on the plan (features/set-phases-more.clan): start or stop the picked shot's move. */
  onPlay?(on: boolean): void
  onRemoveMove?(id: string): void
}

/** The shot's inspector, one per shot: its fields (the note, the name, the number drafts) are the shot's own and start
 *  again from the shot picked. UAT 2026-12-21 R45: the Note box was one textarea for every shot, its text left from the
 *  last shot, and its blur wrote that text into the shot now picked, so two shots ended up with one note. */
export function ShotInspector(props: ShotInspectorProps) {
  return <ShotFields key={props.shot.id} {...props} />
}

function ShotFields({ set, shot, issues, looking, onLook, onChange, onPlay, onRemoveMove }: ShotInspectorProps) {
  const c = shot.cam
  const [naming, setNaming] = useState(false)
  const q = `"${shot.name}"`
  const eye = shot.kind === 'eye'
  const fov = typeof c.fov === 'number' ? c.fov : 45
  const mm = Math.round(mmOf(fov, shot.aspect))
  const y = c.pos?.[1] ?? 0
  return (
    <section className="si vw-insp" aria-label={`Shot ${shot.name}`} data-shot-inspector={shot.id}>
      <div className="si-crumb pt-mono faint">{set.name} › Shots</div>
      <div className="si-head">
        <div className="si-title">
          {naming ? (
            <input className="sl-rename si-nameinput" autoFocus defaultValue={shot.name} aria-label="Shot name" maxLength={80}
              onBlur={(e) => { setNaming(false); const t = e.target.value.trim(); if (t && t !== shot.name) onChange({ name: t }, `rename shot ${q}`) }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setNaming(false) }} />
          ) : <button type="button" className="si-name" title="Rename" onClick={() => setNaming(true)}>{shot.name}</button>}
          <span className="si-facts pt-mono">{shotFacts(shot)}</span>
        </div>
        <button type="button" className={`btn sm ${looking ? 'primary' : ''}`} aria-pressed={looking} onClick={onLook}>{looking ? 'Step out' : 'Look through'}</button>
      </div>
      {eye && (
        <div className="si-gbody">
          <div className="si-row">
            <span className="si-label">Lens</span>
            <div className="si-ctl vw-lens">
              <div className="si-seg" role="radiogroup" aria-label="Lens presets">
                {LENSES.map((l) => <button key={l} type="button" role="radio" aria-checked={mm === l} className={mm === l ? 'on' : ''} onClick={() => onChange({ fov: fovOf(l, shot.aspect) }, `lens ${l} mm on shot ${q}`)}>{l}</button>)}
              </div>
              <NumberField label="Lens in mm" value={mm} unit="mm" step={1} min={8} max={300} onCommit={(v) => onChange({ fov: fovOf(v, shot.aspect) }, `lens ${fmt(v)} mm on shot ${q}`)} />
            </div>
          </div>
          <div className="si-row">
            <span className="si-label">Camera height</span>
            <div className="si-ctl">
              <NumberField label="Height in metres" value={y} unit="m" step={0.5} min={0.3} max={2000}
                onCommit={(v) => { if (c.pos && c.look) onChange({ ...atHeight({ pos: c.pos, look: c.look }, v) }, `raise shot ${q} to ${fmt(v)} m`) }} />
            </div>
            <span className="si-hint faint">{heightWords(y)} · presets: <button type="button" className="linklike" onClick={() => c.pos && c.look && onChange({ ...atHeight({ pos: c.pos, look: c.look }, 1.7) }, `eye level for shot ${q}`)}>eye level 1.7 m</button> · <button type="button" className="linklike" onClick={() => c.pos && c.look && onChange({ ...atHeight({ pos: c.pos, look: c.look }, 60) }, `drone height for shot ${q}`)}>drone 60 m</button></span>
          </div>
          {c.pos && c.look && (
            // where it stands and what it looks at, in the set's metres (x east, z south), so a camera can be put where
            // the Producer or a plan says (UAT 2026-12-21 R46). Each point's height is a row of its own: the camera's
            // above, the aim's below, so a shot can look up at a stage roof (#561).
            <>
              <div className="si-row">
                <span className="si-label">Stands at</span>
                <div className="si-ctl">
                  <NumberField label="Stands at x in metres" value={c.pos[0]} unit="x m" step={0.5} min={-1e5} max={1e5} onCommit={(v) => onChange({ pos: [v, c.pos![1], c.pos![2]] }, `move shot ${q} to x ${fmt(v)} m`)} />
                  <NumberField label="Stands at z in metres" value={c.pos[2]} unit="z m" step={0.5} min={-1e5} max={1e5} onCommit={(v) => onChange({ pos: [c.pos![0], c.pos![1], v] }, `move shot ${q} to z ${fmt(v)} m`)} />
                </div>
              </div>
              <div className="si-row">
                <span className="si-label">Looks at</span>
                <div className="si-ctl">
                  <NumberField label="Looks at x in metres" value={c.look[0]} unit="x m" step={0.5} min={-1e5} max={1e5} onCommit={(v) => onChange({ look: aimed({ pos: c.pos!, look: [v, c.look![1], c.look![2]] }).look }, `turn shot ${q} to x ${fmt(v)} m`)} />
                  <NumberField label="Looks at z in metres" value={c.look[2]} unit="z m" step={0.5} min={-1e5} max={1e5} onCommit={(v) => onChange({ look: aimed({ pos: c.pos!, look: [c.look![0], c.look![1], v] }).look }, `turn shot ${q} to z ${fmt(v)} m`)} />
                </div>
              </div>
              <div className="si-row">
                <span className="si-label">Aim height</span>
                <div className="si-ctl">
                  <NumberField label="Aim height in metres" value={c.look[1]} unit="m" step={0.5} min={0} max={2000} onCommit={(v) => onChange({ look: [c.look![0], v, c.look![2]] }, `aim shot ${q} at ${fmt(v)} m`)} />
                </div>
                <span className="si-hint faint">Raise it to look up at a roof.</span>
              </div>
            </>
          )}
          <div className="si-row">
            <span className="si-label">Aspect</span>
            <div className="si-seg" role="radiogroup" aria-label="Aspect">
              {ASPECTS.map((a) => {
                const now = aspectId(shot.aspect) === a.id
                // the lens stays the same mm at the new shape (its vertical field changes)
                return <button key={a.id} type="button" role="radio" aria-checked={now} className={now ? 'on' : ''}
                  onClick={() => !now && onChange({ aspect: a.id, fov: fovOf(mmOf(fov, shot.aspect), a.w / a.h) }, `aspect ${a.id} on shot ${q}`)}>{a.id}</button>
              })}
            </div>
          </div>
        </div>
      )}
      {shot.kind !== 'ride' && <ShowsRow set={set} shot={shot} onChange={onChange} />}
      {shot.kind === 'eye' && <MoveGroup set={set} shot={shot} onPlay={onPlay ?? (() => {})} onRemove={onRemoveMove ?? (() => {})} />}
      {shot.kind !== 'ride' && (
        <div className="si-row">
          <span className="si-label" title="See inside tents in this shot's view">Roofs off</span>
          <button type="button" role="switch" aria-checked={c.roof_off === true} aria-label="Tent roofs off in this shot" className={`si-switch ${c.roof_off === true ? 'on' : ''}`}
            onClick={() => onChange({ roof_off: c.roof_off === true ? undefined : true }, `${c.roof_off === true ? 'put the roofs back on' : 'take the roofs off'} shot ${q}`)}><i /></button>
        </div>
      )}
      {shot.kind === 'plan' && <p className="si-facts">A top view of the whole site, square.</p>}
      {shot.kind === 'ride' && <p className="si-facts">Rides {String(c.attach)}: its view is taken where the gondola is at {10} s.</p>}
      <div className="si-row wide">
        <span className="si-label">Note</span>
        <textarea className="vw-note" defaultValue={typeof c.note === 'string' ? c.note : ''} maxLength={2000} rows={2} aria-label="Note"
          onBlur={(e) => { const t = e.target.value.trim(); if (t !== (c.note ?? '')) onChange({ note: t || undefined }, `note on shot ${q}`) }} />
      </div>
      {issues.length > 0 && (
        <ul className="vw-issues">
          {issues.map((i, k) => <li key={k} className={i.level}>{i.msg}</li>)}
        </ul>
      )}
      <p className="si-facts faint">{shot.view ? `Last sent ${new Date(shot.view.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Not sent to the Storyboard yet.'} · lens {lensWords(fov, shot.aspect)} on a 36 mm filmback.</p>
    </section>
  )
}

/** Shows: the phase the shot shows (All, or one of the set's), with what that means. */
function ShowsRow({ set, shot, onChange }: { set: SetEntity; shot: Shot; onChange(fields: Record<string, unknown>, words: string): void }) {
  const now = shotPhase(set, shot.cam)
  const list = phasesOf(set)
  const name = phaseLook(set, now).name
  return (
    <div className="si-row">
      <span className="si-label">Shows</span>
      <div className="si-ctl">
        <div className="si-seg" role="radiogroup" aria-label="The phase this shot shows">
          {[null, ...list.map((p) => p.id)].map((id) => {
            const ph = phaseLook(set, id)
            return (
              <button key={id ?? 'all'} type="button" role="radio" aria-checked={now === id} className={now === id ? 'on' : ''} data-shows={id ?? 'all'}
                onClick={() => now !== id && onChange({ phase: id ?? undefined }, `shot "${shot.name}" shows ${ph.name}`)}>
                {ph.colour && <i className="sv-phasedot" style={{ background: ph.colour }} aria-hidden="true" />}{ph.name}
              </button>
            )
          })}
        </div>
      </div>
      <span className="si-hint faint">{now ? `Its view and Look through show only what stands in ${name}. Picking this shot shows ${name} in the room, and its checks are ${name}’s.` : 'Its view shows everything, whichever phase it stands in.'}</span>
    </div>
  )
}

/** Move: the shot's camera move, made by the Producer (Play on the plan, Remove), or a way to ask for one. */
function MoveGroup({ set, shot, onPlay, onRemove }: { set: SetEntity; shot: Shot; onPlay(on: boolean): void; onRemove(id: string): void }) {
  const mv = moveOf(set, shot.id)
  const played = useSyncExternalStore(planPlayer.subscribe, planPlayer.of)
  const playAt = played && played.cam === shot.id ? played.t : null
  return (
    <div className="vw-move" data-shot-move-group={mv ? mv.id : 'none'}>
      <div className="vw-ghead">Move<span className="pt-mono">{mv ? '1 move' : 'none'}</span></div>
      {mv ? (
        <>
          <b data-move-words="">{moveWords(mv.move)}</b>
          <span className="faint" style={{ fontSize: 12 }}>Straight between keys, as the checks read it. Made by the Producer; ask it to change the move.</span>
          <div className="row">
            <button type="button" className={`btn sm ${playAt !== null ? '' : 'primary'}`} aria-pressed={playAt !== null} onClick={() => onPlay(playAt === null)}>{playAt !== null ? '❚❚ Stop' : '▶ Play on the plan'}</button>
            <span className="pt-mono" style={{ fontSize: 12 }} data-move-time="">{fmt(playAt ?? 0)} / {fmt(moveLength(mv.move))} s</span>
            <span className="pt-grow" />
            <button type="button" className="btn sm ghost" onClick={() => onRemove(mv.id)}>Remove</button>
          </div>
        </>
      ) : (
        <>
          <p className="si-facts">No move. Ask the Producer for one, e.g. “a slow drone rise from the gate, ending on the main stage”.</p>
          <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => fillAsk(askForMove(shot.name))}>Ask for a move</button>
        </>
      )}
    </div>
  )
}

// ── look through ──────────────────────────────────────────────────────────────────────────────────────────────

export function LookThrough({ set, doc, shot, onExit, onMoved, onFailed }: {
  set: SetEntity; doc: ReturnType<typeof useDoc>; shot: Shot; onExit(): void; onMoved(pose: CamPose): void
  /** The view could not be drawn: for the log (the person is told here). */
  onFailed(e: unknown): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [state, setState] = useState<'building' | 'ready' | 'failed'>('building')
  const [why, setWhy] = useState<string | null>(null)
  const [studio, setStudio] = useState<import('./studio').Studio | null>(null)
  const [tries, setTries] = useState(0)
  /** Counts the builds, so a new one is drawn. */
  const [built, setBuilt] = useState(0)
  const live = useRef<CamPose | null>(null)
  const drawing = useRef<{ busy: boolean; again: boolean }>({ busy: false, again: false })
  // The shot's move, played here (features/set-phases-more.clan): a preview only, nothing is written. While it plays or
  // stands part-way, the view is the move's camera at that time and the drags wait; Esc stops it, then steps out.
  const mv = useMemo(() => moveOf(set, shot.id), [set, shot.id])
  const length = mv ? moveLength(mv.move) : 0
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const previewing = !!mv && (playing || t > 0)
  const previewPose = useMemo(() => {
    if (!mv || !previewing) return null
    const p = poseAt(mv.move, t)
    return p ? { pos: p.pos, ...(p.look ? { look: p.look } : {}), ...(p.fov !== null ? { fov: p.fov } : {}) } : null
  }, [mv, previewing, t])
  const preview = useRef<{ pos: Vec3; look?: Vec3; fov?: number } | null>(null)
  useEffect(() => { preview.current = previewPose }, [previewPose])
  const aspect = shot.aspect
  // drawn as a send draws it (shots.ts aimed): a look point under the ground is aimed again, so a move starts from what shows
  const stored = useMemo((): CamPose | null => (shot.cam.pos && shot.cam.look ? aimed({ pos: shot.cam.pos as Vec3, look: shot.cam.look as Vec3 }) : null), [shot.cam.pos, shot.cam.look])

  // the frame: the largest box of the shot's aspect inside the viewport, less a margin
  useEffect(() => {
    const el = box.current
    if (!el) return
    const fit = () => {
      const W = el.clientWidth - 48, H = el.clientHeight - 88
      if (W <= 0 || H <= 0) return
      const w = Math.min(W, H * aspect)
      setSize({ w: Math.round(w), h: Math.round(w / aspect) })
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [aspect])

  // What failed is logged; the person gets the engine's own reason when it has one, a way to try again, and Step out.
  const latest = useRef(onFailed)
  useEffect(() => { latest.current = onFailed })
  const fail = useCallback((e: unknown, words: string | null = null) => {
    setState('failed')
    setWhy(words)
    latest.current(e)
  }, [])

  const draw = useCallback(async () => {
    const s = studio, c = canvas.current
    if (!s || !c) return
    if (drawing.current.busy) { drawing.current.again = true; return }
    drawing.current.busy = true
    try {
      const pose = preview.current ?? live.current ?? stored
      const ok = await s.preview({ ...shot.cam, ...(pose ?? {}) }, aspect, c)
      if (!ok && s.lost) fail(new Error('The browser closed the 3D view'))
    } catch (e) {
      fail(e)
    } finally {
      drawing.current.busy = false
      if (drawing.current.again) { drawing.current.again = false; void draw() }
    }
  }, [studio, shot.cam, stored, aspect, fail])

  // The studio (the same one a send uses), held for as long as this is open: a change to the set builds in it again.
  // (It used to be let go and made anew on every change, each one a WebGL context of its own: #562.)
  useEffect(() => {
    let alive = true
    let release: (() => void) | null = null
    loadStudio().then((m) => {
      if (!alive) return
      const s = m.holdStudio()
      release = m.releaseStudio
      setStudio(s)
    }).catch((e) => { if (alive) fail(e) })
    return () => { alive = false; setStudio(null); release?.() }
  }, [tries, fail])
  // built as the shot's phase stands (features/set-phases-more.clan): only what stands then
  const showsPhase = shotPhase(set, shot.cam)
  const plan = useMemo(() => studioPlan(set, showsPhase), [set, showsPhase])
  useEffect(() => {
    if (!studio) return
    let alive = true
    void (async () => {
      const { images, shas } = await artImages(doc, plan)
      if (!alive) return
      const r = await studio.prepare(plan, images, planKey(plan, shas))
      if (!alive) return
      if (!r.ok) { fail(new Error(r.why ?? 'The set could not be built.'), studio.lost ? null : r.why ?? null); return }
      setState('ready')
      setBuilt((n) => n + 1)
    })().catch((e) => { if (alive) fail(e) })
    return () => { alive = false }
    // doc is read once per plan: a picture swapped in shows on the next plan change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studio, plan, fail])

  useEffect(() => { if (state === 'ready' && size) void draw() }, [state, size, draw, built])

  // moves: drag turns; Alt-drag orbits what it looks at; right- or Shift-drag moves sideways and up; the wheel moves
  // forward; W A S D walk at the camera's height. The camera is written once, when a move ends (one undo step).
  const drag = useRef<{ x: number; y: number; from: CamPose; how: 'turn' | 'orbit' | 'truck' } | null>(null)
  const wheelEnd = useRef<number | null>(null)
  const walking = useRef(false)
  /** The camera this last saved (its camKey): a move already under way goes on from there. */
  const sent = useRef<string | null>(null)
  const moved = useRef(onMoved)
  useEffect(() => { moved.current = onMoved })
  const unwait = () => { if (wheelEnd.current !== null) window.clearTimeout(wheelEnd.current); wheelEnd.current = null }
  const save = useCallback(() => {
    unwait()
    if (!live.current) return
    const p = settled(live.current)
    sent.current = JSON.stringify([p.pos, p.look, shot.cam.fov])
    moved.current(p)
  }, [shot.cam.fov])
  // the wheel and the keys come in bursts: one save when they have stopped
  const saveSoon = () => { unwait(); wheelEnd.current = window.setTimeout(save, 350) }
  const perPx = (from: CamPose) => {
    const d = Math.hypot(from.look[0] - from.pos[0], from.look[1] - from.pos[1], from.look[2] - from.pos[2])
    return Math.max(0.02, d / Math.max(200, size?.w ?? 800))
  }
  // Play: a real-time clock on animation frames; a frame still drawing when the next is due is dropped (draw's guard)
  useEffect(() => {
    if (!playing || !mv) return
    let raf = 0
    const from = performance.now(), t0 = t >= length ? 0 : t
    const tick = (now: number) => {
      const at = Math.min(length, t0 + (now - from) / 1000)
      setT(at)
      if (at >= length) { setPlaying(false); return }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // t is read once, when Play starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, mv, length])
  useEffect(() => { if (state === 'ready' && mv) void draw() }, [t, previewing, state, mv, draw])
  // Space plays and pauses; Esc stops a move that plays or stands part-way (the next Esc steps out)
  const stopped = useRef({ previewing, mv: !!mv })
  useEffect(() => { stopped.current = { previewing, mv: !!mv } }, [previewing, mv])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t0 = e.target as HTMLElement | null
      if (t0?.closest?.('input:not([type="range"]), textarea, select, [contenteditable="true"]')) return
      if (e.key === ' ' && stopped.current.mv) { e.preventDefault(); e.stopImmediatePropagation(); setPlaying((p) => !p); return }
      if (e.key === 'Escape' && stopped.current.previewing) { e.preventDefault(); e.stopImmediatePropagation(); setPlaying(false); setT(0) }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])
  const onDown = (e: React.PointerEvent) => {
    if (!stored || shot.kind !== 'eye' || state !== 'ready' || previewing) return
    e.preventDefault()
    unwait()
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, from: live.current ?? stored, how: e.button === 2 || e.shiftKey ? 'truck' : e.altKey ? 'orbit' : 'turn' }
  }
  const onMove = (e: React.PointerEvent) => {
    const g = drag.current
    if (!g) return
    const dx = e.clientX - g.x, dy = e.clientY - g.y
    live.current = g.how === 'turn' ? turn(g.from, dx * 0.004, -dy * 0.004)
      : g.how === 'orbit' ? orbit(g.from, -dx * 0.006, dy * 0.006)
        : truck(g.from, -dx * perPx(g.from), dy * perPx(g.from))
    void draw()
  }
  const onUp = () => {
    const g = drag.current
    drag.current = null
    if (g && !walking.current) save()
  }
  const onWheel = (e: React.WheelEvent) => {
    if (!stored || shot.kind !== 'eye' || state !== 'ready' || previewing) return
    const from = live.current ?? stored
    const step = -Math.sign(e.deltaY) * Math.max(0.5, perPx(from) * 40)
    live.current = dolly(from, step)
    void draw()
    if (!walking.current) saveSoon()
  }
  useWalk(!!stored && shot.kind === 'eye' && state === 'ready' && !previewing, shot.id, {
    step(right, forward, fast) {
      const from = live.current ?? stored
      if (!from) return
      unwait()
      walking.current = true
      const v = fast ? RUN_MPS : WALK_MPS, by = stride(from, right * v, forward * v)
      live.current = moveBy(from, by)
      // a drag at the same time turns from where the walk has got to
      if (drag.current) drag.current.from = moveBy(drag.current.from, by)
      void draw()
    },
    end() {
      walking.current = false
      if (!drag.current) saveSoon()
    },
  })
  // What is waiting is saved before anything else the person does: another key (undo, Esc), or stepping out.
  const saving = useRef(save)
  useEffect(() => { saving.current = save })
  useEffect(() => {
    const flush = () => { if (wheelEnd.current !== null) saving.current() }
    const key = (e: KeyboardEvent) => { if (!isWalkKey(e.code) && e.key !== 'Shift') flush() }
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('keydown', key, true); flush() }
  }, [])
  // a stored camera that changed (undo, the inspector) wins over the move in hand. Keyed on its values: a re-render
  // that only gives `draw` or the camera arrays a new identity (any document update) must not drop a move mid-drag.
  const camKey = JSON.stringify([shot.cam.pos, shot.cam.look, shot.cam.fov])
  useEffect(() => {
    const ours = sent.current === camKey
    sent.current = null
    if (!ours || !(walking.current || drag.current)) live.current = null
  }, [camKey])
  useEffect(() => { if (state === 'ready') void draw() }, [camKey, state, draw])

  const guides = size && (
    <svg className="vw-guides" width={size.w} height={size.h} aria-hidden="true">
      {[1, 2].map((k) => <line key={`v${k}`} x1={(size.w * k) / 3} x2={(size.w * k) / 3} y1={0} y2={size.h} />)}
      {[1, 2].map((k) => <line key={`h${k}`} y1={(size.h * k) / 3} y2={(size.h * k) / 3} x1={0} x2={size.w} />)}
      <rect className="safe" x={size.w * 0.05} y={size.h * 0.05} width={size.w * 0.9} height={size.h * 0.9} />
    </svg>
  )
  return (
    <div ref={box} className="vw-look" role="region" aria-label={`Looking through ${shot.name}`} data-look-through={shot.id} data-state={size ? state : 'sizing'} onContextMenu={(e) => e.preventDefault()}>
      <div className="vw-lookhead">
        <b>Looking through {shot.name}</b>
        <span className="pt-mono faint">{shotFacts(shot)}</span>
        <span className="pt-grow" />
        {shot.kind === 'eye' && (
          <span className="vw-lookplay">
            <button type="button" className={`btn sm ${playing ? '' : 'primary'}`} disabled={!mv} title={mv ? undefined : 'This shot has no move. Ask the Producer for one.'}
              aria-pressed={playing} data-look-play="" onClick={() => setPlaying((p) => !p)}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
            <span className="pt-mono" data-look-time="">{fmt(t)} / {fmt(length)} s</span>
            <input type="range" min={0} max={length || 1} step={0.1} value={t} disabled={!mv} aria-label="Time in the move"
              onChange={(e) => { setPlaying(false); setT(Number(e.target.value)) }} />
          </span>
        )}
        <button type="button" className="btn sm" onClick={onExit}>Step out <kbd>Esc</kbd></button>
      </div>
      {size && (
        <div className="vw-frame" style={{ width: size.w, height: size.h }}>
          <canvas ref={canvas} width={Math.min(1600, Math.round(size.w * (window.devicePixelRatio || 1)))} height={Math.min(1600, Math.round(size.h * (window.devicePixelRatio || 1)))}
            style={{ width: size.w, height: size.h }} className="vw-canvas" data-look-canvas
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={onWheel} />
          {guides}
          {state === 'building' && <div className="vw-lookwait" role="status">Building the set…</div>}
          {state === 'failed' && (
            <div className="vw-lookwait" role="alert">
              <b>This view could not be drawn</b>
              <span>{why ?? 'We have been told what went wrong. If it happens again, reload the page.'}</span>
              <span>Your set and shots are safe.</span>
              <button type="button" className="btn sm" onClick={() => { setState('building'); setTries((n) => n + 1) }}>Try again</button>
            </div>
          )}
        </div>
      )}
      <LookPhase set={set} phase={showsPhase} />
      <div className="vw-hints" aria-hidden="true">{shot.kind === 'eye' && mv ? 'Space plays · Esc stops the move, then steps out · straight lines between keys, as the checks read it' : shot.kind === 'eye' ? <><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> to walk, <kbd>Shift</kbd> faster · Drag to turn · <kbd>Alt</kbd>-drag to orbit · Right- or <kbd>Shift</kbd>-drag to move · Wheel to go forward · <kbd>Esc</kbd> to step out</> : 'This camera moves with its own rules: change it in the plan.'}</div>
    </div>
  )
}

/** What a look-through shows: "Shows Build: only what stands then", or All. */
function LookPhase({ set, phase }: { set: SetEntity; phase: string | null }) {
  const ph = phaseLook(set, phase)
  return <span className="vw-lookphase" data-look-phase={phase ?? 'all'}>{ph.colour && <i className="sv-phasedot" style={{ background: ph.colour }} aria-hidden="true" />}{phase ? `Shows ${ph.name}: only what stands then` : 'Shows All'}</span>
}
