// The mock relay's sound (features/audio-studio.clan): small WAV files made here, so the whole of Sound runs with no
// backend and nothing is paid for. A line is a low buzz shaped into syllables with a breath between phrases, music a slow
// chord, an effect a short burst; each job's differ a little, so two takes can be told apart by ear.
//
// Test hook: a line with #mishear is heard with its last word missing.

import { RULES } from '../audio/rules'
import type { Job, JobInput, JobRequest, MixInput, Op, SoundReport, VoiceOption } from '../contracts/types'

const OPS: readonly Op[] = ['vo', 'sfx', 'music', 'listen', 'revoice', 'voices', 'audio_mix', 'sound_plan', 'readings', 'sound_review']
export const isSoundOp = (op: Op) => OPS.includes(op)

export type SoundAnswer = Pick<Job, 'sound' | 'voices' | 'mix' | 'soundPlan' | 'readings' | 'soundReview'>
export interface SoundFile { blob: Blob; mime: 'audio/wav' | 'audio/mpeg'; durationS: number }
type GetInput = (sha: string) => Promise<Blob | undefined>

const RATE = 16000
const r2 = (x: number) => Math.round(x * 100) / 100

/** 16-bit mono WAV. */
export function wav(seconds: number, at: (t: number, i: number) => number): Blob {
  const n = Math.max(1, Math.round(seconds * RATE))
  const v = new DataView(new ArrayBuffer(44 + n * 2))
  const ascii = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  ascii(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); ascii(8, 'WAVEfmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true)
  v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ascii(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, at(i / RATE, i))) * 32767), true)
  return new Blob([v.buffer], { type: 'audio/wav' })
}

/** A small number from a job's id: what makes one take differ from the next. */
const seedOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 1000

const wordsOf = (t: string) => t.replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/).filter(Boolean)

function voiceFile(text: string, seed: number): SoundFile & { times: { text: string; fromS: number; toS: number }[] } {
  const times: { text: string; fromS: number; toS: number }[] = []
  let at = 0.12
  for (const w of wordsOf(text)) {
    const long = 0.14 + 0.03 * Math.min(9, w.length) + (seed % 5) * 0.006
    times.push({ text: w, fromS: r2(at), toS: r2(at + long) })
    at += long + (/[.,!?;:]$/.test(w) ? 0.32 : 0.05)
  }
  const seconds = r2(at + 0.1)
  const pitch = 105 + (seed % 90)
  const blob = wav(seconds, (t) => {
    const w = times.find((x) => t >= x.fromS && t < x.toS)
    if (!w) return 0
    const env = Math.sin((Math.PI * (t - w.fromS)) / (w.toS - w.fromS))
    const f = pitch * (1 + 0.05 * Math.sin(t * 3))
    return 0.28 * env * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t) + 0.25 * Math.sin(10 * Math.PI * f * t))
  })
  return { blob, mime: 'audio/wav', durationS: seconds, times }
}

function musicFile(seconds: number, seed: number): SoundFile {
  const root = 196 * 2 ** ((seed % 7) / 12)
  const chord = [1, 1.25, 1.5, 2]
  return { durationS: r2(seconds), mime: 'audio/wav', blob: wav(seconds, (t) => {
    const beat = 0.6 + 0.4 * Math.exp(-3 * (t % 0.6))
    return 0.09 * beat * Math.min(1, t * 2, (seconds - t) * 2) * chord.reduce((a, k) => a + Math.sin(2 * Math.PI * root * k * t), 0)
  }) }
}

function effectFile(seconds: number, seed: number, loop: boolean): SoundFile {
  let last = 0
  let x = seed + 1
  return { durationS: r2(seconds), mime: 'audio/wav', blob: wav(seconds, (t) => {
    x = (x * 16807) % 2147483647
    last = 0.86 * last + 0.14 * (x / 1073741823.5 - 1)
    return (loop ? 0.5 : 0.9 * Math.exp((-4 * t) / seconds)) * last * Math.min(1, t * 60)
  }) }
}

const VOICES: readonly (VoiceOption & { kind: 'ready' | 'library' })[] = [
  { id: 'mock-voice-aoife', name: 'Aoife', kind: 'ready', about: 'Warm and unhurried', gender: 'female', age: 'middle aged', accent: 'irish', language: 'en', useCase: 'advertisement' },
  { id: 'mock-voice-conor', name: 'Conor', kind: 'ready', about: 'Low, dry, a smile in it', gender: 'male', age: 'middle aged', accent: 'irish', language: 'en', useCase: 'advertisement' },
  { id: 'mock-voice-nia', name: 'Nia', kind: 'ready', about: 'Bright and quick', gender: 'female', age: 'young', accent: 'british', language: 'en', useCase: 'social media' },
  { id: 'mock-library-bram', name: 'Bram', kind: 'library', ownerId: 'mock-owner-1', about: 'A gravelly storyteller', gender: 'male', age: 'old', accent: 'british', language: 'en', useCase: 'narration' },
  { id: 'mock-library-maeve', name: 'Maeve', kind: 'library', ownerId: 'mock-owner-2', about: 'Soft, close to the microphone', gender: 'female', age: 'young', accent: 'irish', language: 'en', useCase: 'narration' },
]

function voices(input: JobInput): SoundAnswer {
  const q = input.voices ?? { from: 'own' as const }
  if (q.from === 'add') {
    const v = VOICES.find((x) => x.id === q.voiceId)
    return { voices: { items: v ? [{ ...v, kind: 'own', name: q.name ?? v.name }] : [] } }
  }
  const items = VOICES.filter((v) => v.kind === (q.from === 'library' ? 'library' : 'ready'))
    .filter((v) => (!q.gender || v.gender === q.gender) && (!q.accent || v.accent === q.accent) && (!q.age || v.age === q.age))
    .filter((v) => !q.search || `${v.name} ${v.about} ${v.accent}`.toLowerCase().includes(q.search.toLowerCase()))
  return { voices: { items: items.map((v) => ({ ...v })), more: false } }
}

/** A sound's length: read from a WAV's own header, else a guess. */
async function secondsOf(blob: Blob | undefined): Promise<number> {
  if (!blob || blob.size < 44) return 2
  const v = new DataView(await blob.slice(0, 44).arrayBuffer())
  return v.getUint32(0) === 0x52494646 && v.getUint32(28, true) ? (blob.size - 44) / v.getUint32(28, true) : 2
}

/** What the mix would measure, from its levels: the numbers of a mix that came out right, and what really runs over. */
export async function mockMixReport(mix: MixInput, lengthS: number | undefined, input: GetInput): Promise<SoundReport> {
  const ends = await Promise.all(mix.layers.map(async (l) => {
    const whole = await secondsOf(await input(l.asset.sha256).catch(() => undefined))
    return { l, end: l.loopToS ?? l.atS + ((l.outS ?? whole) - (l.inS ?? 0)) / (l.speed ?? 1) }
  }))
  const seconds = r2(lengthS ?? Math.max(0.5, ...ends.map((e) => e.end)))
  const heard = (bus: 'voice' | 'music') => !mix.buses?.[bus]?.muted && mix.layers.some((l) => l.bus === bus)
  const voices = heard('voice') ? ends.filter((e) => e.l.bus === 'voice') : []
  const over = Math.max(0, ...voices.map((e) => e.end - seconds))
  const gap = heard('voice') && heard('music') ? RULES.base.voice - RULES.base.music - mix.musicUnderDb - (mix.buses?.music?.gainDb ?? 0) + (mix.buses?.voice?.gainDb ?? 0) : null
  return {
    seconds, lufs: mix.target.i, truePeak: mix.target.tp - 0.4, voiceOverMusicDb: gap,
    checks: { length: over <= 0.02, loudness: mix.layers.length > 0, peak: true, clear: gap === null || gap >= RULES.clearMinDb },
    speech: voices.map((e) => ({ fromS: r2(e.l.atS), toS: r2(Math.min(e.end, seconds)) })),
    ...(over > 0.02 ? { overS: r2(over) } : {}),
  }
}

export async function mockSound(req: JobRequest, input: GetInput): Promise<{ files: SoundFile[]; answer: SoundAnswer }> {
  const i = req.input
  const seed = seedOf(req.jobId)
  const cueId = i.cueId ?? ''
  switch (req.op) {
    case 'vo': {
      const { times, ...file } = voiceFile(i.performed ?? i.text ?? '', seed)
      return { files: [file], answer: { sound: { cueId, performed: i.performed, wordTimes: times, seed, providerId: `mock-${seed}` } } }
    }
    case 'revoice': {
      const { times, ...file } = voiceFile('the same words in another voice', seed)
      return { files: [file], answer: { sound: { cueId, wordTimes: times, seed } } }
    }
    case 'sfx':
      return { files: [effectFile(i.durationS ?? 2, seed, !!i.loop)], answer: { sound: { cueId, performed: i.prompt, seed } } }
    case 'music':
      return { files: [musicFile(i.durationS ?? 10, seed)], answer: { sound: { cueId, performed: i.prompt, seed } } }
    case 'listen': {
      const said = wordsOf(i.text ?? '')
      const missed = /#mishear/i.test(i.text ?? '') ? said.slice(-1) : []
      return { files: [], answer: { sound: { cueId, check: { ok: !missed.length, missed, added: [] }, heard: said.slice(0, said.length - missed.length).join(' ') } } }
    }
    case 'voices':
      return { files: [], answer: voices(i) }
    case 'audio_mix': {
      const report = await mockMixReport(i.mix!, i.lengthS, input)
      const file = musicFile(report.seconds, seed)
      return { files: [file, { ...file, blob: new Blob([file.blob, new Uint8Array(1)], { type: 'audio/mpeg' }), mime: 'audio/mpeg' }], answer: { mix: { report } } }
    }
    case 'sound_plan': {
      const ad = i.soundPlan
      return { files: [], answer: { soundPlan: {
        casting: [...new Set((ad?.lines ?? []).map((l) => l.who ?? 'Voice-over'))].slice(0, 4).map((who) => ({ who, about: 'Warm and unhurried', direction: 'As if to one person' })),
        cues: [{ kind: 'sfx', text: 'A kettle clicks off', purpose: 'It starts the scene', afterLine: 0, lengthS: 2 },
          // A person's own sounds (features/audio-inputs.clan): each as it is, at the end.
          ...(ad?.files ?? []).filter((f) => f.use === 'track').map((f) => ({ kind: 'sfx' as const, text: f.name, purpose: 'Where you said it plays', afterLine: ad!.lines.length, mediaId: f.id, ...(ad!.shots?.length ? { shotId: ad!.shots.at(-1)!.id } : {}) }))],
        silence: [], music: { use: true, brief: 'A light piano line that leaves room for the voice' },
      } } }
    }
    case 'readings': {
      const t = i.reading?.text ?? ''
      return { files: [], answer: { readings: [{ label: 'Plain', performed: t, why: 'It trusts the words' }, { label: 'Closer', performed: `[softly] ${t}`, why: 'As if to one person' }] } }
    }
    default: {
      const r = i.soundReview
      const music = r?.cues.find((c) => c.kind === 'music')
      const sfx = r?.cues.find((c) => c.kind === 'sfx')
      const fixes = [
        ...(r?.takes ?? []).filter((t) => !t.check.ok).map((t) => ({ cueId: t.cueId, fix: 'Make this line again', why: 'Not every word was said' })),
        ...(music && r && !r.report.checks.clear ? [{ cueId: music.id, fix: 'Bring the music down', why: 'It is close to the voice' }] : []),
        ...(sfx ? [{ cueId: sfx.id, fix: 'Bring it in half a second sooner', why: 'It would lead into the line' }] : []),
      ].slice(0, 5)
      return { files: [], answer: { soundReview: { fixes, verdict: r?.report.checks.clear === false ? 'The music is close to the voice.' : 'The voice is easy to hear.' } } }
    }
  }
}
