// The Shots picker (features/pt-step-controls.clan, phase 1; mock pt-step-controls-v1 band-off, band-refused, states):
// beside the length in the Storyboard band, Auto or an exact number of drawn shots (2, 3, 4, 6, 8, 10, 12, Other… up to
// 24), kept on the storyboard (shot_count). A count that cannot fit the length is dashed; picked, it is refused with the
// two fixes as buttons (the length that fits it, the count that fits the length). One under the clip model's shortest
// clip, or over its longest, is allowed with a warning. While Claude decides is on, the picker shows "Shots · Claude",
// off, with that reason.

import { useRef, useState } from 'react'
import { SHOT_FIT } from '../contracts/load'
import { countFits, SHOT_COUNTS, type ClipRange, type CountFit } from '../lib/shots'
import { Float } from '../ui/Float'

export const CLAUDE_COUNTS = 'The Producer decides the number. Turn Producer decides off to set it.'

export function ShotsPicker({ count, targetS, clip, decides, busy, onPick, onLength }: {
  /** The storyboard's shot_count (absent: Auto). */
  count: number | undefined
  targetS: number
  clip: ClipRange
  /** Claude decides is on: the picker is off, with that reason. */
  decides: boolean
  /** A plan is under way: change it for the next one. */
  busy?: boolean
  onPick: (count: number | null) => void
  onLength: (seconds: number) => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [other, setOther] = useState<string | null>(null)
  if (decides) {
    return <button type="button" className="pick sb-shots" disabled title={CLAUDE_COUNTS} aria-label={`Shots: Producer decides. ${CLAUDE_COUNTS}`}><span className="lb">Shots</span> Producer</button>
  }
  const fit = count ? countFits(count, targetS, clip) : undefined
  const tone = !fit ? '' : !fit.ok ? 'bad' : fit.warn ? 'warn' : ''
  const pick = (n: number | null) => { setOther(null); if (n !== (count ?? null)) onPick(n) }
  const keepOther = () => {
    const n = Math.round(Number(other))
    if (Number.isFinite(n) && n >= SHOT_FIT.minCount && n <= SHOT_FIT.maxCount) pick(n)
    else setOther(null)
  }
  const why = busy ? 'Planning: change it for the next plan' : fit && !fit.ok ? fit.head : 'How many shots the plan makes'
  return (
    <>
      <button ref={ref} type="button" className={`pick sb-shots ${tone}`} aria-haspopup="dialog" aria-expanded={open} disabled={busy}
        title={why} onClick={() => setOpen(!open)}><span className="lb">Shots</span> {count ?? 'Auto'}</button>
      <Float anchor={ref} open={open} onClose={() => { setOpen(false); setOther(null) }} role="dialog" label="Shots in this film" className="pt-menu shots-pop">
        <div className="lbl">Shots in this film</div>
        <button type="button" className="shots-auto" aria-pressed={!count} onClick={() => pick(null)}>
          <span>Auto</span><small>as many as the script’s moments</small>
        </button>
        <div className="shots-nums" role="group" aria-label="Exact number of shots">
          {SHOT_COUNTS.map((n) => {
            const f = countFits(n, targetS, clip)
            const on = n === count
            return (
              <button key={n} type="button" aria-pressed={on} className={on ? (f.ok ? 'on' : 'bad') : f.ok ? '' : 'off'}
                title={f.ok ? f.words : `${n} shots don’t fit in ${targetS} s`} onClick={() => pick(n)}>{n}</button>
            )
          })}
          {other === null
            ? <button type="button" className={`wide ${count && !(SHOT_COUNTS as readonly number[]).includes(count) ? (fit?.ok ? 'on' : 'bad') : ''}`}
                aria-pressed={!!count && !(SHOT_COUNTS as readonly number[]).includes(count)} onClick={() => setOther(String(count ?? ''))}>
                {count && !(SHOT_COUNTS as readonly number[]).includes(count) ? count : 'Other…'}
              </button>
            : <input type="number" className="wide" inputMode="numeric" min={SHOT_FIT.minCount} max={SHOT_FIT.maxCount} step={1} autoFocus
                aria-label={`Shots, ${SHOT_FIT.minCount} to ${SHOT_FIT.maxCount}`} value={other} placeholder={`${SHOT_FIT.minCount}–${SHOT_FIT.maxCount}`}
                onChange={(e) => setOther(e.target.value)} onBlur={keepOther}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); keepOther() }
                  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOther(null) }
                }} />}
        </div>
        {fit && <FitNote fit={fit} onPick={pick} onLength={(s) => { setOpen(false); onLength(s) }} />}
      </Float>
    </>
  )
}

/** Under the numbers: the count's fit in words, and on a refusal its two fixes as buttons. */
function FitNote({ fit, onPick, onLength }: { fit: CountFit; onPick: (n: number) => void; onLength: (s: number) => void }) {
  if (!fit.ok) {
    return (
      <div className="shots-msg bad" role="alert">
        <b>{fit.head}</b> A shot runs {SHOT_FIT.minShotS} to {SHOT_FIT.maxShotS} s.
        <div className="actrow">
          {fit.fixes.targetS !== undefined && <button type="button" className="btn sm" onClick={() => onLength(fit.fixes.targetS!)}>Make it {fit.fixes.targetS} s</button>}
          {fit.fixes.count !== undefined && <button type="button" className="btn sm" onClick={() => onPick(fit.fixes.count!)}>{fit.fixes.count} shots</button>}
        </div>
      </div>
    )
  }
  if (fit.warn) return <div className="shots-msg warn" role="status">{fit.warn.words}</div>
  return <div className="shots-msg" role="status">{fit.words}</div>
}
