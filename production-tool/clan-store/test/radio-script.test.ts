// radioFromScript (features/audio-studio.clan): a script as a radio ad's cues, and the same again after an edit.
import { describe, expect, it } from 'vitest'
import { cuesOf, integrity, LocalPatchBus, outstanding, radioFromScript, soundsOfScript, type CueLike, type Doc, type Patch, type SoundDoc } from '../src/index'
import { id, idMaker, MAYA, sha, store } from './fixtures'

const SCRIPT = id('script', 1)
const RADIO = id('rad', 1)
const SCENE = id('scene', 1)
const owner = { kind: 'radio' as const, id: RADIO }
type D = SoundDoc & Record<string, Record<string, Record<string, unknown>>>

const blocks = (...rows: [string, string][]) => ({ type: 'doc', content: rows.map(([type, text]) => ({ type, content: [{ type: 'text', text }] })) })
const doc = (scene: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  radios: { [RADIO]: { id: RADIO, length_s: 30 } }, scenes: { [SCENE]: { id: SCENE, script_id: SCRIPT, rank: 'a0', ...scene } }, audio_cues: {}, audio_takes: {}, voices: {}, ...extra,
}) as unknown as D

/** The patches applied to a copy, as the bus would. */
function land(d: D, patches: Patch[]): D {
  const x = structuredClone(d) as unknown as Record<string, Record<string, Record<string, unknown>>>
  for (const p of patches) {
    const map = (x[p.entity] ??= {})
    if (p.op === 'create') map[p.id] = { id: p.id, v: 1, field_v: {}, ...structuredClone(p.value as object) }
    else if (p.op === 'delete') delete map[p.id]
    else if (p.value === null) delete map[p.id][p.path!]
    else map[p.id][p.path!] = p.value
  }
  return x as unknown as D
}
let n = 100
const run = (d: D) => radioFromScript(d, SCRIPT, RADIO, { newId: (p) => id(p, n++) })
const cues = (d: D): CueLike[] => cuesOf(d, owner)
/** Give a cue a take of its words now, and pick it. */
function take(d: D, c: CueLike): string {
  const t = id('atk', n++)
  d.audio_takes![t] = { id: t, v: 1, cue_id: c.id, asset: sha(n), duration_s: 2, words: c.text }
  d.audio_cues![c.id].pick = t
  return t
}

const TEXT = ['SFX: a kettle settles', 'MUSIC: slow piano', 'NARRATOR: The first cup of the day.', 'MARA (half asleep): Who drinks tea at five?', 'VO: Harbour Tea.'].join('\n')

describe('soundsOfScript', () => {
  it('reads typed lines with a label', () => {
    expect(soundsOfScript(doc({ text: TEXT }), SCRIPT)).toEqual([
      { kind: 'sfx', text: 'a kettle settles' }, { kind: 'music', text: 'slow piano' }, { kind: 'line', who: 'NARRATOR', text: 'The first cup of the day.' },
      { kind: 'line', who: 'MARA', note: 'half asleep', text: 'Who drinks tea at five?' }, { kind: 'line', text: 'Harbour Tea.' },
    ])
  })
  it('reads screenplay blocks, a mention as its name, and leaves out what is only seen', () => {
    const prose = blocks(['action', 'Rain on a harbour wall.'], ['character', 'MARA (V.O.)'], ['parenthetical', '(dry)'], ['dialogue', 'Five in the morning.'], ['dialogue', 'Again.'],
      ['action', 'SUPER: Harbour Tea\n(SFX: a gull)\nMUSIC: out'], ['transition', 'CUT TO:'])
    prose.content[3].content.push({ type: 'mention', attrs: { id: id('ref', 1), label: 'tomas_front' } } as never)
    const d = doc({ prose }, { refs: { [id('ref', 1)]: { id: id('ref', 1), key: 'tomas' } } })
    expect(soundsOfScript(d, SCRIPT)).toEqual([
      { kind: 'line', who: 'MARA', note: 'dry', text: 'Five in the morning.Tomas' }, { kind: 'line', who: 'MARA', text: 'Again.' }, { kind: 'sfx', text: 'a gull' },
    ])
  })
  it('reads a flat screenplay: a name on its own line, then what it says', () => {
    expect(soundsOfScript(doc({ text: 'Rain.\n\nMARA\n(dry)\nFive in the morning.\n\nThe harbour wakes.' }), SCRIPT)).toEqual([{ kind: 'line', who: 'MARA', note: 'dry', text: 'Five in the morning.' }])
  })
  it('reads planned shots by time, scenes in order, one storyboard only', () => {
    const [S1, S2, B1, B2] = [id('scene', 1), id('scene', 2), id('storyboard', 1), id('storyboard', 2)]
    const shot = (k: number, sb: string, scene: string, rank: string) => ({ id: id('shot', k), storyboard_id: sb, scene_id: scene, rank })
    const beat = (k: number, s: number, at_s: number, kind: string, text: string, more = {}) => ({ id: id('beat', k), shot_id: id('shot', s), rank: 'a0', at_s, kind, text, ...more })
    const list = (xs: { id: string }[]) => Object.fromEntries(xs.map((x) => [x.id, x]))
    const d = {
      scenes: list([{ id: S2, script_id: SCRIPT, rank: 'a0', text: '' } as never, { id: S1, script_id: SCRIPT, rank: 'a1', text: 'VO: Left over.' } as never]),
      shots: list([shot(1, B1, S1, 'a0'), shot(2, B1, S2, 'a1'), shot(3, B2, S1, 'a0')]),
      beats: list([beat(1, 1, 1, 'vo', 'Second.'), beat(2, 1, 0, 'sound', 'AMBIENCE: a harbour'), beat(3, 2, 0, 'line', 'First.', { speaker: 'MARA', parenthetical: 'low' }), beat(4, 2, 1, 'moment', 'She looks up.'), beat(5, 3, 0, 'vo', 'Second.')]),
      links: { [id('link', 1)]: { id: id('link', 1), role: 'drives', from: { kind: 'script', id: SCRIPT }, to: { kind: 'storyboard', id: B1 } } },
    } as unknown as D
    expect(soundsOfScript(d, SCRIPT)).toEqual([
      { kind: 'line', who: 'MARA', note: 'low', text: 'First.' }, { kind: 'line', text: 'Left over.' }, { kind: 'ambience', text: 'a harbour' }, { kind: 'line', text: 'Second.' },
    ])
  })
})

describe('radioFromScript', () => {
  it('makes one cue a sound, in order, music under the rest; again is nothing', () => {
    const d = land(doc({ text: TEXT }), run(doc({ text: TEXT })))
    expect(cues(d).map((c) => [c.kind, c.who, c.text, c.under])).toEqual([
      ['sfx', undefined, 'a kettle settles', undefined], ['music', undefined, 'slow piano', true], ['line', 'NARRATOR', 'The first cup of the day.', undefined],
      ['line', 'MARA', 'Who drinks tea at five?', undefined], ['line', undefined, 'Harbour Tea.', undefined],
    ])
    expect(cues(d).every((c) => c.script_id === SCRIPT)).toBe(true)
    expect(run(d)).toEqual([])
  })

  /** An ad made from TEXT with a take on every cue, then its script edited. */
  const edited = (text: string, before: (d: D) => void = () => undefined) => {
    const d = land(doc({ text: TEXT }), run(doc({ text: TEXT })))
    for (const c of cues(d)) take(d, c)
    before(d)
    d.scenes[SCENE].text = text
    const patches = run(d)
    return { d, patches, after: land(d, patches), was: cues(d) }
  }

  it('an edited line keeps its cue and takes, now out of date, and loses its performed words; the rest are not written', () => {
    const { patches, after, was } = edited(TEXT.replace('first cup', 'very first cup'), (d) => { d.audio_cues![cues(d)[2].id].performed = '[softly] The FIRST cup of the day.' })
    expect(patches).toEqual([
      { op: 'set', entity: 'audio_cues', id: was[2].id, path: 'text', value: 'The very first cup of the day.', base_version: 1 },
      { op: 'set', entity: 'audio_cues', id: was[2].id, path: 'performed', value: null, base_version: 1 },
    ])
    expect(outstanding(after, owner)).toEqual([{ cue_id: was[2].id, why: 'stale' }])
  })
  it('a change of punctuation keeps the performed words and the take', () => {
    const { patches, after } = edited(TEXT.replace('of the day.', 'of the day!'), (d) => { d.audio_cues![cues(d)[2].id].performed = '[softly] The FIRST cup of the day.' })
    expect(patches.map((p) => p.path)).toEqual(['text'])
    expect(outstanding(after, owner)).toEqual([])
  })
  it('a line written again in the same place is the same cue', () => {
    const { patches, was } = edited(TEXT.replace('The first cup of the day.', 'Before anyone else wakes.'))
    expect(patches).toEqual([expect.objectContaining({ op: 'set', id: was[2].id, path: 'text' })])
  })
  it('a new line is one new cue between its neighbours', () => {
    const { patches, after, was } = edited(TEXT.replace('VO: Harbour', 'NARRATOR: Someone does.\nVO: Harbour'))
    expect(patches).toHaveLength(1)
    expect(cues(after).map((c) => c.text).slice(-2)).toEqual(['Someone does.', 'Harbour Tea.'])
    expect(cues(after).filter((c) => was.some((w) => w.id === c.id))).toEqual(was)
  })
  it('a line taken out goes with its takes', () => {
    const { patches, after, was } = edited(TEXT.split('\n').filter((l) => !l.startsWith('MARA')).join('\n'))
    expect(patches.map((p) => [p.op, p.entity])).toEqual([['delete', 'audio_takes'], ['delete', 'audio_cues']])
    expect(cues(after).map((c) => c.id)).toEqual(was.filter((c) => c.who !== 'MARA').map((c) => c.id))
  })
  it('a moved line keeps its cue and is one write', () => {
    const lines = TEXT.split('\n')
    const { patches, after, was } = edited([...lines.slice(0, 2), lines[3], lines[2], lines[4]].join('\n'))
    expect(patches.map((p) => p.path)).toEqual(['order_key'])
    expect(cues(after).map((c) => c.id)).toEqual([was[0], was[1], was[3], was[2], was[4]].map((c) => c.id))
  })
  it('two lines with the same words stay two cues', () => {
    const twice = 'MARA: Again.\nNARRATOR: Once more.\nMARA: Again.'
    const d = land(doc({ text: twice }), run(doc({ text: twice })))
    expect(cues(d)).toHaveLength(3)
    expect(run(d)).toEqual([])
  })
  it('a renamed speaker keeps the voice and the take', () => {
    const { patches, after } = edited(TEXT.replace('MARA', 'CAPTAIN'), (d) => { d.audio_cues![cues(d)[3].id].voice_id = id('vce', 1) })
    expect(patches.map((p) => [p.path, p.value])).toEqual([['who', 'CAPTAIN']])
    expect(cues(after)[3]).toMatchObject({ who: 'CAPTAIN', voice_id: id('vce', 1) })
  })
  it('a line given to another speaker takes that speaker\'s voice, and not the old take', () => {
    const { after, was } = edited(TEXT.replace('MARA', 'NARRATOR'), (d) => {
      d.audio_cues![cues(d)[2].id].voice_id = id('vce', 2)
      d.audio_cues![cues(d)[3].id].voice_id = id('vce', 1)
    })
    expect(cues(after)[3]).toMatchObject({ id: was[3].id, who: 'NARRATOR', voice_id: id('vce', 2) })
    expect(outstanding(after, owner)).toEqual([{ cue_id: was[3].id, why: 'pick' }])
  })
  it('what a person added stays in its place, and a locked cue is never written or taken out', () => {
    const { after, was } = edited(TEXT.replace('NARRATOR: The first cup of the day.\n', '').replace('at five', 'at six'), (d) => {
      const [, , cup, mara] = cues(d)
      const mine = id('cue', 900)
      d.audio_cues![mine] = { id: mine, v: 1, owner, kind: 'pause', text: '', order_key: 'a35' }
      d.audio_cues![cup.id].locked = true
      d.audio_cues![mara.id].locked = true
    })
    expect(cues(after)).toEqual(was)
  })
  it('a new line has the voice its speaker has here, or in a film linked in', () => {
    const V = id('video', 1)
    const film: CueLike = { id: id('cue', 901), v: 1, owner: { kind: 'video', id: V }, kind: 'line', text: 'Morning.', who: 'Mara', order_key: 'a0', at_s: 0, voice_id: id('vce', 3) }
    const d = doc({ text: TEXT }, { audio_cues: { [film.id]: film }, links: { l: { id: 'l', role: 'input', from: { kind: 'video', id: V }, to: { kind: 'radio', id: RADIO } } } })
    expect(cues(land(d, run(d))).map((c) => c.voice_id)).toEqual([undefined, undefined, undefined, id('vce', 3), undefined])
  })

  it('lands through the bus as one step, valid, and undoes', async () => {
    const s = store()
    await s.create({ person: MAYA, title: 'Harbour Tea' })
    const bus = new LocalPatchBus(s)
    const d0 = await bus.apply({ why: { action: 'create radio ad' }, patches: [
      { op: 'create', entity: 'scripts', id: SCRIPT, value: { title: 'Script', target_s: 30 }, base_version: 0 },
      { op: 'create', entity: 'scenes', id: SCENE, value: { script_id: SCRIPT, rank: 'a0', heading: '' }, base_version: 0 },
      { op: 'create', entity: 'radios', id: RADIO, value: { title: 'Radio', length_s: 30, target: 'radio' }, base_version: 0 },
    ] })
    expect(d0.refused).toEqual([])
    await bus.apply({ why: { action: 'write' }, patches: [{ op: 'set', entity: 'scenes', id: SCENE, path: 'text', value: TEXT, base_version: 1 }] }, { checkpoint: true })
    const patches = radioFromScript(bus.doc() as unknown as D, SCRIPT, RADIO, { newId: idMaker(5000) })
    const r = await bus.apply({ why: { action: 'plan radio ad' }, patches })
    expect(r.refused).toEqual([])
    const now = bus.doc() as Doc & { audio_cues: Record<string, unknown> }
    expect(Object.keys(now.audio_cues)).toHaveLength(5)
    expect(integrity(now)).toEqual([])
    expect(radioFromScript(now as unknown as D, SCRIPT, RADIO)).toEqual([])
    expect((await bus.apply(r.inverse!)).applied).toBe(true)
    expect(cuesOf(bus.doc() as unknown as SoundDoc, owner)).toEqual([])
  })
})
