// The node cards (features/canvas-nodes.clan; ui-behaviour 3.3): Script, Storyboard
// and Video, as feat/production-ui drew them in its static boards overlay
// (canvas/chrome/BoardsLayer.tsx), moved here so the own engine's node slots and
// that overlay render the same cards. Same markup and classes (bl-*); the chrome's
// node icon, title rule, loader and agent figures come from CardChromeContext
// (cardChrome.ts), which the chrome provides (this file imports no chrome), with
// plain defaults.

import { compileFor, readCut } from '../../rooms/timelineModel'
import { useContext, useState, type CSSProperties, type ReactNode } from 'react'
import { useDoc, useJobsTick, useServices, useUi } from '../../app/context'
import { filmInputs, flaggedFrames, producerBusy, scriptLineCount } from '../../jobs/producer'
import { FilmPro } from './FilmPro'
import { RadioCard } from './RadioCard'
import { useProducerOn, useStepControlsOn } from './useProducerOn'
import { FilmFoot, StoryboardFoot } from './StepFoot'

/** The room the step's foot takes under a Storyboard card (features/pt-step-controls.clan). */
const STEP_FOOT_PX = 78
import { promptState } from '../../ui/prompt/promptFlow'
import { discardDraft, keep as keepDraft } from '../../script/skye'
import { draftLines } from '../../script/skyeBoothModel'
import { cameraLabel } from '../../jobs/frameEdit'
import { askOf } from '../../jobs/runner'
import { planAskOn } from './planAsk'
import { isRunning, jobAt } from '../../jobs/select'
import { beatsOf, currentFrame, currentRender, currentTake, mainScript, mainStoryboard, mainVideo, scenesOf, scriptOfStoryboard, scriptText, shotsOf, staleList, storyboardOfScript, storyboardOfVideo, takesOf, videoOfStoryboard } from '../../model/selectors'
import type { ProductionDocument, Shot, Suggestion } from '../../contracts/types'
import { InputsStrip } from '../../stages/InputsStrip'
import { isEmptyNode } from './nodes'
import { waitsOnScriptAsk } from '../../jobs/scriptVideo'
import { CardChromeContext, type Agent, type CardKind, type FilmCardKind } from './cardChrome'
import { useBlobUrl } from '../../ui/hooks'
import { useProjectName } from '../../ui/useDownload'
import { shotsWords } from '../../jobs/runs'
import { plannedLine, planSource, STRIP_TILES, stripOf } from './strip'
import { answerBrand, brandQuestion, NO_BRAND } from '../../jobs/briefBrand'
import { briefOf } from '../../brief/model'
import { LOCAL_PERSON } from '../../jobs/runner'
import { readLine } from '../../doc/documents'

/** @names in blue (mock Main). */
const withRefs = (t: string): ReactNode[] => t.split(/(@[a-z][a-z0-9_]*)/g).map((p, i) => (p.startsWith('@') ? <span key={i} className="pt-mention">{p}</span> : p))
const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1)
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : s)

/** A node card as the mock draws it (production-new-ui-v2 .node): a head of icon, what it is, "· its name" in small
 *  caps and its facts on the right; the body; its inputs as chips at the foot. No Open in the head: a click
 *  selects it, and the selection bar's Open (or a double-click) opens it (`openButton` puts one in the head). */
export function Card({ icon, kind, name, meta, extra, inputs, foot, tag, made = false, onOpen, openButton = false, children, style, className = '' }: {
  icon: CardKind; kind: string; name?: ReactNode; meta?: ReactNode; extra?: ReactNode; inputs?: ReactNode
  /** The step's foot under the inputs (features/pt-step-controls.clan): Claude decides and the step's button. */
  foot?: ReactNode
  /** An agent's question waits on this node: the amber tag on its edge ("Needs your call"; mock "ask"). */
  tag?: string
  /** The Producer made this node and the person has not touched it yet (features/pt-producer.clan). */
  made?: boolean
  onOpen: () => void; openButton?: boolean; children: ReactNode; style?: CSSProperties; className?: string
}) {
  const chrome = useContext(CardChromeContext)
  return (
    <article className={`bl-card ${tag ? 'needs' : ''} ${className}`} style={style}>
      {tag && <span className="paper-tag" role="status">{tag}</span>}
      <div className="bl-cardhead">
        {chrome.icon(icon)}
        <b title={typeof name === 'string' && name ? `${kind} · ${name}` : kind}>{kind}</b>
        {name && (typeof name === 'string' ? <span className="bl-kind">· {name}</span> : name)}
        {extra}
        <span className="pt-grow" />
        {/* Inside the head, at the card's scale (canvas v2, owner 2026-12-11): on the edge it piled up zoomed out. */}
        {made && !tag && <span className="bl-made">Made for you</span>}
        {meta && <span className="bl-r">{meta}</span>}
        {openButton && <button type="button" className="btn sm" onClick={onOpen}>Open</button>}
      </div>
      <div className="bl-nb">{children}</div>
      {inputs && <div className="bl-ins">{inputs}</div>}
      {foot}
    </article>
  )
}

/** Who is at work on a node: their figure working and one signed line (ui-behaviour 3.3 Running, 6.5). */
/** The new UI keeps the agents in one place (the bar's job chip): the node only fills in place, with this
 *  one plain line saying what is happening to it (and who, by role). `agent` stays for the role's words. */
export function AtWork({ line, warm = false }: { line: string; warm?: boolean; agent: Agent }) {
  return (
    <div className={`bl-atwork ${warm ? 'warm' : ''}`} role="status">
      <span>{line}</span>
    </div>
  )
}

/** Is a job of this op running on this node (the document's jobs[id].node)? A job waiting on a person's answer is not
 *  running (UAT round 3 R3-5: the storyboard said "planning the shots" while Dex waited on a question). */
const runningOn = (doc: ProductionDocument, op: string, kind: string, id: string | undefined) =>
  !!id && Object.values(doc.jobs ?? {}).some((j) => j.op === op && j.node?.kind === kind && j.node.id === id && isRunning(doc, j.id) && j.state !== 'needs_input')


/** The chrome's prompt start for an empty node, if it lends one; else `fallback`. */
function Start({ kind, id, fallback }: { kind: FilmCardKind; id: string | undefined; fallback: ReactNode }) {
  const chrome = useContext(CardChromeContext)
  const doc = useDoc()
  if (!id || !chrome.PromptStart || !isEmptyNode(doc, kind, id)) return <>{fallback}</>
  return <div className="bl-start">{chrome.PromptStart({ kind, nodeId: id })}</div>
}

/** `id`: the node's document entity; absent, the project's main one. */
export function ScriptCard({ id, onOpen, openButton }: { id?: string; onOpen: () => void; openButton?: boolean }) {
  useJobsTick()
  const chrome = useContext(CardChromeContext)
  const doc = useDoc()
  const ui = useUi()
  const script = id ? doc.scripts[id] : mainScript(doc)
  const project = useProjectName()
  const sb = storyboardOfScript(doc, script?.id)
  const shots = sb ? shotsOf(doc, sb.id) : []
  const scenes = scenesOf(doc, script?.id)
  const main = mainScript(doc)?.id
  const writeJob = jobAt(doc, ui, (c) => c.for === 'write' && (c.scriptId ?? main) === script?.id)
  // A draft waiting on the person's answer is not being written (owner 2026-10-15): its question shows instead.
  const asking = writeJob && doc.jobs[writeJob]?.state === 'needs_input' ? askOf(doc, writeJob) : undefined
  const waiting = !!writeJob && doc.jobs[writeJob]?.state === 'needs_input'
  const writing = isRunning(doc, writeJob) && !waiting
  const sound = (s: Shot) => beatsOf(doc, s.id).filter((b) => b.kind !== 'moment' && b.kind !== 'camera')
    .map((b) => (b.kind === 'line' || b.kind === 'vo' ? `${b.kind === 'vo' ? 'VO: ' : b.speaker ? `${cap(b.speaker.toLowerCase())}: ` : ''}"${b.text ?? ''}"` : b.text ?? '')).filter(Boolean).join(' ')
  const words = scenes.map((s) => s.text ?? '').join(' ').trim()
  // The Script agent's draft fills in place on the node (owner 2026-11-18; mock canvas-filling): Keep or Discard here.
  const sceneIds = new Set(scenes.map((s) => s.id))
  const draft = Object.values(doc.suggestions ?? {}).find((s) => s.state === 'open' && s.mode === 'draft' && s.target.kind === 'scene' && sceneIds.has(s.target.id))
  // A script the Producer wrote says so (mock producer-canvas-v2: "Stay a while · 9 lines, kept from your line").
  const run = ui.producer ?? ui.producerLast
  const lines = script ? scriptLineCount(doc, run, script.id) : 0
  const producerSum = run?.made.script && script && run.scriptId === script.id && lines
    ? { title: chrome.title(script.title, 'Script', project), lines, from: filmInputs(doc, run.videoId).line ? 'line' : 'brief' } : undefined
  return (
    <Card icon="script" kind="Script" name={chrome.title(script?.title, 'Script', project)} meta={`${Math.round(script?.target_s ?? 15)} s`} onOpen={onOpen} openButton={openButton}
      made={!!script && !!ui.madeForYou?.includes(script.id)}
      className={writing ? 'writing' : ''} tag={waiting ? 'Needs your call' : undefined} inputs={<InputsStrip nodeId={script?.id} />} style={{ height: '100%' }}>
      {producerSum && <span className="bl-sum"><b>{producerSum.title}</b> · {producerSum.lines} {producerSum.lines === 1 ? 'line' : 'lines'}, kept from your {producerSum.from}</span>}
      {draft ? <DraftOnNode sug={draft} /> : shots.length ? (
        <div className="bl-av">
          <span className="bl-avhead">Video</span><span className="bl-avhead">Audio</span>
          {shots.slice(0, 3).map((s) => (
            <span key={s.id} style={{ display: 'contents' }}>
              <span className="bl-avcell">{withRefs(short(s.action ?? '', 90))}</span>
              <span className="bl-avcell muted">{short(sound(s), 70)}</span>
            </span>
          ))}
        </div>
      ) : (
        <Start kind="script" id={script?.id} fallback={
          <p className={`bl-excerpt ${words ? '' : 'faint'}`}>{words ? withRefs(short(words, 260)) : 'No script yet · write it, or paste one in.'}</p>
        } />
      )}
      <span className="bl-meta">{scenes.length} {scenes.length === 1 ? 'scene' : 'scenes'} · {shots.length} {shots.length === 1 ? 'shot' : 'shots'}</span>
      <span className="pt-grow" />
      {writing && <AtWork agent="skye" line="The Script agent is writing a draft" />}
      {waiting && <AtWork agent="skye" warm line={`Waiting for you: ${asking?.question.text ?? 'The Script agent has a question about a draft'}`} />}
    </Card>
  )
}

/** A Storyboard card narrower than this shows four tiles a row, not six (canvas v2: the new 480-wide card). */
const NARROW_STORYBOARD = 600

export function StoryboardCard({ id, onOpen, openButton, width }: { id?: string; onOpen: () => void; openButton?: boolean; width?: number }) {
  useJobsTick()
  const chrome = useContext(CardChromeContext)
  const doc = useDoc()
  const ui = useUi()
  const sb = id ? doc.storyboards[id] : mainStoryboard(doc)
  const project = useProjectName()
  const shots = sb ? shotsOf(doc, sb.id) : []
  const landedRender = currentRender(doc, videoOfStoryboard(doc, sb?.id)?.id)?.version
  const mine = new Set(shots.map((s) => s.id))
  const total = shots.reduce((a, s) => a + s.duration_s, 0)
  const behind = staleList(doc).filter((m) => (m.target.kind === 'frame' && mine.has(doc.frames[m.target.id]?.shot_id ?? '')) || (m.target.kind === 'shot' && mine.has(m.target.id))).length
  const planning = runningOn(doc, 'shot_list', 'storyboard', sb?.id)
  const asking = planAskOn(doc, sb?.id)
  const drawingIdx = shots.findIndex((s) => isRunning(doc, jobAt(doc, ui, (c) => c.for === 'frame' && c.shotId === s.id)))
  const tiles = width !== undefined && width < NARROW_STORYBOARD ? 4 : STRIP_TILES
  const strip = stripOf(shots.length, tiles)
  const sbScript = sb ? scriptOfStoryboard(doc, sb.id) : undefined
  const from = planSource(sbScript ? scriptText(doc, sbScript.id) : '', !!(sb && briefOf(doc, sb.id)))
  const brandAsk = !!sb && !!brandQuestion(doc, sb.id)
  // The frames the Producer flagged (its run, or the last one's report): outlined with CHECK (mock producer-v1).
  const flaggedShots = flaggedFrames(doc, ui.producer ?? ui.producerLast, sb?.id)
  // While the Producer works on this storyboard, a frame not drawn yet says when it comes (canvas v2: "After the cast").
  const runHere = ui.producer && producerBusy(ui.producer) && ui.producer.storyboardId === sb?.id ? ui.producer : undefined
  // The step controls (features/pt-step-controls.clan): the storyboard step's foot.
  const steps = useStepControlsOn()
  const scriptLines = sbScript ? scriptLineCount(doc, ui.producer ?? ui.producerLast, sbScript.id) : 0
  const waitWord = runHere ? (runHere.stage === 'frames' ? 'Next' : 'After the cast') : undefined
  // Its own name when it has one ("Cut-down · 9:16"); the main one is "Storyboard · 16:9" (mock).
  const own = sb?.title?.trim() && sb.title.trim() !== 'Storyboard' && !/^untitled/i.test(sb.title.trim()) ? sb.title.trim() : undefined
  return (
    <Card icon="storyboard" kind="Storyboard" name={own ? `${chrome.title(own, 'Storyboard', project)} · ${sb?.ratio ?? '16:9'}` : sb?.ratio ?? '16:9'}
      meta={drawingIdx >= 0 ? `drawing frame ${drawingIdx + 1} of ${shots.length}` : `${shots.length} shots · ${Math.round(total)} s`}
      extra={behind ? <span className="pt-pill warn">{behind} behind the script</span> : undefined} onOpen={onOpen} openButton={openButton}
      made={!!sb && !!ui.madeForYou?.includes(sb.id)}
      className={[planning || drawingIdx >= 0 ? 'writing' : '', steps ? 'steps' : ''].filter(Boolean).join(' ')} tag={asking ? 'Needs your call' : undefined} inputs={<InputsStrip nodeId={sb?.id} />}
      foot={steps && sb ? <StoryboardFoot sbId={sb.id} /> : undefined}
      // With the step controls the card grows to hold its foot (mock card-on: the switch and the step's button).
      style={steps ? { height: '100%', minHeight: (brandAsk ? 226 : 194) + STEP_FOOT_PX } : { height: brandAsk ? 226 : 194 }}>
      {shots.length ? (
        <div className="bl-strip" style={tiles !== STRIP_TILES ? { gridTemplateColumns: `repeat(${tiles}, minmax(0, 1fr))` } : undefined}>
          {shots.slice(0, strip.shown).map((s, i) => <FrameTile key={s.id} shot={s} n={i + 1} drawing={i === drawingIdx} renderVersion={landedRender} flagged={flaggedShots.has(s.id)} waitWord={waitWord} />)}
          {strip.more > 0 && <figure className="bl-frame bl-more" title={`${strip.more} more shots: open the Storyboard to see them all`}><span className="bl-noframe">+{strip.more}</span><figcaption>more</figcaption></figure>}
        </div>
      ) : steps && scriptLines ? (
        // The step's foot has the one button (mock card-on): the card says the script is ready, no second Plan shots.
        <p className="bl-excerpt faint bl-ready">No shots yet · the script is ready ({scriptLines} {scriptLines === 1 ? 'line' : 'lines'}). Length {sb?.target_s ?? 15} s.</p>
      ) : steps && sb && (promptState(doc, 'storyboard', sb.id) as { fromScript?: boolean } | null)?.fromScript ? (
        // One set of controls per node (owner 2026-12-12): no canvas prompt's Plan shots beside the step foot on a
        // storyboard no script drives (one added with + Node); the foot says what it needs.
        <p className="bl-excerpt faint bl-ready">No shots yet · link a script into this storyboard to plan from it.</p>
      ) : <Start kind="storyboard" id={sb?.id} fallback={<p className="bl-excerpt faint">No shots yet · write the script, then plan shots.</p>} />}
      {asking ? <AtWork agent="dex" warm line="The Director agent has a question: see beside this storyboard" />
        : planning ? <AtWork agent="dex" line={`The Director agent is planning the shots from the ${from}`} />
        : shots.length ? <span className="bl-meta">{plannedLine(shots, from)}</span> : null}
      {sb && <BrandAsk storyboardId={sb.id} />}
    </Card>
  )
}

/** A brief's storyboard with no Brand board asks which brand, or none (UAT round 4 S2-6, UX 4). Nothing of the
 *  project's brand goes on its pictures until the person picks one; "No brand" is kept, so it is not asked again. */
function BrandAsk({ storyboardId }: { storyboardId: string }) {
  const doc = useDoc()
  const ui = useUi()
  const { doc: store } = useServices()
  const [busy, setBusy] = useState(false)
  const q = brandQuestion(doc, storyboardId)
  if (!q) return null
  const me = ui.me?.participantId ? `human:${ui.me.participantId}` : LOCAL_PERSON
  const pick = (boardId: string | null) => {
    setBusy(true)
    void answerBrand(store, storyboardId, boardId, me).finally(() => setBusy(false))
  }
  return (
    <div className="bl-brandask" role="group" aria-label="Which brand goes on this brief's pictures" onPointerDown={(e) => e.stopPropagation()}>
      <span className="bl-meta">No Brand board on this brief. Use a brand?</span>
      {q.boards.map((b) => <button key={b.id} type="button" className="btn xs" disabled={busy} onClick={() => pick(b.id)}>{b.title}</button>)}
      <button type="button" className="btn xs ghost" disabled={busy} data-option={NO_BRAND} onClick={() => pick(null)}>No brand</button>
    </div>
  )
}

function FrameTile({ shot, n, drawing, renderVersion, flagged = false, waitWord }: { shot: Shot; n: number; drawing: boolean; renderVersion?: number; flagged?: boolean; waitWord?: string }) {
  const doc = useDoc()
  const url = useBlobUrl(currentFrame(doc, shot)?.asset)
  return (
    <figure className={`bl-frame ${flagged ? 'flag' : ''}`} title={flagged ? 'The Producer flagged this frame for you to check' : undefined}>
      {flagged && <span className="bl-flagdot">Check</span>}
      {/* A frame being drawn shows the Camera agent at work, never the loader (ui-behaviour 6.5). */}
      {url && !drawing ? <img src={url} alt="" /> : <span className={`bl-noframe ${drawing ? 'run' : ''}`} aria-label={drawing ? 'The Camera agent is drawing this frame' : shot.kind === 'end_card' ? `End card${renderVersion ? `, in ad render v${renderVersion}` : ', set in type when the ad renders'}` : undefined}>{drawing ? 'Drawing' : shot.kind === 'end_card' ? renderVersion ? `End card · in render v${renderVersion}` : 'End card · set in type' : waitWord ?? 'No frame yet'}</span>}
      <figcaption>{n} · {drawing ? 'drawing' : shot.kind === 'end_card' ? 'end card' : cap(cameraLabel('size', shot.camera.size))}</figcaption>
    </figure>
  )
}

export function VideoCard({ id, onOpen, openButton }: { id?: string; onOpen: () => void; openButton?: boolean }) {
  useJobsTick()
  const chrome = useContext(CardChromeContext)
  const doc = useDoc()
  const ui = useUi()
  const project = useProjectName()
  const video = id ? doc.videos[id] : mainVideo(doc)
  const sb = storyboardOfVideo(doc, video?.id)
  const shots = sb ? shotsOf(doc, sb.id) : []
  const clipShots = shots.filter((s) => s.kind !== 'end_card')
  // A clip is ready once a take of it has landed, in the cut or not: in the rooms a landed take waits in the Bin until the
  // person places it (jobs/wire.ts inCut), and the card said "Clips 0 of 4 ready" with clip 1 there (live test 2026-12-11).
  const ready = clipShots.filter((s) => !!currentTake(doc, s.id, video?.id) || takesOf(doc, s.id).length > 0).length
  const render = video ? currentRender(doc, video.id) : undefined
  const poster = render ? undefined : shots.map((s) => currentFrame(doc, s)?.asset).find(Boolean)
  const url = useBlobUrl(poster)
  const adUrl = useBlobUrl(render?.asset)
  const clipRunning = shots.map((s, i) => ({ i, on: isRunning(doc, jobAt(doc, ui, (c) => c.for === 'clip' && c.shotId === s.id)) })).find((x) => x.on)
  // One take of several shots (features/connected-video.clan): "shots 2-5".
  const take = Object.values(video?.runs ?? {}).find((r) => r.job_id && isRunning(doc, r.job_id))
  const takeRunning = take ? shotsWords(doc, take.shot_ids) : undefined
  const planned = shots.reduce((a, s) => a + s.duration_s, 0)
  // The cut's own length once there is one (live test 2026-11-18: the card said 0:15, the target, for a 9.8 s cut).
  const cutS = video && (readCut(doc, video.id).v1.length || readCut(doc, video.id).endCard) ? compileFor(doc, video.id).lengthS : 0
  const total = cutS || planned
  // The main video is named after its storyboard (mock Main); another after its own title.
  // A video's own shot list (implicit, made straight from the script) is not a storyboard with a name: it named
  // the card "Video · Video" while Dex planned (live test 2026-11-16).
  const title = sb && !sb.implicit && video?.id === mainVideo(doc)?.id ? chrome.title(sb.title, 'Storyboard', project) : chrome.title(video?.title, 'Film', project)
  // Dex planning this video's shots (straight from the script: on its own shot list, or on the video itself).
  const planning = !shots.length && (runningOn(doc, 'shot_list', 'storyboard', sb?.id) || runningOn(doc, 'shot_list', 'video', video?.id))
  // A video a script drives with no storyboard yet (mock Asks): "from Script · no storyboard".
  const fromScript = !sb && !!video && Object.values(doc.links ?? {}).some((l) => l.role === 'drives' && l.from.kind === 'script' && l.to.kind === 'video' && l.to.id === video.id)
  // Dex's ask on a video with no storyboard (3.17) is read whole: the card grows over what is below it.
  // What the Film's start shows (ui/prompt/promptFlow.ts promptState): it grows only when it shows something, and says
  // "Needs your call" only for the Director agent's questions (live test 2026-12-11: the tag stayed after a line was linked
  // and the question had gone).
  const start = video ? promptState(doc, 'video', video.id) : null
  // While the Producer holds this Film (from Make it for me until its box closes), the Film asks nothing: the run writes the
  // film from what is linked (live test 2026-12-11: "Needs your call" flashed on the card right after Carry on).
  const held = !!video && ui.producer?.videoId === video.id
  const asking = !held && !planning && !!video && !!chrome.PromptStart && isEmptyNode(doc, 'video', video.id) && (!sb || !!waitsOnScriptAsk(doc, video.id)) && !!start
  const question = asking && (start?.show === 'video-block' || start?.show === 'video-script')
  // Pro mode (features/pt-producer.clan): Make it for me at the card's foot; the card grows to hold it.
  const pro = useProducerOn() && !!video
  // The step controls (features/pt-step-controls.clan): the video step's foot, with Make it for me in it.
  const steps = useStepControlsOn() && !!video
  const producing = !!video && ui.producer?.videoId === video.id && (ui.producer.step ?? 'film') === 'film' && producerBusy(ui.producer)
  return (
    <Card icon="video" kind="Film" name={title} meta={fromScript ? 'from Script · no storyboard' : total ? `${total.toFixed(1)} s` : undefined} onOpen={onOpen} openButton={openButton}
      className={[asking ? 'asking' : '', pro ? 'pro' : '', planning || takeRunning || clipRunning || producing ? 'writing' : ''].filter(Boolean).join(' ')}
      tag={question ? 'Needs your call' : undefined} inputs={<InputsStrip nodeId={video?.id} />}
      foot={steps && video ? <FilmFoot videoId={video.id} pro={pro} /> : undefined}
      // Pro mode keeps the card inside its node (live round 4: after Continue to clips it grew over the LOCATIONS title);
      // only the Director agent's question grows it, over what is below, as before.
      style={asking ? { minHeight: 194 } : pro || steps ? { height: '100%', minHeight: 194 } : { height: 194 }}>
      {/* While the Producer works the card shows its making state only (canvas v2 mock), so it stays inside its node. */}
      {producing ? null : planning ? <AtWork agent="dex" line="The Director agent is planning the shots from the script" /> : <Start kind="video" id={video?.id} fallback={
        <div className="bl-videorow">
          <span className="bl-poster">
            {adUrl ? <video src={adUrl} muted preload="metadata" /> : url ? <img src={url} alt="" /> : null}
            <span className="bl-len">{`0:${String(Math.round(total)).padStart(2, '0')}`}</span>
          </span>
          <span className="bl-facts">
            <span>Clips {ready} of {clipShots.length} ready</span>
            <span>{render ? `Last ad render: v${render.version}` : 'No ad yet'}</span>
          </span>
        </div>
      } />}
      {takeRunning ? <AtWork agent="wren" warm line={`The Camera agent is filming ${takeRunning} as one take`} />
        : clipRunning && <AtWork agent="wren" warm line={`The Camera agent is filming clip ${clipRunning.i + 1}`} />}
      {pro && video && !steps && <FilmPro videoId={video.id} />}
    </Card>
  )
}

/** The card for a node: `id` is its document entity (absent: the main one of its kind). */
export function NodeCard({ kind, id, onOpen, openButton, width, renaming, onRenamed }: { kind: CardKind; id?: string; onOpen: () => void; openButton?: boolean; width?: number; renaming?: boolean; onRenamed?: () => void }) {
  if (kind === 'script') return <ScriptCard id={id} onOpen={onOpen} openButton={openButton} />
  if (kind === 'storyboard') return <StoryboardCard id={id} onOpen={onOpen} openButton={openButton} width={width} />
  if (kind === 'radio') return <RadioCard id={id} onOpen={onOpen} openButton={openButton} renaming={renaming} onRenamed={onRenamed} />
  return <VideoCard id={id} onOpen={onOpen} openButton={openButton} />
}

/** The Script agent's draft on the Script node, filling in place, with Keep and Discard (script/skye.ts keep,
 *  discardDraft): nothing lands on the script until Keep. */
function DraftOnNode({ sug }: { sug: Suggestion }) {
  const doc = useDoc()
  const { clan } = useServices()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lines = draftLines(doc, sug).lines.map((l) => l.text).filter(Boolean)
  const act = (fn: () => Promise<unknown>) => async () => {
    if (!clan) return
    setBusy(true)
    setError(null)
    try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.') } finally { setBusy(false) }
  }
  const stop = (e: React.PointerEvent) => e.stopPropagation()
  return (
    <div className="bl-draft" data-suggestion={sug.id}>
      <span className="bl-draft-hd">Script agent · draft</span>
      <p className="bl-excerpt">{withRefs(short(lines.join(' '), 300))}</p>
      <span className="bl-draft-acts">
        <button type="button" className="k" disabled={busy || !clan} onPointerDown={stop} onClick={act(() => keepDraft(clan!, sug.id))}>Keep</button>
        <button type="button" disabled={busy || !clan} onPointerDown={stop} onClick={act(() => discardDraft(clan!, sug.id))}>Discard</button>
      </span>
      {error && <span className="bl-draft-err" role="alert">{error}</span>}
    </div>
  )
}

/** A Document node's card (features/claude-layer.clan item 5): its title and file, how its read stands ("Nell is
 *  reading…", "Read · 12 pages", "Not read: <why>"), the start of what was kept, and what linking it does. */
export function DocumentCard({ id }: { id: string }) {
  useJobsTick()
  const doc = useDoc()
  const d = doc.documents?.[id]
  if (!d) return null
  const linked = Object.values(doc.links ?? {}).some((l) => l.from.kind === 'document' && l.from.id === id)
  return (
    <article className="bl-card doc-card" data-document={id}>
      <div className="bl-cardhead">
        <b title={`Document · ${d.title}`}>Document</b>
        <span className="bl-kind">· {d.title}</span>
      </div>
      <div className="bl-nb">
        <span className={`doc-read doc-read-${d.read.state}`} role="status">{readLine(doc, id)}</span>
        {d.excerpt && <p className="bl-excerpt doc-excerpt">{short(d.excerpt, 120)}</p>}
        <span className="doc-hint">{linked ? 'Goes as background with what it is linked to' : 'Link it to what it should inform'}</span>
      </div>
    </article>
  )
}
