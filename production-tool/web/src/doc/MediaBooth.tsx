// The Booth on a selected Video file or Audio file node (features/pt-media-inputs.clan part 1; mock pt-media-inputs-v1 03,
// 03b, 04, 04b; features/audio-inputs.clan). A video: its player, what the Knowledge agent read (6 stills and the card), its facts, Read again, and
// what each use does. An audio file: its player, the one question "Are there words in it that matter?" (it never blocks a
// job), the words box, what was written down of it with the names to check and every turn to put right, and where it is
// linked, each with its use to change. Both end with Link…, Download and Delete.

import { useState } from 'react'
import { useConfig, useDoc, useServices } from '../app/context'
import { useAssetUrl } from '../rooms/media'
import { useBlobUrl } from '../ui/hooks'
import { AgentFigure } from '../ui/agents/AgentFigure'
import { MediaIcon, PlayButton, Wave } from '../canvas/nodes/mediaCards'
import { usePlayer } from '../canvas/nodes/usePlayer'
import { answerWords, asksForWords, HEAR_MAX_S, hearingOf, hearMedia, isHeardFor, readJobOf, readMedia, saveHeard, saveWords, soundSpan, WORDS_MAX, TOO_LONG, wordCount } from './media'
import { checkName, correctTurn, turnsLeftOut, turnsOf } from './heard'
import { AskAbout } from '../canvas/nodes/AskAbout'
import { endWords, roleWords, usesOf } from '../canvas/nodes/mediaWords'
import { changeUse, linkInputCheck, unlinkInput } from '../canvas/nodes/nodes'
import { canvasActions } from '../canvas/chrome/actions'
import { getBlob } from '../lib/blobs'
import { download } from '../export'
import type { LinkRole as CoreRole } from '../canvas/core/links'
import type { Link, MediaFile } from '../contracts/types'
import './mediaBooth.css'

const secs = (s: number) => `${(Math.round(s * 10) / 10).toFixed(1)} s`
const tc = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${(Math.max(0, s) % 60).toFixed(1).padStart(4, '0')}`

/** When something happened, in a few words ("just now", "4 min ago"). */
function ago(iso: string | undefined): string {
  if (!iso) return ''
  const s = (Date.now() - Date.parse(iso)) / 1000
  if (!Number.isFinite(s) || s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString()
}

export function MediaBooth({ mediaId, onClose, onDelete }: { mediaId: string; onClose: () => void; onDelete: () => void }) {
  const doc = useDoc()
  const m = doc.media?.[mediaId]
  if (!m) return null
  return (
    <div className="mb" data-media-booth={mediaId}>
      <div className="sp-crumb mb-crumb">
        <MediaIcon kind={m.kind} />
        <b>{m.kind === 'video' ? 'Video file' : 'Audio file'} · {m.file_name}</b>
        <button type="button" className="x" onClick={onClose} title="Back (Esc)" aria-label="Close the file">×</button>
      </div>
      {m.kind === 'video' ? <VideoBody key={m.id} m={m} /> : <AudioBody key={m.id} m={m} />}
      <Linked m={m} />
      <Uses m={m} />
      <Actions m={m} onDelete={onDelete} />
    </div>
  )
}

function Player({ m }: { m: MediaFile }) {
  const doc = useDoc()
  const url = useAssetUrl(m.asset)
  const poster = useBlobUrl(doc.assets[m.asset]?.poster)
  const player = usePlayer(url)
  const played = m.duration_s ? Math.min(1, player.at / m.duration_s) : 0
  if (m.kind === 'video') {
    return (
      <>
        <div className="mb-player">
          {url ? <video {...player.bind} poster={poster} playsInline /> : poster ? <img src={poster} alt="" /> : null}
          <PlayButton player={player} className="playbtn" label={m.file_name} />
        </div>
        <div className="mb-scrub">
          <span>{tc(player.at)}</span>
          <input type="range" min={0} max={m.duration_s || 1} step={0.1} value={player.at} aria-label="Where in the video" disabled={!url}
            onChange={(e) => player.seek(Number(e.target.value))} style={{ ['--p' as string]: `${played * 100}%` }} />
          <span>{tc(m.duration_s)}</span>
        </div>
      </>
    )
  }
  return (
    <div className="mb-bigwave">
      <div className="aud">
        <PlayButton player={player} className="rp" label={m.file_name} />
        <audio {...player.bind} />
        <Wave levels={m.levels} bars={72} played={played} />
      </div>
      <div className="mb-scrub">
        <span>{tc(player.at)}</span>
        <input type="range" min={0} max={m.duration_s || 1} step={0.1} value={player.at} aria-label="Where in the file" disabled={!url}
          onChange={(e) => player.seek(Number(e.target.value))} style={{ ['--p' as string]: `${played * 100}%` }} />
        <span>{tc(m.duration_s)}</span>
      </div>
    </div>
  )
}

function Still({ sha, at }: { sha: string; at: number }) {
  const url = useAssetUrl(sha)
  return <figure>{url ? <img src={url} alt="" /> : <span className="mb-nostill" />}<figcaption>{at.toFixed(1)} s</figcaption></figure>
}

/** Read again (mock 10): off while it reads or once read (the same file reads free, nothing new to read), on after a
 *  failed read; busy "Reading…"; done "Read · 6 stills"; failed "Not read · Try again". */
function ReadAgain({ m }: { m: MediaFile }) {
  const { doc: store, relay, runner } = useServices()
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const reading = m.read.state === 'reading' || busy
  const read = m.read.state === 'read'
  const off = reading || read
  const why = reading ? 'Reading now' : read ? 'Already read · the same file reads free' : undefined
  const go = () => {
    setBusy(true)
    setSaid(null)
    void readMedia({ doc: store, relay, runner }, m.id).catch((e) => setSaid(e instanceof Error ? e.message : 'Not read · Try again')).finally(() => setBusy(false))
  }
  return (
    <div className="mb-again">
      <button type="button" className={`btn sm ${m.read.state === 'failed' ? 'mb-failed' : ''}`} disabled={off} title={why} aria-busy={reading} onClick={go}>
        {reading ? 'Reading…' : m.read.state === 'failed' ? 'Not read · Try again' : 'Read again'}
      </button>
      {why && <span className="faint">{why}</span>}
      {said && <span className="mb-err" role="alert">{said}</span>}
    </div>
  )
}

function VideoBody({ m }: { m: MediaFile }) {
  const doc = useDoc()
  const a = doc.assets[m.asset]
  const job = readJobOf(doc, m.id)
  const stills = m.stills ?? []
  const reading = m.read.state === 'reading' || m.read.state === 'unread'
  return (
    <>
      <Player m={m} />
      <div className="bc mb-read">
        <div className="bc-hd"><AgentFigure agent="ellis" size={20} decorative {...(reading ? { state: 'working' as const } : {})} /><span className="bc-who">Knowledge agent · {reading ? 'Reading it' : m.read.state === 'failed' ? 'Could not read it' : 'Read it'}</span><span className="bc-t">{ago(job?.updated_at ?? job?.created_at)}</span></div>
        {reading && <p className="bc-note">Taking 6 stills and looking at them once. The same file never costs twice.</p>}
        {m.read.state === 'failed' && <p className="bc-note">{job?.error?.message ?? 'Nell could not read it.'} Its name and length still go with every job.</p>}
        {stills.length > 0 && <div className="mb-stills">{stills.map((s) => <Still key={s.asset} sha={s.asset} at={s.at_s} />)}</div>}
        {m.card?.text && <div className="bc-text">{m.card.text}</div>}
        {m.read.state === 'read' && !m.card?.text && <p className="bc-note">Claude is off for this agency: the stills go, with no card.</p>}
        <dl className="mb-facts">
          <dt>Length</dt><dd>{secs(m.duration_s)}{a?.w && a?.h ? <small> · {a.w}×{a.h}</small> : null}{a?.bytes ? <small> · {(a.bytes / 1024 / 1024).toFixed(1)} MB</small> : null}</dd>
          <dt>Sound</dt><dd>Claude can't hear it<small> · its card is from the pictures only</small></dd>
          <dt>Words</dt><dd>{m.words?.text ? `“${m.words.text}”` : 'None typed'}</dd>
        </dl>
        <ReadAgain m={m} />
      </div>
    </>
  )
}

/** The words box (mock 04b): Save words off until there are words, busy "Saving…", done "Saved · 21 words", failed
 *  "Not saved · Try again". Saving keeps them on the file; no job runs. */
function WordsBox({ m, onDone }: { m: MediaFile; onDone: () => void }) {
  const { doc: store } = useServices()
  const [text, setText] = useState(m.words?.text ?? '')
  const [state, setState] = useState<'idle' | 'saving' | 'done' | 'failed'>('idle')
  const empty = !text.trim()
  const save = () => {
    setState('saving')
    void saveWords(store, m.id, text).then(() => { setState('done'); onDone() }, () => setState('failed'))
  }
  return (
    <div className="mb-words">
      <div className="mb-kicker">The words<span className="r">yours win · nothing is sent</span></div>
      <div className="bt-box">
        <textarea aria-label="The words in it that matter" placeholder="Type what is said or sung, as it matters" maxLength={WORDS_MAX} value={text} ref={(el) => { if (el && !el.dataset.focused) { el.dataset.focused = '1'; el.focus({ preventScroll: true }) } }}
          onChange={(e) => { setText(e.target.value); if (state !== 'saving') setState('idle') }} />
        <div className="bt-hint">{m.has_speech === false ? 'Said to be music or sound. Type lyrics or a line only if they matter.' : "If it's a voice, its words go as the line. If it is a song, type the lyrics that matter."}</div>
        <div className="row">
          <span className="sp" />
          <button type="button" className="btn sm ghost" onClick={onDone}>Cancel</button>
          <button type="button" className={`btn sm ${state === 'failed' ? 'mb-failed' : 'dark'}`} disabled={empty || state === 'saving'} aria-busy={state === 'saving'} title={empty ? 'Type the words first' : undefined} onClick={save}>
            {state === 'saving' ? 'Saving…' : state === 'failed' ? 'Not saved · Try again' : 'Save words'}
          </button>
        </div>
      </div>
      <p className="faint mb-small">{empty ? 'Save words is off until there are words. ' : ''}Saving keeps them on the file; no job runs.</p>
    </div>
  )
}

/** Send it to be written down, said before it goes: off for a file that is too long. */
function WriteDown({ m, primary = false }: { m: MediaFile; primary?: boolean }) {
  const services = useServices()
  const doc = useDoc()
  const [failed, setFailed] = useState<string | null>(null)
  const state = hearingOf(doc, m.id)
  const long = m.duration_s > HEAR_MAX_S
  const go = () => { setFailed(null); void hearMedia(services, m.id).catch((e) => setFailed(e instanceof Error ? e.message : 'Not sent. Try again.')) }
  return (
    <>
      <button type="button" className={`btn sm ${primary ? 'dark' : ''}`} disabled={long || state === 'busy'} aria-busy={state === 'busy'} title={long ? TOO_LONG : 'It is sent to ElevenLabs, once'} onClick={go}>
        {state === 'busy' ? 'Being written down…' : state === 'failed' ? 'Try again' : 'Write it down'}
      </button>
      {failed && <span className="mb-err" role="alert">{failed}</span>}
    </>
  )
}

/** What was written down: the names to check first (they are what is misheard), then every turn, each put right in place. */
function Heard({ m }: { m: MediaFile }) {
  const { doc: store } = useServices()
  const h = m.heard!
  const turns = turnsOf(h)
  const cutBy = turnsLeftOut(h)
  const [all, setAll] = useState(false)
  const shown = all ? turns : turns.slice(0, 6)
  return (
    <div className="bc mb-heard" role="group" aria-label="What was written down">
      <div className="bc-hd"><AgentFigure agent="ellis" size={20} decorative /><span className="bc-who">Written down by ElevenLabs{h.corrected ? ' · you changed it' : ''}</span></div>
      {!!h.check?.length && (
        <div className="mb-names" role="group" aria-label="Names to check">
          <b>Names to check</b>
          <p className="bc-note">Names are what gets misheard. Put one right here and it changes everywhere below.</p>
          {h.check.map((n) => <NameRow key={n} name={n} onSay={(right) => saveHeard(store, m.id, (x) => checkName(x, n, right), right === n ? `check the name “${n}” in ${m.file_name}` : `change “${n}” to “${right}” in ${m.file_name}`)} />)}
        </div>
      )}
      {turns.length ? (
        <ol className="mb-turns" aria-label="What is said">
          {shown.map((t, i) => <Turn key={i} who={t.who} said={t.said} onSave={(words) => saveHeard(store, m.id, (x) => correctTurn(x, i, words), `correct the words of ${m.file_name}`)} />)}
        </ol>
      ) : <p className="bc-note">No one speaks in it that could be heard.</p>}
      {!all && turns.length > shown.length && <button type="button" className="btn link" onClick={() => setAll(true)}>Show all {turns.length}</button>}
      {all && cutBy > 0 && <p className="bc-note">{cutBy} more were too many to keep.</p>}
      <p className="bc-note">Claude reads these words and how they were said. It can't hear the recording, so music and the feel of a voice are not in it: say those yourself.</p>
    </div>
  )
}

function NameRow({ name, onSay }: { name: string; onSay: (right: string) => Promise<void> }) {
  const [text, setText] = useState(name)
  const [busy, setBusy] = useState(false)
  const same = text.trim() === name || !text.trim()
  const say = () => { setBusy(true); void onSay(same ? name : text.trim()).finally(() => setBusy(false)) }
  return (
    <form className="mb-name" onSubmit={(e) => { e.preventDefault(); say() }}>
      <input className="input" aria-label={`The name heard as ${name}`} value={text} maxLength={80} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="btn sm" disabled={busy}>{same ? 'It is right' : 'Change it'}</button>
    </form>
  )
}

/** One turn: its words open to be put right; kept on leaving the box or Enter, given back on Escape. */
function Turn({ who, said, onSave }: { who: string; said: string; onSave: (words: string) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null)
  const keep = () => { if (draft !== null && draft.trim() && draft.trim() !== said) void onSave(draft); setDraft(null) }
  return (
    <li>
      <span className="who">{who}</span>
      {draft === null
        ? <button type="button" className="said" title="Correct these words" onClick={() => setDraft(said)}>{said}</button>
        : <textarea autoFocus aria-label={`What ${who} says`} rows={Math.min(8, 1 + Math.ceil(draft.length / 44))} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={keep}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); keep() } else if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) } }} />}
    </li>
  )
}

function AudioBody({ m }: { m: MediaFile }) {
  const { doc: store } = useServices()
  const doc = useDoc()
  const sound = useConfig().config.flags.sound === true
  const hearing = hearingOf(doc, m.id)
  const [typing, setTyping] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const [answering, setAnswering] = useState<'none' | 'later' | null>(null)
  const span = m.levels ? soundSpan(m.levels, m.duration_s) : undefined
  const words = m.words?.text?.trim()
  const answer = (a: 'none' | 'later') => {
    setAnswering(a)
    void answerWords(store, m.id, a).finally(() => setAnswering(null))
  }
  return (
    <>
      <Player m={m} />
      {asksForWords(m) && !typing && !hearing && (
        <div className="bc ask mb-ask" role="group" aria-label="The Knowledge agent asks">
          <div className="bc-hd"><AgentFigure agent="ellis" size={20} state="needs-you" decorative /><span className="bc-who">Knowledge agent · asks</span><span className="bc-t">now</span></div>
          <div className="bc-q">Are there words in it that matter?</div>
          <p className="bc-note">Type them and they go with every job this file feeds: the line for a voice, what a track says for the script and the shot plan. Without them Claude gets only the name and the length.{sound ? ' Or have them written down: the file is sent to ElevenLabs once.' : ''}</p>
          <div className="bc-act">
            {sound && <WriteDown m={m} primary />}
            <button type="button" className={`btn sm ${sound ? '' : 'dark'}`} onClick={() => setTyping(true)}>Type the words</button>
            <button type="button" className="btn sm" disabled={!!answering} aria-busy={answering === 'none'} onClick={() => answer('none')}>{answering === 'none' ? 'Saving…' : 'No words: music or sound'}</button>
            <button type="button" className="later" disabled={!!answering} onClick={() => answer('later')}>Later</button>
          </div>
        </div>
      )}
      {hearing && (
        <div className="bc" role="status">
          <div className="bc-hd"><AgentFigure agent="ellis" size={20} decorative {...(hearing === 'busy' ? { state: 'working' as const } : {})} /><span className="bc-who">{hearing === 'busy' ? 'Being written down' : 'Not written down'}</span></div>
          <p className="bc-note">{hearing === 'busy' ? 'Sent to ElevenLabs to be written down. You can go on working.' : readJobOf(doc, m.id)?.error?.message ?? 'It could not be written down.'}</p>
          {hearing === 'failed' && <div className="bc-act"><WriteDown m={m} /></div>}
        </div>
      )}
      {m.heard && <Heard m={m} />}
      {typing && <WordsBox m={m} onDone={() => { setTyping(false); const n = store.get().media?.[m.id]?.words?.text; if (n) setSaved(`Saved · ${wordCount(n)} ${wordCount(n) === 1 ? 'word' : 'words'}`) }} />}
      {saved && !typing && <span className="mb-done" role="status">{saved}</span>}
      <div className="bc mb-knows">
        <div className="bc-hd"><AgentFigure agent="ellis" size={20} decorative /><span className="bc-who">Knowledge agent · what it knows</span></div>
        <p className="bc-note">Claude can't hear audio. {m.heard ? `It knows what was written down${words ? ', your words, which win over it,' : ''} and this:` : words ? 'It knows your words and this:' : 'Without its words it knows only this:'}</p>
        <dl className="mb-facts">
          <dt>Name</dt><dd>{m.file_name}</dd>
          <dt>Length</dt><dd>{secs(m.duration_s)}{span ? <small> · sound from {span.fromS.toFixed(1)} s to {span.toS.toFixed(1)} s{span.pauses ? `, ${span.pauses === 1 ? 'one pause' : span.pauses === 2 ? 'two pauses' : `${span.pauses} pauses`}` : ''}</small> : null}</dd>
          <dt>Kind</dt><dd>{m.has_speech === true || (m.heard && m.heard.speakers > 0) ? 'Has words that matter' : m.has_speech === false ? 'Music or sound' : 'Not said yet'}</dd>
          <dt>Words</dt><dd>{words ? <>“{words}” {!typing && <button type="button" className="btn link" onClick={() => setTyping(true)}>Edit</button>}</> : <>None typed {!typing && <button type="button" className="btn link" onClick={() => setTyping(true)}>Type the words</button>}</>}</dd>
        </dl>
        {sound && !m.heard && !hearing && !asksForWords(m) && <div className="bc-act"><WriteDown m={m} /><span className="faint mb-small">Sent to ElevenLabs, once</span></div>}
      </div>
    </>
  )
}

/** Where an audio file is linked, and what it is for there: the use can be changed, and so can what was said of a sound to
 *  put in the ad (features/audio-inputs.clan). */
function Linked({ m }: { m: MediaFile }) {
  const doc = useDoc()
  const links = Object.values(doc.links ?? {}).filter((l) => l.from.kind === 'media' && l.from.id === m.id).sort((a, b) => (a.id < b.id ? -1 : 1))
  if (m.kind !== 'audio' || !links.length) return null
  return (
    <>
      <div className="mb-kicker">What it is for</div>
      <div className="mb-uses">{links.map((l) => <LinkedUse key={l.id} m={m} link={l} />)}</div>
    </>
  )
}

function LinkedUse({ m, link }: { m: MediaFile; link: Link }) {
  const services = useServices()
  const doc = useDoc()
  const sound = useConfig().config.flags.sound === true
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [why, setWhy] = useState<string | null>(null)
  const { [link.id]: _own, ...others } = doc.links
  const can = linkInputCheck({ ...doc, links: others }, link.from, link.to)
  const uses = usesOf(m, can.ok ? can.roles : [link.role as CoreRole], sound)
  if (!uses.includes(link.role as CoreRole)) uses.unshift(link.role as CoreRole)
  const change = async (role: Link['role'], about?: string) => {
    if (role === 'track' && sound && about === undefined) return setAsking(true)
    setBusy(true)
    setWhy(null)
    try {
      const r = await changeUse(services.doc, link.id, role, about)
      if (!r.ok) setWhy(r.reason)
      else if (sound && isHeardFor(m, role)) await hearMedia(services, m.id)
      setAsking(false)
    } catch (e) {
      setWhy(e instanceof Error ? e.message : 'That was not changed. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const where = endWords(doc, link.to)
  const note = !isHeardFor(m, link.role) && uses.some((u) => isHeardFor(m, u))
  return (
    <div className="mb-linked">
      <b>{where}</b>
      {asking ? <AskAbout into={link.to.kind} value={link.about} busy={busy} yes="Save" onPut={(about) => void change('track', about)} onBack={() => setAsking(false)} /> : <>
        <div className="row">
          <select className="input" aria-label={`What it is for in ${where}`} value={link.role} disabled={busy} onChange={(e) => void change(e.target.value as Link['role'])}>
            {uses.map((u) => <option key={u} value={u}>{roleWords(u, m, sound).title}</option>)}
          </select>
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void unlinkInput(services.doc, link.id)}>Unlink</button>
        </div>
        {link.role === 'track' && <p>{link.about ? `“${link.about}”` : 'It plays from the start, under all of it.'} {sound && <button type="button" className="btn link" onClick={() => setAsking(true)}>{link.about ? 'Change' : 'Say when it plays'}</button>}</p>}
        {note && sound && <small>To be read or copied it is sent to ElevenLabs to be written down.</small>}
      </>}
      {why && <span className="mb-err" role="alert">{why}</span>}
    </div>
  )
}

/** What each use does, and where (mock 03b, 04). */
function Uses({ m }: { m: MediaFile }) {
  const sound = useConfig().config.flags.sound === true
  const uses = m.kind === 'video'
    ? [{ role: 'input' as const, where: 'Script, Storyboard, Film, Sketch area, Shot' }, { role: 'motion' as const, where: 'Storyboard, Film, Shot' }]
    : [...(sound ? [{ role: 'input' as const, where: 'Script, Storyboard, Film, Shot, Radio ad' }, { role: 'like' as const, where: 'Script, Storyboard, Film, Radio ad' }] : []),
      { role: 'track' as const, where: sound ? 'Script, Storyboard, Film, Radio ad' : 'Script, Storyboard, Film' }, { role: 'voice' as const, where: 'Film, Shot' }]
  return (
    <>
      <div className="mb-kicker">Link it as<span className="r">or drag from its port</span></div>
      <div className="mb-uses">
        {uses.map((u) => {
          const w = roleWords(u.role, m, sound)
          return <div key={u.role} className="mb-use"><b>{w.title}</b><span>{w.does}. {w.note}.</span><small>{u.where}</small></div>
        })}
      </div>
    </>
  )
}

function Actions({ m, onDelete }: { m: MediaFile; onDelete: () => void }) {
  const [saving, setSaving] = useState<'idle' | 'busy' | 'missing'>('idle')
  const save = () => {
    setSaving('busy')
    void getBlob(m.asset).then((b) => { if (b) { download(b, m.file_name); setSaving('idle') } else setSaving('missing') }, () => setSaving('missing'))
  }
  return (
    <div className="mb-actions">
      <button type="button" className="btn sm dark" onClick={() => canvasActions.setMode('link')} title="Then click what it should feed (L)">Link…</button>
      <button type="button" className="btn sm" disabled={saving === 'busy'} aria-busy={saving === 'busy'} onClick={save}>{saving === 'busy' ? 'Saving…' : saving === 'missing' ? 'Not in this browser' : 'Download'}</button>
      <button type="button" className="btn sm ghost mb-delete" onClick={onDelete}>Delete</button>
    </div>
  )
}
