// One layer in the Booth (features/delayering.clan, phases 2d and 2e): the Booth shows the clicked thing, one at a time.
// Crumb "← Picture › Bottle"; its name, kind, place and size in pixels (mono, editable), opacity, Hide and Lock; then its
// actions, one shown at a time like the picture's: Set as type (text layers, only once a person confirmed the words
// against the crop), Use as logo, Fill behind, Regenerate this layer, Save as reference, Merge down, Delete. Every change
// is an Edits row with its undo; nothing is saved until Apply (Use as logo and Save as reference write a reference, as
// naming a picture on the canvas does). With several layers picked, LayersPicked offers align, Merge, Hide and Delete.

import { useEffect, useRef, useState, type RefObject } from 'react'
import { REF_ROLES, type RefRole } from '../../contracts/types'
import { KIND_WORDS, LAYER_KINDS, type LayerKind, type StackLayer } from '../../layers/types'
import { useBlobUrl } from '../../ui/hooks'
import type { LayerOp, LayerPatch } from './edits'
import { setAsTypeProblem, wordsToConfirm } from './layerEdits'

export type LayerAct = 'type' | 'logo' | 'fill' | 'regen' | 'ref' | 'merge' | 'delete'

export interface LayerBoothActions {
  /** A change to this layer as an Edits row; `run` joins a run of the same change (the opacity slider). */
  patch: (op: LayerOp, patch: LayerPatch, run?: string) => void
  confirmWords: (words: string) => void
  setAsType: () => void
  useAsLogo: () => void
  /** Opens the send tray (Fill behind runs the editor's Remove on the background under the layer). */
  fillBehind: () => void
  regenerate: (words: string) => void
  saveRef: (role: RefRole, key: string) => void
  mergeDown: () => void
  remove: () => void
  pickVariant: (i: number) => void
}

const fmt = (n: number) => String(Math.round(n * 100) / 100)
const roleWord = (r: RefRole) => r.replace(/_/g, ' ')
const keyFrom = (name: string) => (name.toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/^[^a-z]+/, '').slice(0, 24) || 'layer').padEnd(2, 'x')

export function LayerBooth({ layer, below, hasBackground, running, regionOn, error, note, fillRef, regenRef, act, onAct, onBack, actions }: {
  layer: StackLayer
  /** The layer under it (Merge down's partner). */
  below?: StackLayer
  /** There is a background layer to fill (Fill behind). */
  hasBackground: boolean
  running: boolean
  /** Remove and Fill run for this agency (controls.regionEditFrames). */
  regionOn: boolean
  error?: string | null
  note?: string | null
  fillRef: RefObject<HTMLButtonElement | null>
  regenRef: RefObject<HTMLButtonElement | null>
  act: LayerAct
  onAct: (a: LayerAct) => void
  onBack: () => void
  actions: LayerBoothActions
}) {
  const url = useBlobUrl(layer.asset)
  const l = layer
  // Shown from its top: the crumb back, whatever the Booth was scrolled to.
  const top = useRef<HTMLDivElement>(null)
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'nearest' }) }, [l.id])
  const isText = l.kind === 'text'
  const shownAct: LayerAct = act === 'type' && !isText ? 'logo' : act
  const geom = (field: 'x' | 'y' | 'w' | 'h' | 'rotation', raw: string) => {
    const n = Number(raw)
    if (!Number.isFinite(n)) return
    // Within what a stack keeps (layer-stack.schema.json: a box within ±100000 px, an angle within ±360).
    const v = field === 'rotation' ? Math.max(-360, Math.min(360, n)) : Math.max(-100000, Math.min(100000, n))
    if (field === 'rotation') { if (Math.abs(v - l.rotation) > 0.005) actions.patch('rotate', { rotation: v }) ; return }
    if ((field === 'w' || field === 'h') && v <= 0) return
    const box = { ...l.box, [field]: v }
    if (Math.abs(box[field] - l.box[field]) > 0.005) actions.patch('box', { box })
  }
  const field = (f: 'x' | 'y' | 'w' | 'h' | 'rotation', label: string) => {
    const value = f === 'rotation' ? l.rotation : l.box[f]
    return (
      <label key={f}>{label}
        <input key={`${l.id}-${f}-${value}`} className="pt-mono" inputMode="decimal" aria-label={`${label === '°' ? 'Rotation' : label} of ${l.name}`} defaultValue={fmt(value)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = fmt(value); e.currentTarget.blur() } }}
          onBlur={(e) => geom(f, e.currentTarget.value)} />
      </label>
    )
  }
  return (
    <>
      <div ref={top} className="sp-crumb"><button type="button" onClick={onBack}>← Picture</button><span>›</span><b>{l.name}</b>
        <button type="button" className="x" onClick={onBack} title="Back to the picture (Esc)" aria-label="Back to the picture">×</button></div>
      <section className="bsec lyr-one" aria-label={`Layer ${l.name}`}>
        <div className="lyr-crop">{url && <img src={url} alt={l.name} />}</div>
        <label className="lyr-field">Name
          <input key={`${l.id}-name-${l.name}`} className="input" defaultValue={l.name} maxLength={200} aria-label="Layer name"
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
            onBlur={(e) => { const name = e.currentTarget.value.trim(); if (name && name !== l.name) actions.patch('rename', { name }) }} />
        </label>
        <label className="lyr-field">Kind
          <select className="input" value={l.kind} aria-label="Layer kind" onChange={(e) => actions.patch('kind', { kind: e.target.value as LayerKind })}>
            {LAYER_KINDS.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}
          </select>
        </label>
        <div className="lyr-geom" role="group" aria-label="Place and size, in the picture's pixels">
          {field('x', 'x')}{field('y', 'y')}{field('w', 'w')}{field('h', 'h')}{field('rotation', '°')}
        </div>
        <label className="lyr-opacity">Opacity
          <input type="range" min={0} max={100} value={Math.round(l.opacity * 100)} aria-label={`Opacity of ${l.name}`}
            onChange={(e) => actions.patch('opacity', { opacity: Number(e.target.value) / 100 }, `opacity:${l.id}`)} />
          <span className="pt-mono">{Math.round(l.opacity * 100)}%</span>
        </label>
        <div className="lyr-row2">
          <button type="button" className="btn sm" onClick={() => actions.patch(l.visible ? 'hide' : 'show', { visible: !l.visible })}>{l.visible ? 'Hide' : 'Show'}</button>
          <button type="button" className="btn sm" onClick={() => actions.patch(l.locked ? 'unlock' : 'lock', { locked: !l.locked })}>{l.locked ? 'Unlock' : 'Lock'}</button>
          <span className="spacer" />
          {l.guessed && <span className="lyr-guess" title="What was behind the layers was filled in by the model">Hidden areas are a guess</span>}
        </div>
        {(l.variants?.length ?? 0) > 1 && (
          <div className="lyr-field">Versions of this layer
            <div className="lyr-variants" role="group" aria-label="Versions of this layer">
              {l.variants!.map((v, i) => <Variant key={`${v.asset}-${i}`} sha={v.asset} n={i + 1} on={(l.active_variant ?? 0) === i} onPick={() => actions.pickVariant(i)} />)}
            </div>
          </div>
        )}
      </section>
      <section className="bsec lyr-acts" aria-label="What to do with this layer">
        <h4>What to do with it</h4>
        <div className="pt-seg lyr-actseg" role="group" aria-label="Layer actions">
          {isText && <button type="button" aria-pressed={shownAct === 'type'} onClick={() => onAct('type')}>Set as type</button>}
          <button type="button" aria-pressed={shownAct === 'logo'} onClick={() => onAct('logo')}>Use as logo</button>
          {regionOn && <button type="button" aria-pressed={shownAct === 'fill'} onClick={() => onAct('fill')}>Fill behind</button>}
          <button type="button" aria-pressed={shownAct === 'regen'} onClick={() => onAct('regen')}>Regenerate</button>
          <button type="button" aria-pressed={shownAct === 'ref'} onClick={() => onAct('ref')}>Save as reference</button>
          <button type="button" aria-pressed={shownAct === 'merge'} onClick={() => onAct('merge')}>Merge down</button>
          <button type="button" aria-pressed={shownAct === 'delete'} onClick={() => onAct('delete')}>Delete</button>
        </div>
        {shownAct === 'type' && isText && <SetAsType key={`${l.id}-${l.text?.words ?? ''}-${l.text?.confirmed ?? false}`} layer={l} url={url} running={running} actions={actions} />}
        {shownAct === 'logo' && (
          <div className="lyr-act">
            <span className="faint">Makes this layer the project&apos;s logo on the Brand board: the sizes take it from there. A Brand Clan is never changed.</span>
            <div className="lyr-row2"><span className="spacer" /><button type="button" className="btn sm dark" disabled={running} onClick={actions.useAsLogo}>Use as logo</button></div>
          </div>
        )}
        {shownAct === 'fill' && regionOn && (
          <div className="lyr-act">
            <span className="faint">Fills what is behind {l.name} again, on the background: for when it was not filled or looks wrong. The layer stays where it is.</span>
            <div className="lyr-row2"><span className="spacer" />
              <button ref={fillRef} type="button" className="btn sm dark" disabled={running || !hasBackground || l.kind === 'background'} onClick={actions.fillBehind}
                title={l.kind === 'background' ? 'The background has nothing behind it' : !hasBackground ? 'This picture has no background layer' : undefined}>Fill behind</button></div>
          </div>
        )}
        {shownAct === 'regen' && <Regenerate key={l.id} layer={l} running={running} regenRef={regenRef} actions={actions} />}
        {shownAct === 'ref' && <SaveRef key={l.id} layer={l} running={running} actions={actions} />}
        {shownAct === 'merge' && (
          <div className="lyr-act">
            <span className="faint">{below ? `Makes ${l.name} and ${below.name} one layer, as they look now.` : `${l.name} is the bottom layer: there is nothing to merge it into.`}</span>
            <div className="lyr-row2"><span className="spacer" /><button type="button" className="btn sm dark" disabled={running || !below} onClick={actions.mergeDown}>Merge down</button></div>
          </div>
        )}
        {shownAct === 'delete' && (
          <div className="lyr-act">
            <span className="faint">Takes {l.name} out of the picture. Its undo in Edits brings it back.</span>
            <div className="lyr-row2"><span className="spacer" /><button type="button" className="btn sm dark" disabled={running} onClick={actions.remove}>Delete {l.name}</button></div>
          </div>
        )}
        {error && <div role="alert" className="ie-error">{error}</div>}
        {note && !error && <div role="status" className="ie-note faint">{note}</div>}
      </section>
    </>
  )
}

/** Set as type: the words beside the crop, confirmed or corrected by the person first (design.ux.text_layers). */
function SetAsType({ layer, url, running, actions }: { layer: StackLayer; url?: string; running: boolean; actions: LayerBoothActions }) {
  const said = wordsToConfirm(layer)
  const [words, setWords] = useState(said.words)
  const confirmed = said.confirmed && said.by === 'person' && words === said.words
  const problem = setAsTypeProblem(layer)
  const who = said.by === 'claude' ? 'The Retouch agent read these words.' : said.by === 'person' ? (said.confirmed ? 'You confirmed these words.' : 'Your words.') : "These come from the layer's name."
  return (
    <div className="lyr-act">
      <div className="lyr-words">
        <div className="lyr-crop">{url && <img src={url} alt={`The lettering of ${layer.name}`} />}</div>
        <div className="lyr-field">
          <span className="lyr-said"><b>{who}</b> {confirmed ? 'They are set exactly as they read here.' : 'Check them against the crop and correct them before they are set.'}</span>
          <textarea className="textarea" rows={3} aria-label="The words on this layer" value={words} maxLength={2000} onChange={(e) => setWords(e.target.value)} />
        </div>
      </div>
      <div className="lyr-row2">
        <span className="faint">{confirmed ? 'The lettering hides and the words are set as type in its place.' : 'Words are never set without your check.'}</span>
        <span className="spacer" />
        {!confirmed && <button type="button" className="btn sm" disabled={running || !words.trim()} onClick={() => actions.confirmWords(words)}>These are the words</button>}
        <button type="button" className="btn sm dark" disabled={running || !confirmed || !!problem} onClick={actions.setAsType}
          title={confirmed ? undefined : 'Confirm the words first'}>Set as type</button>
      </div>
    </div>
  )
}

function Regenerate({ layer, running, regenRef, actions }: { layer: StackLayer; running: boolean; regenRef: RefObject<HTMLButtonElement | null>; actions: LayerBoothActions }) {
  const [words, setWords] = useState('')
  return (
    <div className="lyr-act">
      <label className="faint" htmlFor="lyr-regen">What should {layer.name} be?</label>
      <textarea id="lyr-regen" className="textarea" rows={2} maxLength={1000} placeholder="e.g. the same bottle in green glass" value={words} disabled={running} onChange={(e) => setWords(e.target.value)} />
      <div className="lyr-row2">
        <span className="faint">Drawn again from this layer; it keeps its place, and the old one stays to flip back to.</span>
        <span className="spacer" />
        <button ref={regenRef} type="button" className="btn sm dark" disabled={running || !words.trim()} onClick={() => actions.regenerate(words.trim())}>Regenerate</button>
      </div>
    </div>
  )
}

function SaveRef({ layer, running, actions }: { layer: StackLayer; running: boolean; actions: LayerBoothActions }) {
  const guess: RefRole = layer.kind === 'logo' ? 'logo' : layer.kind === 'person' ? 'character' : layer.kind === 'product' ? 'product' : layer.kind === 'background' ? 'location' : 'prop'
  const [role, setRole] = useState<RefRole>(guess)
  const [key, setKey] = useState(keyFrom(layer.name))
  return (
    <div className="lyr-act">
      <span className="faint">Keeps this layer&apos;s pixels as a named reference, to use with @{key || 'name'} anywhere in the project.</span>
      <div className="lyr-row2">
        <select className="input" aria-label="What it is" value={role} onChange={(e) => setRole(e.target.value as RefRole)}>
          {REF_ROLES.map((r) => <option key={r} value={r}>{roleWord(r)}</option>)}
        </select>
        <input className="input" aria-label="Its name" value={key} maxLength={24} onChange={(e) => setKey(e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 24))} />
        <span className="spacer" />
        <button type="button" className="btn sm dark" disabled={running || key.length < 2} onClick={() => actions.saveRef(role, key)}>Save</button>
      </div>
    </div>
  )
}

function Variant({ sha, n, on, onPick }: { sha: string; n: number; on: boolean; onPick: () => void }) {
  const url = useBlobUrl(sha)
  return <button type="button" className={`lyr-variant ${on ? 'on' : ''}`} aria-pressed={on} aria-label={`Version ${n} of this layer`} onClick={onPick}>{url && <img src={url} alt="" />}</button>
}

/** Several layers picked: align them, merge them, hide them or delete them (each one Edits row). */
export function LayersPicked({ count, running, onAlign, onMerge, onHide, onDelete, onClear }: {
  count: number
  running: boolean
  onAlign: (to: 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom') => void
  onMerge: () => void
  onHide: () => void
  onDelete: () => void
  onClear: () => void
}) {
  return (
    <div className="lyr-multi" role="group" aria-label={`${count} layers picked`}>
      <b>{count} layers picked</b>
      <select className="input" aria-label="Align" value="" disabled={running} onChange={(e) => { if (e.target.value) onAlign(e.target.value as never) }}>
        <option value="">Align…</option>
        <option value="left">Left edges</option><option value="centre">Centres</option><option value="right">Right edges</option>
        <option value="top">Tops</option><option value="middle">Middles</option><option value="bottom">Bottoms</option>
      </select>
      <button type="button" className="btn sm" disabled={running} onClick={onMerge}>Merge</button>
      <button type="button" className="btn sm" disabled={running} onClick={onHide}>Hide</button>
      <button type="button" className="btn sm" disabled={running} onClick={onDelete}>Delete</button>
      <button type="button" className="btn sm ghost" onClick={onClear}>Done</button>
    </div>
  )
}
