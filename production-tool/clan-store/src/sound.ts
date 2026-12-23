// The sound of a film or a radio ad (features/audio-studio.clan), pure and shared:
//
//   sameWords      whether two texts say the same words: what a performed line, and a take, are held to.
//   spokenSeconds  about how long words take to say, before there is a take.
//   arrangeRadio   every cue of a radio ad placed in time from its order, fitted to the booked length.
//   filmLayers, radioLayers   the `mix` stitch and the preview play (relay-api Mix, with each sound as its sha256 for the
//                  web to turn into an assetRef, as compileTimeline does).
//   staleCue, outstanding     what still has to be made, made again or listened to.
//
// Nothing here cuts a word: a line always plays its whole take, and what does not fit is said, in seconds.

const r3 = (x: number) => Math.round(x * 1000) / 1000
const values = <T>(m: Record<string, T> | undefined): T[] => Object.values(m ?? {})

export interface SoundOwner { kind: 'video' | 'radio'; id: string }
/** document.schema.json audio_cue, as far as these functions read it. */
export interface CueLike {
  id: string
  v: number
  owner: SoundOwner
  kind: 'line' | 'sfx' | 'ambience' | 'music' | 'pause'
  text: string
  who?: string
  voice_id?: string
  note?: string
  performed?: string
  order_key: string
  at_s?: number
  length_s?: number
  under?: boolean
  gain_db?: number
  fade_in_s?: number
  fade_out_s?: number
  muted?: boolean
  locked?: boolean
  pick?: string
  media_id?: string
  script_id?: string
}
/** document.schema.json audio_take, as far as these functions read it. */
export interface TakeLike { id: string; v: number; cue_id: string; asset: string; duration_s: number; words: string; check?: { ok: boolean } }
interface LinkLike { id: string; from: { kind: string; id: string }; to: { kind: string; id: string }; role: string; start_s?: number; gain_db?: number; about?: string }
type BusName = 'native' | 'voice' | 'effects' | 'music'
interface MixLike { target?: 'online' | 'tv' | 'radio'; music_under_db?: number; effects_under_db?: number; buses?: Partial<Record<BusName, { gain_db?: number; muted?: boolean }>> }
/** The parts of the document sound is read from. The web's ProductionDocument is one. */
export interface SoundDoc {
  audio_cues?: Record<string, CueLike>
  audio_takes?: Record<string, TakeLike>
  radios?: Record<string, { id: string; length_s: number }>
  videos?: Record<string, { id: string; mix?: MixLike }>
  media?: Record<string, { id: string; kind: string; asset: string; duration_s: number }>
  links?: Record<string, LinkLike>
}

const byOrder = (a: CueLike, b: CueLike) => (a.order_key < b.order_key ? -1 : a.order_key > b.order_key ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** A film's or radio ad's cues, in their order. */
export function cuesOf<C extends CueLike>(doc: { audio_cues?: Record<string, C> }, owner: SoundOwner): C[] {
  return values(doc.audio_cues).filter((c) => c.owner.kind === owner.kind && c.owner.id === owner.id).sort(byOrder)
}

// ── words ───────────────────────────────────────────────────────────────────

/** Holds a decimal point while punctuation goes (a private-use character no script has). */
const POINT = '\uE000'

/** A text as the words it says: without [tags], capitals and punctuation. What is said aloud stays: the point in a
 *  number, and signs such as €, % and &. "1,000" is "1000". */
export function spokenWords(text: string): string[] {
  return text.normalize('NFKC')
    .replace(/\[[^\]]*\]/g, ' ')
    .toLowerCase()
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/(\d)\.(?=\d)/g, `$1${POINT}`)
    .replace(/(\p{L})['’‘](?=\p{L})/gu, '$1')
    .replace(/[^\p{L}\p{M}\p{N}\p{S}%&@#\uE000]+|[`^]/gu, ' ')
    .replaceAll(POINT, '.')
    .trim().split(/\s+/).filter(Boolean)
}

/** True when [tags], capitals and punctuation are all that differ. */
export function sameWords(text: string, performed: string): boolean {
  const a = spokenWords(text)
  const b = spokenWords(performed)
  return a.length === b.length && a.every((w, i) => w === b[i])
}

/** Whether `take` was made from other words than the cue has now. */
export function staleCue(cue: Pick<CueLike, 'text'>, take: Pick<TakeLike, 'words'>): boolean {
  return !sameWords(cue.text, take.words)
}

/** Words a second, said at an ad's pace. */
export const WORDS_PER_S = 2.6
const ADDRESS = /^(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:\/\S*)?$/u

/** How many words a written word is said as: a number about one for each digit, an address its parts and each dot. */
function saidAs(token: string): number {
  const w = token.replace(/^[^\p{L}\p{N}€$£]+|[^\p{L}\p{N}%]+$/gu, '')
  if (!w) return 0
  if (ADDRESS.test(w)) {
    const parts = w.replace(/^https?:\/\//, '').split(/([./-])/).filter(Boolean)
    return parts.reduce((n, p) => n + (/^[./-]$/.test(p) ? 1 : p === 'www' ? 3 : Math.ceil(p.length / 5)), 0)
  }
  const digits = (w.match(/\d/g) ?? []).length
  return digits ? digits + (/[\p{L}%€$£]/u.test(w) ? 1 : 0) : 1
}

/** About how long `text` takes to say, in seconds: 2.6 words a second, numbers and web addresses slower. */
export function spokenSeconds(text: string): number {
  const n = text.replace(/\[[^\]]*\]/g, ' ').split(/[\s—–…]+/).reduce((a, t) => a + saidAs(t), 0)
  return n ? r3(Math.max(0.4, n / WORDS_PER_S)) : 0
}

// ── what a cue plays ────────────────────────────────────────────────────────

/** The sound a cue plays now: its Audio file, else its picked take. Undefined when there is none yet. */
export function soundOf(doc: SoundDoc, cue: CueLike): { asset: string; duration_s: number; take_id?: string; media_id?: string } | undefined {
  if (cue.kind === 'pause') return undefined
  if (cue.media_id) {
    const m = doc.media?.[cue.media_id]
    return m ? { asset: m.asset, duration_s: m.duration_s, media_id: m.id } : undefined
  }
  const t = cue.pick ? doc.audio_takes?.[cue.pick] : undefined
  return t ? { asset: t.asset, duration_s: t.duration_s, take_id: t.id } : undefined
}

// ── arrangeRadio ────────────────────────────────────────────────────────────

/** The breath between two sounds, and the least it closes to. */
export const GAP_S = 0.35
export const GAP_MIN_S = 0.08
/** A pause with no length, and the least a pause closes to. */
export const PAUSE_S = 0.6
export const PAUSE_MIN_S = 0.2
/** The most a line is sped up to fit. */
export const SPEED_MAX = 1.06
/** What an effect, an ambience or music with no sound and no length is taken to last. */
const GUESS_S = { sfx: 1.5, ambience: 4, music: 4 }

export interface PlacedCue {
  cue_id: string
  kind: CueLike['kind']
  at_s: number
  /** How long it is heard (a line, at its speed), or how long a pause waits. 0: it is never heard. */
  length_s: number
  under: boolean
  /** It has no sound yet: its length is a guess. */
  estimated: boolean
}
export interface RadioArrangement {
  /** Every cue of the ad, in its order. */
  items: PlacedCue[]
  /** The booked length. */
  length_s: number
  /** When the last thing that must be heard whole ends: a line, or a sound the next one waits for. */
  ends_s: number
  /** Seconds past the booked length with everything closed up; 0 when it fits. */
  over_s: number
  /** How fast its lines play: 1 to 1.06. */
  speed: number
  /** The last thing done to make it fit. over: nothing is left to do, so a line has to lose words. */
  fitted: 'as_is' | 'gaps' | 'pauses' | 'speed' | 'over'
}

/** Under this, a difference is rounding, not time. */
const EPS = 0.005

/** The largest x in 0..1 for which `fits(x)`, given that 0 does. */
function largest(fits: (x: number) => boolean): number {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  return lo
}

/**
 * Every cue of a radio ad in time, from its order. A line lasts its picked take (or its Audio file), else about as long as
 * its words take to say. What is `under` does not hold up the next; a bed with no length plays to the end, or until the
 * next one of its kind. A cue with an `at_s` starts there, or once the sound before it is over. When the ad runs past its
 * booked length the gaps close first, then the pauses, then the lines play up to 6% faster; no word is ever cut, and what
 * is still over is `over_s`.
 */
export function arrangeRadio(doc: SoundDoc, radioId: string): RadioArrangement {
  const booked = doc.radios?.[radioId]?.length_s ?? 0
  const cues = cuesOf(doc, { kind: 'radio', id: radioId }).map((cue) => {
    const sound = soundOf(doc, cue)
    const natural = cue.kind === 'pause' ? cue.length_s ?? PAUSE_S
      : cue.kind === 'line' ? sound?.duration_s ?? cue.length_s ?? spokenSeconds(cue.text)
        : cue.length_s ?? sound?.duration_s ?? GUESS_S[cue.kind]
    return { cue, natural, estimated: cue.kind !== 'pause' && !sound }
  })

  /** gaps and pauses: 1 as they are, 0 closed as far as they go. */
  const lay = (gaps: number, pauses: number, speed: number) => {
    const gap = GAP_MIN_S + (GAP_S - GAP_MIN_S) * gaps
    const at: { start: number; length: number }[] = []
    let cursor = 0
    let ends = 0
    let breath = false // whether the last thing was a sound, so the next takes a breath after it
    for (const { cue, natural } of cues) {
      if (cue.kind === 'pause') {
        const least = Math.min(natural, PAUSE_MIN_S)
        const start = Math.max(cursor, cue.at_s ?? 0)
        const length = least + (natural - least) * pauses
        at.push({ start, length })
        cursor = start + length
        breath = false
        continue
      }
      const length = cue.kind === 'line' ? natural / speed : natural
      if (cue.under) {
        const start = cue.at_s ?? cursor
        at.push({ start, length })
        if (cue.kind === 'line') ends = Math.max(ends, start + length)
        continue
      }
      const start = cue.at_s !== undefined ? Math.max(cursor, cue.at_s) : cursor + (breath && length > 0 ? gap : 0)
      at.push({ start, length })
      if (length <= 0) continue
      cursor = start + length
      ends = Math.max(ends, cursor)
      breath = true
    }
    return { at, ends }
  }
  const fits = (gaps: number, pauses: number, speed: number) => lay(gaps, pauses, speed).ends <= booked + EPS / 2

  let gaps = 1
  let pauses = 1
  let speed = 1
  let fitted: RadioArrangement['fitted'] = 'as_is'
  if (!fits(1, 1, 1)) {
    if (fits(0, 1, 1)) {
      fitted = 'gaps'
      gaps = largest((x) => fits(x, 1, 1))
    } else if (fits(0, 0, 1)) {
      fitted = 'pauses'
      gaps = 0
      pauses = largest((x) => fits(0, x, 1))
    } else {
      gaps = 0
      pauses = 0
      speed = SPEED_MAX
      fitted = fits(0, 0, SPEED_MAX) ? 'speed' : 'over'
      if (fitted === 'speed') {
        // The slowest that fits, to a thousandth.
        const slowest = SPEED_MAX - (SPEED_MAX - 1) * largest((x) => fits(0, 0, SPEED_MAX - (SPEED_MAX - 1) * x))
        speed = Math.min(SPEED_MAX, Math.ceil(slowest * 1000) / 1000)
      }
    }
  }
  const { at, ends } = lay(gaps, pauses, speed)
  const over = ends - booked
  const stop = over > EPS ? ends : booked
  const items = cues.map(({ cue, natural, estimated }, i): PlacedCue => {
    const start = at[i].start
    let length = at[i].length
    if (cue.under && cue.kind !== 'line' && cue.kind !== 'pause') {
      // A bed with no length plays on until the next of its kind, else to the end; nothing under plays past the end.
      const bed = cue.kind !== 'sfx' && cue.length_s === undefined
      const next = bed ? cues.findIndex((c, j) => j > i && c.cue.kind === cue.kind && at[j].start >= start) : -1
      const until = !bed ? start + natural : next >= 0 ? at[next].start : stop
      length = Math.max(0, Math.min(stop, until) - start)
    }
    return { cue_id: cue.id, kind: cue.kind, at_s: r3(start), length_s: r3(length), under: !!cue.under, estimated }
  })
  return { items, length_s: booked, ends_s: r3(ends), over_s: over > EPS ? r3(over) : 0, speed, fitted }
}

// ── the mix ─────────────────────────────────────────────────────────────────

/** What each delivery is brought to: loudness (LUFS) and true peak (dBTP). */
export const MIX_TARGETS = { online: { i: -14, tp: -1 }, tv: { i: -23, tp: -1 }, radio: { i: -16, tp: -1 } } as const
export const MUSIC_UNDER_DB = -12
export const EFFECTS_UNDER_DB = -8

/** One sound of a mix (relay-api Mix.layers), with its sound as a sha256. */
export interface MixLayer {
  /** The cue it plays, or the link of a track. */
  id: string
  bus: 'voice' | 'effects' | 'music'
  asset: string
  /** Ad time. */
  atS: number
  /** The sound's own time. */
  inS?: number
  outS?: number
  gainDb: number
  fadeInS?: number
  fadeOutS?: number
  /** Ad time: the sound repeats until then. */
  loopToS?: number
  /** A line played faster, its pitch kept; only when it is not 1. */
  speed?: number
}
/** relay-api Mix. */
export interface SoundMix {
  target: { i: number; tp: number }
  musicUnderDb: number
  effectsUnderDb: number
  buses?: Partial<Record<BusName, { gainDb?: number; muted?: boolean }>>
  layers: MixLayer[]
}

const BUS = { line: 'voice', sfx: 'effects', ambience: 'effects', music: 'music' } as const

/** One cue as a layer from `atS`: all of its sound, or `lengthS` of it (looped when it is shorter). A line is never cut. */
function layerOf(cue: CueLike, sound: { asset: string; duration_s: number }, atS: number, lengthS: number | undefined): MixLayer {
  const want = cue.kind === 'line' ? undefined : lengthS
  return {
    id: cue.id,
    bus: BUS[cue.kind as keyof typeof BUS],
    asset: sound.asset,
    atS: r3(atS),
    ...(want !== undefined && want < sound.duration_s - EPS ? { inS: 0, outS: r3(want) } : {}),
    ...(want !== undefined && want > sound.duration_s + EPS ? { loopToS: r3(atS + want) } : {}),
    gainDb: cue.gain_db ?? 0,
    ...(cue.fade_in_s ? { fadeInS: cue.fade_in_s } : {}),
    ...(cue.fade_out_s ? { fadeOutS: cue.fade_out_s } : {}),
  }
}

/**
 * A film's sound as the mix plays it: its cues that have a sound and are not muted, at their ad time, with the film's
 * levels. The clips' own sound comes with the clips (only its bus is here), and Audio files linked as tracks go with the
 * timeline plan (compileTracks), so neither is among the layers.
 */
export function filmLayers(doc: SoundDoc, videoId: string): SoundMix {
  const mix = doc.videos?.[videoId]?.mix ?? {}
  const layers = cuesOf(doc, { kind: 'video', id: videoId })
    .flatMap((cue) => {
      const sound = cue.muted || cue.at_s === undefined ? undefined : soundOf(doc, cue)
      return sound ? [layerOf(cue, sound, cue.at_s!, cue.length_s)] : []
    })
    .sort((a, b) => a.atS - b.atS)
  const buses: NonNullable<SoundMix['buses']> = {}
  for (const [name, b] of Object.entries(mix.buses ?? {}) as [BusName, { gain_db?: number; muted?: boolean }][]) {
    if (b.gain_db === undefined && b.muted === undefined) continue
    buses[name] = { ...(b.gain_db !== undefined ? { gainDb: b.gain_db } : {}), ...(b.muted !== undefined ? { muted: b.muted } : {}) }
  }
  return {
    target: { ...MIX_TARGETS[mix.target ?? 'online'] },
    musicUnderDb: mix.music_under_db ?? MUSIC_UNDER_DB,
    effectsUnderDb: mix.effects_under_db ?? EFFECTS_UNDER_DB,
    ...(Object.keys(buses).length ? { buses } : {}),
    layers,
  }
}

/**
 * A radio ad's sound as the mix plays it: its cues where arrangeRadio puts them, and the Audio files linked into it as
 * tracks, from their start to the end of the ad. A cue with no sound yet, or muted, keeps its place and is not a layer.
 */
export function radioLayers(doc: SoundDoc, radioId: string): SoundMix {
  const plan = arrangeRadio(doc, radioId)
  const layers: MixLayer[] = []
  for (const it of plan.items) {
    const cue = doc.audio_cues![it.cue_id]
    const sound = cue.muted || it.length_s <= 0 ? undefined : soundOf(doc, cue)
    if (sound) layers.push({ ...layerOf(cue, sound, it.at_s, it.length_s), ...(cue.kind === 'line' && plan.speed !== 1 ? { speed: plan.speed } : {}) })
  }
  const end = plan.over_s ? plan.ends_s : plan.length_s
  // A file the person said something of (its about, features/audio-inputs.clan) plays where a cue puts it, never under it all.
  const tracks = values(doc.links).filter((l) => l.role === 'track' && l.to.kind === 'radio' && l.to.id === radioId && l.from.kind === 'media' && !l.about)
  for (const l of tracks.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const m = doc.media?.[l.from.id]
    const atS = r3(l.start_s ?? 0)
    const left = r3(end - atS)
    if (!m || m.kind !== 'audio' || left <= 0) continue
    layers.push({ id: l.id, bus: 'music', asset: m.asset, atS, ...(left < m.duration_s - EPS ? { inS: 0, outS: left } : {}), gainDb: l.gain_db ?? 0 })
  }
  return { target: { ...MIX_TARGETS.radio }, musicUnderDb: MUSIC_UNDER_DB, effectsUnderDb: EFFECTS_UNDER_DB, layers: layers.sort((a, b) => a.atS - b.atS) }
}

// ── what is left to do ──────────────────────────────────────────────────────

/** words: it says nothing yet. voice: a line with no voice. take: nothing made. pick: takes, none chosen. stale: made from
 *  other words. check: the words heard were not the words written. */
export type OutstandingWhy = 'words' | 'voice' | 'take' | 'pick' | 'stale' | 'check'
export interface Outstanding { cue_id: string; why: OutstandingWhy }

/** What a film or radio ad still needs before its sound is done, in cue order, one reason a cue. Pauses, muted cues and
 *  cues that play an Audio file need nothing. */
export function outstanding(doc: SoundDoc, owner: SoundOwner): Outstanding[] {
  const made = new Set(values(doc.audio_takes).map((t) => t.cue_id))
  const why = (cue: CueLike): OutstandingWhy | undefined => {
    if (cue.kind === 'pause' || cue.muted || cue.media_id) return undefined
    const take = cue.pick ? doc.audio_takes?.[cue.pick] : undefined
    if (take) return staleCue(cue, take) ? 'stale' : take.check && !take.check.ok ? 'check' : undefined
    if (made.has(cue.id)) return 'pick'
    if (!cue.text.trim()) return 'words'
    return cue.kind === 'line' && !cue.voice_id ? 'voice' : 'take'
  }
  return cuesOf(doc, owner).flatMap((cue) => {
    const w = why(cue)
    return w ? [{ cue_id: cue.id, why: w }] : []
  })
}
