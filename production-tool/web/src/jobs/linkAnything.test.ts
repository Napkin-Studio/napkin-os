// Anything visual can feed anything (features/pt-link-anything.clan): what a job carries once a Film, a render, a note or
// a document is linked. A linked Film offers its shots' chosen frames to Claude as optional pictures, after everything the
// person asked for and never past 14; a linked ad render goes as its film's frames, never as its mp4; the send tray's
// "Claude may add pictures" off offers none; a note or a document linked into one shot reaches that shot only.

import { describe, expect, it, vi } from 'vitest'
import type { Id, Link, ProductionDocument } from '../contracts/types'
import { loadJson } from '../test/schemas'
import { filmFrames, scopeOf } from '../model/scope'
import { linkedRows } from '../stages/trayScope'
import { offeredPictures } from '../ui/historyItems'
import { withContext } from './context'
import { linkedTexts } from './linkedText'
import { promptRefs } from './prompt'
import { mayOfferPictures, offeredFrames, refsFor, REQUEST_REFS_MAX } from './select'

vi.mock('./assets', () => ({ assetRef: async (_relay: unknown, sha: string) => ({ sha256: sha, url: `https://cdn.test/${sha}`, mime: 'image/png' }) }))
const relay = {} as never

const ex = loadJson<ProductionDocument>('examples/document.ad.json')
const SB = 'storyboard_01K7A000000000000000000012'
const S15 = 'shot_01K7A000000000000000000015'
const S16 = 'shot_01K7A000000000000000000016'
const SKETCH = 'sketch_01K7A000000000000000000021'
const FILM = 'video_01K7A0000000000000000000H1'
const sha = (n: number) => `sha256:${n.toString(16).padStart(64, 'f')}`

/** A second Film, "Harbour", with its own shot list of `n` shots, each with a chosen frame (and shot 2 with an older one). */
function withFilm(n = 3, base = ex): ProductionDocument {
  const d = structuredClone(base)
  const sb = 'storyboard_01K7A0000000000000000000H2'
  d.videos[FILM] = { ...structuredClone(Object.values(d.videos)[0]), id: FILM, title: 'Harbour' }
  d.storyboards[sb] = { id: sb, v: 1, field_v: {}, title: 'Harbour', ratio: '16:9', target_s: 15, implicit: true, video_id: FILM }
  for (let i = 0; i < n; i++) {
    const shot = `shot_01K7A0000000000000000H${String(i).padStart(3, '0')}`
    const frame = `frame_01K7A000000000000000H${String(i).padStart(3, '0')}`
    d.frames[frame] = { id: frame, v: 1, field_v: {}, shot_id: shot, version: 1, kind: 'mock', asset: sha(i + 1), crew: 'wren' } as ProductionDocument['frames'][string]
    d.assets[sha(i + 1)] = { sha256: sha(i + 1), kind: 'image', mime: 'image/png', origin: 'generated', locations: [] } as unknown as ProductionDocument['assets'][string]
    d.shots[shot] = { id: shot, v: 1, field_v: {}, storyboard_id: sb, rank: `a${String(i).padStart(3, '0')}`, kind: 'shot', duration_s: 3, camera: { size: 'wide' }, status: 'locked', pick: { current: frame, alternates: [] } } as ProductionDocument['shots'][string]
  }
  return d
}

const link = (d: ProductionDocument, from: Link['from'], to: Link['to'], role: string): Id => {
  const id = `link_01K7A0000000000000000${String(Object.keys(d.links).length).padStart(5, '0')}`
  d.links[id] = { id, v: 1, field_v: {}, from, to, role } as Link
  return id
}

describe('a linked Film offers its shots\' chosen frames', () => {
  it('the Film\'s scope item carries its chosen frames in shot order; a shot with none adds none', () => {
    const d = withFilm(3)
    link(d, { kind: 'video', id: FILM }, { kind: 'storyboard', id: SB }, 'input')
    const it = scopeOf(d, SB).find((x) => x.kind === 'video' && x.id === FILM)!
    expect(it).toMatchObject({ via: 'link', role: 'input', label: 'Film · Harbour' })
    expect(it.frames!.map((f) => [f.n, f.asset])).toEqual([[1, sha(1)], [2, sha(2)], [3, sha(3)]])
    const shot = Object.values(d.shots).find((s) => s.storyboard_id !== SB && s.rank === 'a001')!
    delete shot.pick
    expect(filmFrames(d, FILM).map((f) => f.n)).toEqual([1, 3])
  })

  it('a shot job sends what it asks for first, then the Film\'s frames as optional composition pictures', async () => {
    const d = withFilm(3)
    link(d, { kind: 'video', id: FILM }, { kind: 'storyboard', id: SB }, 'input')
    const refs = await refsFor(relay, d, d.shots[S15], '', { offer: true })
    const optional = refs.filter((r) => r.optional)
    const firstOptional = refs.findIndex((r) => r.optional)
    expect(refs.slice(firstOptional).every((r) => r.optional)).toBe(true)
    expect(optional.filter((r) => r.role === 'composition').map((r) => [r.label, r.asset.sha256, r.kind])).toEqual([
      ['Film · Harbour · shot 1', sha(1), 'generated'], ['Film · Harbour · shot 2', sha(2), 'generated'], ['Film · Harbour · shot 3', sha(3), 'generated'],
    ])
    // Switched off (or a Change this frame, which offers nothing): only what the shot asks for.
    expect((await refsFor(relay, d, d.shots[S15], '', { offer: false })).some((r) => r.optional)).toBe(false)
  })

  it('never past 14, and never in place of what the person asked for', async () => {
    const d = withFilm(20)
    link(d, { kind: 'video', id: FILM }, { kind: 'storyboard', id: SB }, 'input')
    const asked = (await refsFor(relay, d, d.shots[S15], '', { offer: false }))
    const refs = await refsFor(relay, d, d.shots[S15], '', { offer: true })
    expect(refs.length).toBe(REQUEST_REFS_MAX)
    expect(refs.slice(0, asked.length).map((r) => r.id)).toEqual(asked.map((r) => r.id))
    expect(refs.filter((r) => r.label?.startsWith('Film · Harbour')).map((r) => r.label?.split(' · ')[2])[0]).toBe('shot 1')
  })

  it('a Film linked into the Script reaches the storyboard\'s shots through the drive', async () => {
    const d = withFilm(2)
    const script = Object.values(d.links).find((l) => l.role === 'drives' && l.to.id === SB)!.from.id
    link(d, { kind: 'video', id: FILM }, { kind: 'script', id: script }, 'input')
    expect(offeredFrames(d, scopeOf(d, SB)).map((o) => o.frame.n)).toEqual([1, 2])
    expect((await refsFor(relay, d, d.shots[S16], '', { offer: true })).filter((r) => r.label?.startsWith('Film')).length).toBe(2)
  })
})

describe('a node job (a sketch area, a picture, a plan)', () => {
  it('a linked Film\'s frames go optional after the named references; switched off, none', async () => {
    const d = withFilm(2)
    link(d, { kind: 'video', id: FILM }, { kind: 'sketch', id: SKETCH }, 'input')
    const refs = await promptRefs(relay, d, SKETCH)
    const named = refs.filter((r) => !r.optional)
    expect(named.length).toBeGreaterThan(0) // the sketch's linked lighting reference
    expect(refs.slice(named.length).map((r) => [r.label, r.optional])).toEqual([['Film · Harbour · shot 1', true], ['Film · Harbour · shot 2', true]])
    expect((await promptRefs(relay, d, SKETCH, '', { offer: false })).some((r) => r.optional)).toBe(false)
  })

  it('a linked ad render goes as its film\'s frames, never as its mp4', async () => {
    const d = withFilm(2)
    const render = Object.values(d.renders)[0]
    render.video_id = FILM
    d.assets[render.asset] = { sha256: render.asset, kind: 'video', mime: 'video/mp4', origin: 'generated', locations: [] } as unknown as ProductionDocument['assets'][string]
    link(d, { kind: 'render', id: render.id }, { kind: 'sketch', id: SKETCH }, 'input')
    const refs = await promptRefs(relay, d, SKETCH)
    expect(refs.some((r) => r.asset.sha256 === render.asset)).toBe(false)
    expect(refs.filter((r) => r.optional).map((r) => r.asset.sha256)).toEqual([sha(1), sha(2)])
  })

  it('only pictures go: a frame whose asset is a video is never offered', () => {
    const d = withFilm(2)
    d.assets[sha(2)] = { ...d.assets[sha(2)], kind: 'video', mime: 'video/mp4' } as ProductionDocument['assets'][string]
    link(d, { kind: 'video', id: FILM }, { kind: 'sketch', id: SKETCH }, 'input')
    expect(offeredFrames(d, scopeOf(d, SKETCH)).map((o) => o.frame.asset)).toEqual([sha(1)])
  })

  it('the send tray says what a linked Film offers, and that the switch is off when it is', () => {
    const d = withFilm(2)
    link(d, { kind: 'video', id: FILM }, { kind: 'sketch', id: SKETCH }, 'input')
    const row = (offer: boolean) => linkedRows(d, SKETCH, [], [], offer).find((r) => r.item.kind === 'video')!
    expect(row(true)).toMatchObject({ label: 'Film · Harbour · input (linked)', goes: 'offers 2 frames: Claude adds the ones it needs' })
    expect(row(false)).toMatchObject({ off: 'Claude may add pictures is off' })
    expect(mayOfferPictures({})).toBe(true)
    expect(mayOfferPictures({ mayAddPictures: false })).toBe(false)
  })
})

describe('a note or a document linked into one shot reaches that shot only', () => {
  const base = () => {
    const d = structuredClone(ex)
    d.texts = { text_01K7A0000000000000000000T1: { id: 'text_01K7A0000000000000000000T1', v: 1, field_v: {}, node: 'el_t1', words: 'Low sun, long shadows.' } } as ProductionDocument['texts']
    link(d, { kind: 'text', id: 'text_01K7A0000000000000000000T1' }, { kind: 'shot', id: S15 }, 'note')
    link(d, { kind: 'document', id: 'doc_01K7A000000000000000000008' }, { kind: 'shot', id: S15 }, 'context')
    return d
  }

  it('the note is in that shot\'s frame and clip words, and in no other shot\'s', () => {
    const d = base()
    const words = (shot: string, op: 'frame' | 'clip') => linkedTexts(d, { kind: 'shot', id: shot }, op).map((t) => t.words)
    expect(words(S15, 'frame')).toContain('Low sun, long shadows.')
    expect(words(S15, 'clip')).toContain('Low sun, long shadows.')
    expect(words(S16, 'frame')).not.toContain('Low sun, long shadows.')
    expect(words(S16, 'clip')).not.toContain('Low sun, long shadows.')
  })

  it('the document\'s excerpt is that shot\'s frame background, and no other shot\'s', () => {
    const d = base()
    const ctx = (shot: string) => (withContext(d, 'frame', { kind: 'shot', id: shot }, {}).input.context ?? []).filter((c) => c.kind === 'document').map((c) => c.text)
    expect(ctx(S15).join(' ')).toMatch(/Logo clear space/)
    expect(ctx(S16).join(' ')).not.toMatch(/Logo clear space/)
  })
})

describe('History: which offered pictures Claude added, why, and how many it left out', () => {
  it('reads the job\'s director block: the optional refs it was given and its additions', () => {
    const job = {
      director: {
        model: 'm', promptVersion: 'director.v19', rationale: '', output: { added: [{ name: 'in_3', why: 'the harbour light the shot needs' }] },
        input: { refs: [
          { tag: 'in_1', role: 'character' }, { tag: 'in_2', role: 'composition', label: 'Film · Harbour · shot 1', optional: true },
          { tag: 'in_3', role: 'composition', label: 'Film · Harbour · shot 2', optional: true }, { tag: 'in_4', role: 'composition', label: 'Film · Harbour · shot 3', optional: true },
        ] },
      },
    }
    expect(offeredPictures(job as never)).toEqual({ added: [{ tag: 'in_3', label: 'Film · Harbour · shot 2', why: 'the harbour light the shot needs' }], offered: 3, left: 2 })
    expect(offeredPictures({ director: { ...job.director, output: {}, input: { refs: [{ tag: 'in_1', role: 'character' }] } } } as never)).toBeUndefined()
    expect(offeredPictures({ director: { ...job.director, output: {} } } as never)).toMatchObject({ added: [], offered: 3, left: 3 })
  })
})
