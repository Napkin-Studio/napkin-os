// The model menu (features/model-choice.clan, look: features/production-tool-look.clan):
// which model makes the next version. A chip that opens a floating list: each model
// with its provider and note, never a price (owner, 2026-10-13: costs show only in History). It appears only where a version is made again;
// a first draw runs the routed default. The relay checks every pick, and falls back
// to Runway's default when the picked provider cannot make it (features/runway-fallback.clan).
// Auto (features/claude-layer.clan item 13): where the menu offers it, its first item is "Auto" and the menu starts on it;
// Dex then picks the model for the job. A model picked here stays the pick, the routed default too.

import { useCallback, useRef, useState } from 'react'
import { useConfig } from '../app/context'
import { autoOffered, modelChoicesFor, sameOption, shownPick, type ModelOption, type ModelPickValue } from '../capabilities'
import type { ModelChoice, Op } from '../contracts/types'
import { Float } from './Float'

const keyOf = (c: ModelChoice) => `${c.provider}:${c.model}`

/** The menu's heading in the words of what it makes (UAT round 1 IMG-21: "Make the next version with" over views). */
const PICK_HEAD: Partial<Record<Op, string>> = {
  generate: 'Make the picture with', view: 'Make the views with', frame: 'Draw the frame with', region_edit: 'Change it with',
  clip: 'Make the clip with', clip_edit: 'Change the clip with', resize: 'Make the sizes with',
}

/** A provider's small square mark: the first letter on its colour. */
function ProviderMark({ provider }: { provider: string }) {
  return <span className={`pmark pmark-${provider}`} aria-hidden="true">{provider.slice(0, 1).toUpperCase()}</span>
}

/** Auto's mark: a lowercase "a" in the provider-mark square. */
function AutoMark() {
  return <span className="pmark pmark-auto" aria-hidden="true">a</span>
}

/** Auto as a menu item, first in the list (features/claude-layer.clan item 13). No price, ever. */
export function AutoItem({ on, onPick }: { on: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitem" className={`fmi mmi mmi-auto ${on ? 'on' : ''}`} aria-current={on || undefined} onClick={onPick}>
      <AutoMark />
      <span className="fmi-text">
        <b>Auto</b>
        <small>Dex picks the model for this job</small>
      </span>
      {on && <span className="fmi-hint">✓</span>}
    </button>
  )
}

/** The models as menu items: name and mark, provider and note. */
export function ModelItems({ options, current, tagOther, onPick }: {
  options: ModelOption[]
  current?: ModelChoice
  /** Marks the models from another provider than this one (a failed job's). */
  tagOther?: string
  onPick: (o: ModelOption) => void
}) {
  return options.map((o) => {
    const on = sameOption(o, current)
    return (
      <button key={keyOf(o)} type="button" role="menuitem" className={`fmi mmi ${on ? 'on' : ''}`} aria-current={on || undefined} onClick={() => onPick(o)}>
        <ProviderMark provider={o.provider} />
        <span className="fmi-text">
          <b>{o.label}{tagOther && o.provider !== tagOther && <span className="mmi-tag">another provider</span>}</b>
          <small>{o.provider}{o.note ? ` · ${o.note}` : ''}</small>
        </span>
        {on && <span className="fmi-hint">✓</span>}
      </button>
    )
  })
}

export function ModelPick({ op, value, onChange }: { op: Op; value?: ModelPickValue; onChange: (c: ModelPickValue) => void }) {
  const { config } = useConfig()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const options = modelChoicesFor(op, config)
  if (options.length < 2) return null
  const auto = autoOffered(op, config)
  const shown = shownPick(value, auto)
  const chosen = shown === 'auto' ? undefined : options.find((o) => sameOption(o, shown)) ?? options[0]
  return (
    <span className="modelpick" onClick={(e) => e.stopPropagation()}>
      <button ref={ref} type="button" className={`modelchip ${open ? 'open' : ''}`} aria-haspopup="menu" aria-expanded={open}
        aria-label={chosen ? `Model for the next version: ${chosen.label} (${chosen.provider})` : 'Model for the next version: Auto, Dex picks'}
        title={chosen ? chosen.note : 'Dex picks the model for this job'} onClick={() => setOpen(!open)}>
        {chosen ? <ProviderMark provider={chosen.provider} /> : <AutoMark />}
        {chosen ? chosen.label : 'Auto'}
        <span className="caret" aria-hidden="true">▾</span>
      </button>
      <Float anchor={ref} open={open} onClose={close} label="Model for the next version" className="modelmenu">
        <div className="fhead">{PICK_HEAD[op] ?? 'Make it with'}</div>
        {auto && <AutoItem on={!chosen} onPick={() => { onChange('auto'); close() }} />}
        <ModelItems options={options} current={chosen} onPick={(o) => { onChange({ provider: o.provider, model: o.model }); close() }} />
      </Float>
    </span>
  )
}
