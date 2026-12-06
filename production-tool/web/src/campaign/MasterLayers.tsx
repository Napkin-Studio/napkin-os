// "The master's layers" in the Art Director's set view (features/delayering.clan, phase 2c; behind flags.layers). Before a
// split: the words box and the layer count, then the send tray, as the Image editor splits a picture. While it runs: what
// it is doing. After: the shared Layers panel with each layer's kind chip and what it does on every size (Background
// remade at each shape; Product and Person kept exactly, placed by the plan; Logo kept exactly, or Use the Brand logo;
// Text kept as lettering, or Set as type once the person confirms the words). The eye ticks a layer off for every size.

import { useState } from 'react'
import type { FormatSet, PersonRef, StackLayer } from '../contracts/types'
import { useBlobUrl } from '../ui/hooks'
import { LayersPanel, type PanelLayer } from '../layers/LayersPanel'
import { frontFirst } from '../layers/model'
import { clampLayers, DEFAULT_LAYERS, MAX_LAYERS, MIN_LAYERS } from '../stages/imageEditor/layerJobs'
import { setMasterLayerAsType, setMasterLayerVisible, splitMaster, type MasterSplitDeps, type SplitState } from './masterLayers'
import { doesOnEverySize, stackFresh, type MasterStack } from './relayout'
import type { TrayOpen } from './SendTray'
import '../layers/layers.css'

export function MasterLayers({ set, ms, state, deps, by, model, brandLogo, onTray, say }: {
  set: FormatSet
  ms?: MasterStack
  state: SplitState
  deps: MasterSplitDeps
  by: PersonRef
  /** The split's model in the tray's words ("Seedream 5.5 Layers"); none: splitting is off for the agency. */
  model?: string
  /** The Brand board (or a linked Brand Clan) has a logo: offered in place of the master's own. */
  brandLogo: boolean
  onTray(t: TrayOpen): void
  say(t: string): void
}) {
  const [words, setWords] = useState('')
  const [count, setCount] = useState(DEFAULT_LAYERS)
  const [again, setAgain] = useState(false)
  const [typing, setTyping] = useState<{ id: string; words: string } | null>(null)
  const fresh = !!ms && stackFresh(set, ms)
  const busy = state.kind === 'splitting' || state.kind === 'reading'

  const send = () => onTray({
    who: 'rhea', title: 'Split the master into layers',
    rows: [{ id: set.id, name: 'The master', words: `Split into up to ${clampLayers(count)} layers${model ? ` · ${model}` : ''}`, paid: true }],
    note: 'Its product, person, logo and lettering come apart onto layers over a filled background. Every size can then be re-laid from them.',
    send: async () => {
      try {
        await splitMaster(deps, set.id, words, count)
        setAgain(false)
        say('Splitting the master into layers')
      } catch (e) {
        say(e instanceof Error ? e.message : 'The split could not be sent.')
      }
    },
  })

  const form = (
    <div className="lyr-split">
      <label className="lyr-field">What to separate <span className="faint">(optional)</span>
        <textarea rows={2} maxLength={1000} value={words} placeholder="The carton, the headline, the logo…" onChange={(e) => setWords(e.target.value)} />
      </label>
      <label className="lyr-field lyr-count">Layers
        <input type="number" min={MIN_LAYERS} max={MAX_LAYERS} value={count} onChange={(e) => setCount(clampLayers(Number(e.target.value) || DEFAULT_LAYERS))} />
      </label>
      <div className="lyr-row2">
        <button type="button" className="btn sm primary" disabled={!model || !set.master.asset} title={!model ? 'Splitting is off for your agency' : undefined} onClick={send}>Split the master into layers…</button>
        {again && <button type="button" className="btn sm ghost" onClick={() => setAgain(false)}>Cancel</button>}
      </div>
    </div>
  )

  if (busy) {
    return (
      <div className="bsec lyr-master" aria-label="The master's layers">
        <h4>The master's layers</h4>
        <p className="faint" role="status">{state.kind === 'splitting' ? 'Splitting the master into layers…' : 'Naming its layers…'}</p>
      </div>
    )
  }
  if (!ms || !fresh || again || state.kind === 'failed') {
    return (
      <div className="bsec lyr-master" aria-label="The master's layers">
        <h4>The master's layers</h4>
        {state.kind === 'failed' && <p className="ie-error" role="alert">{state.message ?? 'The split did not work.'} Try again.</p>}
        <p className="faint">{ms && !fresh ? 'The master changed since it was split: split it again to re-lay the sizes from its layers.'
          : 'Split the master into layers: its product, logo and lettering are then kept exactly on every size, re-laid by the plan.'}</p>
        {form}
      </div>
    )
  }

  const layer = (id: string) => ms.layers.find((l) => l.id === id)
  const rows: PanelLayer[] = frontFirst(ms.layers).map((l) => ({
    id: l.id, name: l.name, kind: l.kind, asset: l.asset, visible: l.visible !== false, locked: l.locked, guessed: l.guessed, asType: !!l.text?.as_type,
  }))
  const extra = (p: PanelLayer) => {
    const l = layer(p.id)
    if (!l) return null
    if (typing?.id === l.id) return <TypeConfirm layer={l} words={typing.words} onWords={(w) => setTyping({ id: l.id, words: w })} onCancel={() => setTyping(null)}
      onSet={() => { const w = typing.words; setTyping(null); void setMasterLayerAsType(deps.doc, set.id, l.id, w, by).then(() => say('Set as type on every size · Update sizes lays it')) }} />
    return (
      <>
        <span className="lyr-does">{doesOnEverySize(l)}</span>
        {l.kind === 'text' && l.visible !== false && (l.text?.as_type
          ? <button type="button" className="btn xs ghost" onClick={() => void setMasterLayerAsType(deps.doc, set.id, l.id, null, by)}>Keep as lettering</button>
          : <button type="button" className="btn xs ghost" onClick={() => setTyping({ id: l.id, words: l.text?.words ?? '' })}>Set as type…</button>)}
        {l.kind === 'logo' && brandLogo && (l.visible !== false
          ? <button type="button" className="btn xs ghost" onClick={() => void setMasterLayerVisible(deps.doc, set.id, l.id, false).then(() => say('The Brand logo goes on every size · Update sizes lays it'))}>Use the Brand logo</button>
          : <button type="button" className="btn xs ghost" onClick={() => void setMasterLayerVisible(deps.doc, set.id, l.id, true)}>Use the master's logo</button>)}
      </>
    )
  }
  return (
    <>
      <LayersPanel className="bsec lyr-panel lyr-master" title="The master's layers" hint="on every size" layers={rows} extra={extra}
        onVisible={(id, v) => {
          if (layer(id)?.kind === 'background') return
          void setMasterLayerVisible(deps.doc, set.id, id, v).then(() => say(`${v ? 'On' : 'Off'} on every size · Update sizes lays it out again`))
        }} />
      <div className="lyr-row2 lyr-again"><button type="button" className="btn xs ghost" onClick={() => setAgain(true)}>Split again…</button></div>
    </>
  )
}

/** Set as type: the words Claude read beside the lettering, which the person confirms or corrects first (owner Q2). */
function TypeConfirm({ layer, words, onWords, onSet, onCancel }: { layer: StackLayer; words: string; onWords(w: string): void; onSet(): void; onCancel(): void }) {
  const url = useBlobUrl(layer.asset)
  return (
    <div className="lyr-typeconfirm" role="group" aria-label={`Set ${layer.name} as type`}>
      <span className="lyr-crop lyr-cropsm">{url && <img src={url} alt={`The lettering of ${layer.name}`} />}</span>
      <label className="lyr-field">The words, as the lettering reads
        <textarea rows={2} maxLength={2000} value={words} autoFocus onChange={(e) => onWords(e.target.value)} />
      </label>
      <div className="lyr-row2">
        <button type="button" className="btn xs primary" disabled={!words.trim()} onClick={onSet}>Set as type</button>
        <button type="button" className="btn xs ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}
