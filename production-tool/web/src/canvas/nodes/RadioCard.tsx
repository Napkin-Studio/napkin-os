// The Radio ad's card on the canvas (features/audio-studio.clan; mock Canvas): its name and booked length, how many of its
// lines are recorded, its sounds along the ad, play once there is a mix, and what is linked into it.

import { useContext, useEffect, useRef } from 'react'
import { useDoc, useJobsTick, useServices } from '../../app/context'
import { arrangeRadio, outstanding } from '../../../../clan-store/src'
import type { Radio } from '../../contracts/types'
import { renameRadio } from '../../radio/edits'
import { InputsStrip } from '../../stages/InputsStrip'
import { useAssetUrl } from '../../rooms/media'
import { useProjectName } from '../../ui/useDownload'
import { isMaking, linesDone, mixOf, radioCues, radioJobs } from '../../radio/radio'
import { CardChromeContext } from './cardChrome'
import { AtWork, Card } from './cards'
import { PlayButton } from './mediaCards'
import { usePlayer } from './usePlayer'

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : s)

export function RadioCard({ id, onOpen, openButton, renaming, onRenamed }: { id?: string; onOpen: () => void; openButton?: boolean; renaming?: boolean; onRenamed?: () => void }) {
  useJobsTick()
  const chrome = useContext(CardChromeContext)
  const doc = useDoc()
  const project = useProjectName()
  const radio = id ? doc.radios?.[id] : undefined
  const mix = radio ? mixOf(doc, radio.id) : null
  const url = useAssetUrl(mix?.mp3 ?? mix?.wav)
  const player = usePlayer(url)
  if (!radio) return null
  const cues = radioCues(doc, radio.id)
  const lines = linesDone(doc, radio.id)
  const jobs = radioJobs(doc, radio.id)
  const making = jobs.filter(isMaking)
  const mixing = making.some((j) => j.op === 'audio_mix')
  const failed = !making.length && jobs.at(-1)?.state === 'failed'
  const plan = arrangeRadio(doc, radio.id)
  const changed = outstanding(doc, { kind: 'radio', id: radio.id }).filter((o) => o.why === 'stale').length
  const words = cues.filter((c) => c.kind === 'line').map((c) => c.text).join(' ')
  const name = chrome.title(radio.title, 'Radio', project)
  return (
    <Card icon="radio" kind="Radio" name={renaming ? <NameBox radio={radio} onDone={onRenamed} /> : name} meta={`${Math.round(radio.length_s)} s`}
      onOpen={onOpen} openButton={openButton} className={making.length ? 'writing' : ''} inputs={<InputsStrip nodeId={radio.id} />} style={{ height: '100%' }}>
      {cues.length ? (
        <>
          <p className="bl-excerpt">{words ? short(words, 110) : 'No lines yet, only sounds.'}</p>
          <div className="rad-strip">
            {mix && <PlayButton player={player} className="playbtn rad-play" label={name} />}
            {mix && <audio {...player.bind} />}
            <span className="rad-bars" role="img" aria-label={`${cues.length} ${cues.length === 1 ? 'sound' : 'sounds'} in the ad`}>
              {plan.items.filter((x) => !x.under && x.length_s > 0).map((x) => <i key={x.cue_id} className={`k-${x.kind} ${x.estimated ? '' : 'made'}`} style={{ flexGrow: x.length_s }} />)}
              {player.at > 0 && <b style={{ left: `${Math.min(100, (player.at / radio.length_s) * 100)}%` }} />}
            </span>
          </div>
          <span className="bl-meta">{lines.of ? `${lines.done} of ${lines.of} ${lines.of === 1 ? 'line' : 'lines'} recorded` : 'No lines'}{mix ? ' · ad made' : ''}{plan.over_s ? ` · ${plan.over_s.toFixed(1)} s too long` : ''}</span>
          {changed > 0 && <span className="rad-warn" role="status">{changed === 1 ? '1 sound was' : `${changed} sounds were`} made before the words changed</span>}
        </>
      ) : <p className="bl-excerpt faint">Nothing in it yet · open it to write the ad, or link a script.</p>}
      <span className="pt-grow" />
      {making.length > 0 && <AtWork agent="edie" line={mixing ? 'Mixing the ad' : `Making ${making.length === 1 ? 'a sound' : `${making.length} sounds`}`} />}
      {failed && <span className="rad-failed" role="status">The last one did not work · open it to try again</span>}
    </Card>
  )
}

/** The name being typed on the card: Enter or leaving it keeps it, Esc does not. */
function NameBox({ radio, onDone }: { radio: Radio; onDone?: () => void }) {
  const { doc: store } = useServices()
  const ref = useRef<HTMLInputElement>(null)
  const closed = useRef(false)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const close = (keep: boolean) => {
    if (closed.current) return
    closed.current = true
    const title = ref.current?.value.trim() ?? ''
    if (keep && title && title !== radio.title) void renameRadio(store, radio.id, title)
    onDone?.()
  }
  return (
    <input ref={ref} className="rad-name" aria-label="Radio ad name" defaultValue={radio.title} maxLength={200}
      onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onBlur={() => close(true)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') close(true)
        if (e.key === 'Escape') close(false)
      }} />
  )
}
