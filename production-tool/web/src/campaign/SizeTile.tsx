// One size's picture with its status, safe area, type and crop (features/art-director.clan; moved out of
// the Campaign board). The Art Director screen shows the size it is on with this, `bare`: its actions
// live in the Booth there, so no tile bar, caption or flag button.
//
// Per tile: status (making, ready, needs a look, out of date, locked, not made), the safe-area overlay,
// the Review agent's flags with Ignore, Adjust crop (drag to move, wheel to zoom; free, on device, then made
// again on the relay), Lock, Change method and Redo (a paid method goes through the send tray, which names
// the method and the model, never a price), and Edit type.

import { useRef, useState } from 'react'
import { tilePick } from './pick'
import { TileFloat } from './TileFloat'
import { FinalToggle } from '../ui/finals/FinalToggle'
import { isFinalAsset, rightsWord, sizeFinalAsset } from '../doc/finals'
import { FinalBadge } from '../ui/finals/FinalBadge'
import { useDoc, useServices } from '../app/context'
import type { FormatCheckCode, FormatSet, PersonRef, PxBox, Size, SizeMethod } from '../contracts/types'
import { useBlobUrl } from '../ui/hooks'
import { CAPTION_H, type TileBox } from './board'
import { brandKit } from './layout'
import { panCrop, zoomCrop } from './crop'
import { formatById, shortName, sizeWords } from './formats'
import { changeMethod, channelOfSize, redoSize, sendSize, sizeSeconds, type CampaignDeps } from './make'
import { METHOD_WORD, methodWords, PAID, rowFracs, type MethodModel } from './rules'
import { MethodMenu } from './MethodMenu'
import { TypeEditor, TypeOverlay } from './TypeEditor'
import { FilmPic, FilmTools } from './FilmTile'
import { filmWords } from './film'
import type { TrayOpen } from './SendTray'
import { STATUS, UPDATING } from './artDirector'
import type { BrowserPreview } from './make'
import type { MasterStack } from './relayout'
import { SizeCompose } from './SizeCompose'

/** A job of this browser's runner, or of the document, still under way. */
export function Tile({ size, set, box, masterUrl, safe, stale, zoom, picked, flagsOpen, adjusting, typing, onPick, onAdjust, onAdjustDone, onLock, onType, onIgnore, deps, by, say, models, onTray, bare = false, preview = null, ms }: {
  /** The Art Director screen's big picture: no tile bar, caption or flag button (the Booth has them). */
  bare?: boolean
  /** A relaid size composed in this browser (make.browserPreview), from the master's layers `ms`. */
  preview?: BrowserPreview | null
  ms?: MasterStack
  size: Size
  set: FormatSet
  box: TileBox
  masterUrl?: string
  safe: boolean
  stale: boolean
  zoom: number
  picked: boolean
  flagsOpen: boolean
  adjusting: PxBox | null
  typing: boolean
  onPick(): void
  onAdjust(crop: PxBox | null): void
  onAdjustDone(crop: PxBox | null): void
  onLock(on: boolean): void
  onType(on: boolean): void
  onIgnore(code: FormatCheckCode): void
  deps: CampaignDeps
  by: PersonRef
  say(t: string): void
  models: Partial<Record<SizeMethod, MethodModel>>
  onTray(t: TrayOpen): void
}) {
  const doc = useDoc()
  const { runner } = useServices()
  const url = useBlobUrl(size.asset)
  const f = formatById(size.format.format_id)
  const fr = f ? rowFracs({ format: f.format }) : [0, 0, 0, 0] as const
  const master = { w: set.master.w ?? 1, h: set.master.h ?? 1 }
  const job = size.job_id ? doc.jobs[size.job_id] : undefined
  const live = size.job_id ? runner.liveInfo(size.job_id)?.state ?? job?.state : undefined
  const failed = live === 'failed'
  const composed = !!preview && !!ms && size.media === 'image' && !adjusting
  // The relay's picture landed: the preview stays until it has loaded, never the old picture between them.
  const [heldFor, setHeldFor] = useState<string | undefined>(undefined)
  if (composed && heldFor !== (size.asset ?? '')) setHeldFor(size.asset ?? '') // the picture under the preview
  const held = !composed && heldFor !== undefined && heldFor !== (size.asset ?? '') && !!ms && size.method === 'relayout'
  const status0 = failed ? 'failed' : (size.status === 'ready' || size.status === 'look') && stale ? 'stale' : size.status
  // Laid out again from the layers, shown at once: a quiet "Updating", not "Making" over the old picture.
  const status = status0 === 'making' && (composed || held) ? 'updating' : status0
  const crop = adjusting ?? size.crop
  const checks = Object.entries(size.checks ?? {}).filter(([, c]) => c && (c.result === 'flag' || c.result === 'unverified'))
  const flags = checks.filter(([, c]) => c!.result === 'flag')
  const [drag, setDrag] = useState<{ x: number; y: number; crop: PxBox } | null>(null)
  const pic = useRef<HTMLDivElement>(null)
  const [methodOpen, setMethodOpen] = useState(false)

  const s = crop ? box.w / crop.w : 1
  // The master shows through while a crop is adjusted or made; a paid method's tile waits on its own picture.
  const showMaster = !!crop && !!masterUrl && size.method === 'crop' && (adjusting || !url || status === 'making')
  const methodLine = size.media === 'video' ? filmWords(set, size) : methodWords(size.method, models)
  const failure = failed ? job?.error?.message : undefined
  const name = `${f ? shortName(f.format) : size.format.format_id} · ${size.delivery.width}×${size.delivery.height}`
  const paidTray = (method: SizeMethod, title: string, send: () => Promise<unknown>) => onTray({
    who: 'wren', title, rows: [{ id: size.id, name, words: methodWords(method, models) }],
    note: method === 'extend' ? 'Keeps the picture exactly and makes its new edges.' : 'Remakes the picture at this shape from the master.',
    send: async (ids) => { if (ids.length) await send() },
  })
  const pickMethod = (m: SizeMethod) => {
    setMethodOpen(false)
    if (PAID.has(m)) paidTray(m, 'Change method', () => changeMethod(deps, size.id, m, by))
    else void changeMethod(deps, size.id, m, by).then(() => say(`${METHOD_WORD[m]} · making it again`))
  }

  return (
    <div className={`cb-tile ${picked ? 'picked' : ''} ${size.locked ? 'locked' : ''} ${status ?? 'notmade'} ${adjusting ? 'adjusting' : ''}`}
      style={{ left: box.x, top: box.y, width: box.w }} data-format={size.format.format_id} data-size={size.id}
      onPointerDown={(e) => { e.stopPropagation(); if (!adjusting) onPick() }}>
      <div ref={pic} className="cb-pic" style={{ height: box.h }}
        onPointerDown={(e) => {
          if (!adjusting) return
          e.stopPropagation()
          e.currentTarget.setPointerCapture(e.pointerId)
          setDrag({ x: e.clientX, y: e.clientY, crop: adjusting })
        }}
        onPointerMove={(e) => {
          if (!drag || !adjusting) return
          // The picture moves with the pointer, so the crop moves the other way (in master pixels).
          const zoom = e.currentTarget.getBoundingClientRect().width / box.w
          onAdjust(panCrop(drag.crop, -(e.clientX - drag.x) / zoom / s, -(e.clientY - drag.y) / zoom / s, master))
        }}
        onPointerUp={() => setDrag(null)}
        onWheel={(e) => { if (adjusting) { e.stopPropagation(); onAdjust(zoomCrop(adjusting, e.deltaY > 0 ? 1.06 : 1 / 1.06, master)) } }}>
        {showMaster && crop
          ? <img className="cb-master" src={masterUrl} alt="" draggable={false} style={{ width: master.w * s, height: master.h * s, left: -crop.x * s, top: -crop.y * s }} />
          : size.media === 'video' && size.asset ? <FilmPic sha={size.asset} picked={picked} label={`${f ? shortName(f.format) : size.format.format_id} · ${size.length_s ?? ''} s`} />
            : url ? <img className="cb-made" src={url} alt={`${f ? shortName(f.format) : size.format.format_id}`} draggable={false} onLoad={() => setHeldFor(undefined)} onError={() => setHeldFor(undefined)} />
              : <div className="cb-empty">{size.media === 'video' ? (status === 'making' ? 'Cutting…' : 'Film') : 'Not made yet'}</div>}
        {(composed || held) && ms && <SizeCompose ms={ms} size={size} set={set} w={box.w} h={box.h} typed={!typing} />}
        {(typing || showMaster) && crop && <TypeOverlay size={size} set={set} box={box} />}
        {safe && (fr[0] || fr[1] || fr[2] || fr[3]) ? (
          <div className="cb-safe" aria-hidden="true">
            <span style={{ left: 0, top: 0, right: 0, height: `${fr[1] * 100}%` }} />
            <span style={{ left: 0, bottom: 0, right: 0, height: `${fr[3] * 100}%` }} />
            <span style={{ left: 0, top: `${fr[1] * 100}%`, bottom: `${fr[3] * 100}%`, width: `${fr[0] * 100}%` }} />
            <span style={{ right: 0, top: `${fr[1] * 100}%`, bottom: `${fr[3] * 100}%`, width: `${fr[2] * 100}%` }} />
          </div>
        ) : null}
        {safe && adjusting && set.protect?.boxes?.map((b, i) => (
          <span key={i} className="cb-pbox" style={{ left: (b.x - adjusting.x) * s, top: (b.y - adjusting.y) * s, width: b.w * s, height: b.h * s }} />
        ))}
        {rightsWord(doc.assets[sizeFinalAsset(size) ?? '']?.rights) && (
          <span className={`rights-chip tile ${doc.assets[sizeFinalAsset(size)!]!.rights}`} style={{ position: 'absolute', left: 6, bottom: 6, pointerEvents: 'none' }}>{rightsWord(doc.assets[sizeFinalAsset(size)!]!.rights)}</span>
        )}
        {/* The status and Try again side by side, never one over the other (UAT 2026-11-18: "Failed" covered it). */}
        <span className="cb-badges">
          {isFinalAsset(doc, sizeFinalAsset(size)) && <FinalBadge small />}
          <span className={`cb-status ${status ?? 'notmade'}`} title={failure}>{status === 'failed' ? 'Failed' : status === 'updating' ? (size.asset ? UPDATING : STATUS.making) : status ? STATUS[status] : 'Not made'}</span>
          {status === 'failed' && !PAID.has(size.method) && (
            // A free size that failed is made again from here (QA 2026-11-17: only Adjust crop → Reset did it).
            <button type="button" className="btn xs" onPointerDown={(e) => e.stopPropagation()} title={failure ? `Make it again. ${failure}` : 'Make it again'}
              onClick={() => void sendSize(deps, set.id, size.id, by).then(() => say('Making it again'))}>Try again</button>
          )}
        </span>
        {size.locked && <span className="cb-lock" title="Locked: Update sizes never changes it">🔒</span>}
        {!bare && checks.length > 0 && (
          <button type="button" className={`cb-flag ${flags.every(([, c]) => c!.ignored) ? 'ignored' : ''}`} onPointerDown={(e) => e.stopPropagation()}
            onClick={() => tilePick.toggleFlags(set.id, size.id)} aria-expanded={flagsOpen}>
            {flags.length ? `⚑ Review agent · ${flags.length}` : 'Review agent · cannot verify'}</button>
        )}
      </div>
      {!bare && <div className="cb-caption" style={{ height: CAPTION_H }}>
        <span className="cb-name">{f ? shortName(f.format) : size.format.format_id}{sizeSeconds(doc, size) ? ` · ${sizeSeconds(doc, size)} s` : ''}</span>
        <span className="cb-meta">{f ? sizeWords(f.format) : `${size.delivery.width}×${size.delivery.height}`} · {methodLine}</span>
      </div>}
      {picked && !bare && !typing && <TileFloat anchor={pic}>
      {flagsOpen && checks.length > 0 && (
        <div className="cb-flags pt-panel" role="dialog" aria-label="The Review agent's checks">
          {checks.map(([code, c]) => (
            <div key={code} className="cb-check">
              <span>{c!.result === 'unverified' ? <><b>Cannot verify.</b> {c!.note}</> : c!.note}</span>
              {c!.result === 'flag' && !c!.ignored && code === 'look_match' && PAID.has(size.method) && !size.locked && (
                <button type="button" className="btn xs" onClick={() => paidTray(size.method, 'Redo to match', () => redoSize(deps, size.id, by))}>Redo</button>
              )}
              {c!.result === 'flag' && !c!.ignored && code === 'logo_present' && size.render?.drawn !== undefined && !!brandKit(doc, set.id).logo && (
                <button type="button" className="btn xs" onClick={() => void sendSize(deps, set.id, size.id, by, { retype: true })}>Draw again</button>
              )}
              {c!.result === 'unverified' ? null : c!.ignored ? <span className="faint">Ignored</span> : <button type="button" className="btn xs ghost" onClick={() => onIgnore(code as FormatCheckCode)}>Ignore</button>}
            </div>
          ))}
        </div>
      )}
      {!adjusting && size.media === 'video' && (
        <FilmTools size={size} set={set} deps={deps} by={by} say={say} onTray={onTray} onLock={onLock} />
      )}
      {!adjusting && size.media !== 'video' && (
        <div className="cb-tools toolbar" role="toolbar" aria-label="Size actions">
          <button type="button" className="btn sm" disabled={size.media !== 'image' || !size.crop || size.method !== 'crop'} title={size.media !== 'image' ? 'Films are reframed in phase 6' : undefined}
            onClick={() => onAdjust(size.crop!)}>Adjust crop</button>
          <button type="button" className="btn sm" disabled={size.media !== 'image'} onClick={() => onType(true)}>Edit type</button>
          <span className="cb-menuwrap">
            <button type="button" className="btn sm" aria-haspopup="menu" aria-expanded={methodOpen} onClick={() => setMethodOpen(!methodOpen)}>Change method</button>
            {methodOpen && (
              <div className="cb-menu pt-panel" role="menu">
                <MethodMenu set={set} size={size} models={models} onPick={pickMethod} />
              </div>
            )}
          </span>
          <button type="button" className="btn sm" disabled={!PAID.has(size.method) || !models[size.method] || status === 'making' || !!size.locked}
            title={!PAID.has(size.method) ? 'A crop is the same each time: Redo is another take of Extend or Regenerate.' : size.locked ? 'Unlock it first' : undefined}
            onClick={() => paidTray(size.method, 'Redo', () => redoSize(deps, size.id, by))}>Redo</button>
          <button type="button" className="btn sm" disabled title="Fix in image editor comes with a later build">Fix in image editor</button>
          <button type="button" className="btn sm" onClick={() => onLock(!size.locked)}>{size.locked ? 'Unlock' : 'Lock'}</button>
          {(status === 'ready' || status === 'look') && (
            <FinalToggle of={{ kind: 'size', id: size.id }} asset={sizeFinalAsset(size)} extra={{ set_id: size.set_id, format: size.format, channel: channelOfSize(size) }} />
          )}
        </div>
      )}
      {adjusting && (
        <div className="cb-tools toolbar" role="toolbar" aria-label="Adjust crop">
          <span className="cb-hint">Drag to move · scroll to zoom</span>
          <button type="button" className="btn sm ghost" onClick={() => onAdjust(zoomCrop(adjusting, 1 / 1.15, master))} aria-label="Closer">+</button>
          <button type="button" className="btn sm ghost" onClick={() => onAdjust(zoomCrop(adjusting, 1.15, master))} aria-label="Wider">−</button>
          <button type="button" className="btn sm ghost" onClick={() => onAdjustDone(null)}>Reset</button>
          <button type="button" className="btn sm ghost" onClick={() => onAdjust(null)}>Cancel</button>
          <button type="button" className="btn sm primary" onClick={() => { onAdjustDone(adjusting); say('Crop saved · making it again') }}>Done</button>
        </div>
      )}
      </TileFloat>}
      {typing && !bare && <TypeEditor size={size} set={set} deps={deps} by={by} zoom={zoom} onClose={() => onType(false)} />}
    </div>
  )
}
