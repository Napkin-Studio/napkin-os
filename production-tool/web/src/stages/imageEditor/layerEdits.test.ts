// The picture's layers in the editor's session (features/delayering.clan, phase 2d): the working layers come from the
// split, or the version's stack; each change is an Edits row with its own undo; Set as type never runs before a person
// confirms the words.
import { describe, expect, it } from 'vitest'
import probeB from '../../../../contracts/examples/delayer-result.probe-b.json'
import job from '../../../../contracts/examples/job.delayer.json'
import { ingestSplit } from '../../layers/model'
import type { DelayerResult, StackLayer } from '../../layers/types'
import { EMPTY, editCount, editLabel, editsForFrame, layersOf as editLayers, undoEdit, undoLast, type EditSession } from './edits'
import {
  alignPatch, applyRows, confirmWords, gestureOp, gesturePatch, keepsLine, layerBelow, layerRow, layersFate, layersLeftBehind, LEFT_BEHIND,
  leftLine, MAX_VARIANTS, panelOrder, pickVariant, reorderPatch, rowLabel, setAsTypePatch, setAsTypeProblem, typeEditFor, withVariant,
  wordsToConfirm, workingLayers,
} from './layerEdits'
import { sendPlan, type Pic } from './compose'
import { drawPlan } from '../../layers/compose'

let n = 0
const ids = (p: string) => `${p}_${String(++n).padStart(26, '0')}`
const split = (read = true) => {
  const result = (read ? job.layers : probeB) as DelayerResult
  const maps = ingestSplit(result, { of: { kind: 'frame', id: 'frame_1' }, jobId: 'job_1', newId: ids })
  return { maps, stackId: Object.keys(maps.layer_stacks)[0] }
}
const withSplit = (): EditSession => {
  const { maps, stackId } = split()
  return { edits: [{ id: 's1', kind: 'split', jobId: 'job_1', max: 12, maps, stackId }], hidden: [] }
}
const byName = (ls: StackLayer[], re: RegExp) => ls.find((l) => re.test(l.name))!

describe('the working layers', () => {
  it('a session with no split and a version with no stack has none: the panel is today\'s', () => {
    expect(workingLayers(EMPTY, {})).toBeUndefined()
    expect(editLayers(EMPTY, 1).map((l) => l.label)).toEqual(['Frame'])
  })
  it('a split row being made counts for nothing yet; once its layers are in, it is one edit and names them', () => {
    const running: EditSession = { edits: [{ id: 's1', kind: 'split', jobId: 'job_1', max: 12 }], hidden: [] }
    expect(editCount(running)).toBe(0)
    expect(editLabel(running.edits[0], running, 'running')).toBe('Split into layers · working')
    const s = withSplit()
    expect(editCount(s)).toBe(1)
    expect(editLabel(s.edits[0], s)).toMatch(/^Split into \d+ layers$/)
    // The split is the picture's layers, not an edit layer.
    expect(editLayers(s, 1).map((l) => l.label)).toEqual(['Frame'])
    expect(editsForFrame(s)[0]).toMatchObject({ op: 'split', params: { job: 'job_1' } })
  })
  it('the split\'s layers are the working layers, front first in the panel, the background last', () => {
    const w = workingLayers(withSplit(), {})!
    expect(w.origin).toBe('split')
    const front = panelOrder(w.layers)
    expect(front.at(-1)!.kind).toBe('background')
    expect(front.at(-1)!.locked).toBe(true)
  })
  it('a version with its own stack: its layers, with the session\'s rows laid on', () => {
    const { maps, stackId } = split()
    const w0 = workingLayers(EMPTY, maps, stackId)!
    expect(w0.origin).toBe('version')
    const top = panelOrder(w0.layers)[0]
    const s = layerRow(EMPTY, { op: 'hide', label: rowLabel('hide', [top]), patch: { [top.id]: { visible: false } } }, 'r1')
    expect(workingLayers(s, maps, stackId)!.layers.find((l) => l.id === top.id)!.visible).toBe(false)
    // The document's stack is never changed by a row.
    expect(maps.stack_layers[top.id].visible).toBe(true)
  })
})

describe('rows and undo', () => {
  it('a gesture is one row, "Moved <name>", and its undo puts the layer back', () => {
    let s = withSplit()
    const w = workingLayers(s, {})!
    const carton = byName(w.layers, /carton/i)
    const patch = gesturePatch(w.layers, [{ id: carton.id, box: { ...carton.box, x: carton.box.x - 100 }, rotation: 0 }])
    expect(gestureOp(w.layers, patch)).toBe('move')
    s = layerRow(s, { op: 'move', label: rowLabel('move', [carton]), patch }, 'r1')
    expect(editLabel(s.edits.at(-1)!, s)).toBe(`Moved ${carton.name}`)
    expect(editCount(s)).toBe(2)
    expect(workingLayers(s, {})!.layers.find((l) => l.id === carton.id)!.box.x).toBeCloseTo(carton.box.x - 100)
    s = undoEdit(s, 'r1')
    expect(workingLayers(s, {})!.layers.find((l) => l.id === carton.id)!.box.x).toBeCloseTo(carton.box.x)
  })
  it('a scale or a turn says so; an unchanged gesture makes no row', () => {
    const s = withSplit()
    const w = workingLayers(s, {})!
    const l = byName(w.layers, /carton/i)
    expect(gestureOp(w.layers, gesturePatch(w.layers, [{ id: l.id, box: { ...l.box, w: l.box.w * 2, h: l.box.h * 2 }, rotation: 0 }]))).toBe('scale')
    expect(gestureOp(w.layers, gesturePatch(w.layers, [{ id: l.id, box: l.box, rotation: 30 }]))).toBe('rotate')
    expect(layerRow(s, { op: 'move', label: 'x', patch: gesturePatch(w.layers, [{ id: l.id, box: l.box, rotation: 0 }]) }, 'r')).toBe(s)
  })
  it('a run of nudges is one row; another gesture starts a new one', () => {
    let s = withSplit()
    const l = byName(workingLayers(s, {})!.layers, /carton/i)
    for (let i = 1; i <= 3; i++) s = layerRow(s, { op: 'move', label: 'Moved', patch: { [l.id]: { box: { ...l.box, x: l.box.x + i } } }, run: 'nudge-1' }, `n${i}`)
    expect(s.edits.filter((e) => e.kind === 'layer')).toHaveLength(1)
    expect(workingLayers(s, {})!.layers.find((x) => x.id === l.id)!.box.x).toBeCloseTo(l.box.x + 3)
    s = layerRow(s, { op: 'hide', label: 'Hid', patch: { [l.id]: { visible: false } } }, 'h')
    expect(s.edits.filter((e) => e.kind === 'layer')).toHaveLength(2)
  })
  it('hide, lock, rename and reorder are rows; ⌘Z takes the last one back', () => {
    let s = withSplit()
    const w = workingLayers(s, {})!
    const front = panelOrder(w.layers)
    const [a] = front
    s = layerRow(s, { op: 'rename', label: rowLabel('rename', [a]), patch: { [a.id]: { name: 'Hero carton' } } }, 'r1')
    s = layerRow(s, { op: 'lock', label: 'Locked', patch: { [a.id]: { locked: true } } }, 'r2')
    // Reorder: the front layer to second place.
    s = layerRow(s, { op: 'reorder', label: 'Reordered', patch: reorderPatch(workingLayers(s, {})!.layers, a.id, 1) }, 'r3')
    const after = panelOrder(workingLayers(s, {})!.layers)
    expect(after[1].id).toBe(a.id)
    expect(after[1].name).toBe('Hero carton')
    expect(after[1].locked).toBe(true)
    s = undoLast(s).session
    expect(panelOrder(workingLayers(s, {})!.layers)[0].id).toBe(a.id)
  })
  it('undoing the split takes every change to its layers with it', () => {
    let s = withSplit()
    const l = workingLayers(s, {})!.layers[1]
    s = layerRow(s, { op: 'hide', label: 'Hid', patch: { [l.id]: { visible: false } } }, 'r1')
    s = undoEdit(s, 's1')
    expect(s.edits).toEqual([])
    expect(workingLayers(s, {})).toBeUndefined()
  })
  it('a merge adds its layer and takes the two away; deleting is a row too', () => {
    let s = withSplit()
    const w = workingLayers(s, {})!
    const top = panelOrder(w.layers)[0]
    const below = layerBelow(w.layers, top.id)!
    const merged: StackLayer = { ...below, id: 'layer_merged', name: `${below.name} and ${top.name}`, asset: 'sha256:' + 'f'.repeat(64), source: { op: 'merge' } }
    s = layerRow(s, { op: 'merge', label: 'Merged', patch: { [top.id]: { gone: true }, [below.id]: { gone: true } }, add: [merged] }, 'm')
    const after = workingLayers(s, {})!.layers
    expect(after.some((l) => l.id === top.id || l.id === below.id)).toBe(false)
    expect(after.find((l) => l.id === 'layer_merged')!.rank).toBe(below.rank)
    expect(after).toHaveLength(w.layers.length - 1)
  })
  it('align lines the picked layers up on the first one\'s edge, never a locked one', () => {
    const w = workingLayers(withSplit(), {})!
    const [a, b] = panelOrder(w.layers)
    const p = alignPatch(w.layers, [a.id, b.id], 'left')
    const x = Math.min(a.box.x, b.box.x)
    for (const v of Object.values(p)) expect(v.box!.x).toBeCloseTo(x)
    const bg = w.layers.find((l) => l.kind === 'background')!
    expect(alignPatch(w.layers, [a.id, bg.id], 'left')).toEqual({})
  })
})

describe('variants (Regenerate this layer)', () => {
  it('new pixels become the active variant, the old kept to flip back, at most 8', () => {
    const l = workingLayers(withSplit(), {})!.layers[1]
    let cur = { ...l, ...withVariant(l, 'sha256:' + '1'.repeat(64), 'job_2') }
    expect(cur.variants).toHaveLength(2)
    expect(cur.active_variant).toBe(1)
    expect(cur.variants![0].asset).toBe(l.asset)
    const back = pickVariant(cur, 0)!
    expect(back).toEqual({ asset: l.asset, active_variant: 0 })
    for (let i = 2; i < 12; i++) cur = { ...cur, ...withVariant(cur, 'sha256:' + String(i % 10).repeat(64)) }
    expect(cur.variants!.length).toBe(MAX_VARIANTS)
    expect(cur.active_variant).toBe(MAX_VARIANTS - 1)
  })
  it('a layer job that landed gives its layer the pixels, kept as a variant; undone, the old pixels are back', () => {
    let s = withSplit()
    const l = workingLayers(s, {})!.layers[1]
    s = { ...s, edits: [...s.edits, { id: 'j1', kind: 'layerjob', job: 'regenerate', layerId: l.id, words: 'in red', jobId: 'job_9', made: 'sha256:' + '9'.repeat(64) }] }
    expect(applyRows([l], s.edits)[0].asset).toBe('sha256:' + '9'.repeat(64))
    expect(editLabel(s.edits.at(-1)!, s)).toBe(`Regenerate ${l.name}: "in red"`)
    s = undoEdit(s, 'j1')
    expect(workingLayers(s, {})!.layers[1].asset).toBe(l.asset)
  })
})

describe('Set as type needs a person to confirm the words', () => {
  const text = () => workingLayers(withSplit(), {})!.layers.find((l) => l.kind === 'text')!
  it('shows the words the read step read, unconfirmed, and refuses to set them', () => {
    const l = text()
    expect(wordsToConfirm(l)).toMatchObject({ confirmed: false })
    expect(setAsTypeProblem(l)).toBe('Check the words against the crop and confirm them first.')
    expect(() => setAsTypePatch(l)).toThrow(/confirm/)
  })
  it('a layer the read did not word offers its name to check, still unconfirmed', () => {
    const { maps, stackId } = split(false)
    const plain = workingLayers(EMPTY, maps, stackId)!.layers.find((l) => l.kind !== 'text' && l.kind !== 'background')!
    expect(wordsToConfirm(plain)).toEqual({ words: plain.name, by: 'model', confirmed: false })
    expect(setAsTypeProblem(plain)).toBe('Only a text layer can be set as type.')
  })
  it('once confirmed (or corrected) by a person, the raster hides and the words are set at its box', () => {
    const l = text()
    const ok = { ...l, ...confirmWords(l, 'Oat milk that tastes of oats.\nGrown in Cork.') }
    expect(ok.text).toMatchObject({ read_by: 'person', confirmed: true, words: 'Oat milk that tastes of oats.\nGrown in Cork.' })
    expect(setAsTypeProblem(ok)).toBeUndefined()
    expect(setAsTypePatch(ok)).toMatchObject({ visible: false, text: { as_type: true, confirmed: true } })
    const t = typeEditFor(ok, { w: 1080, h: 1350 })
    expect(t.text).toBe('Oat milk that tastes of oats. Grown in Cork.')
    expect(t.x).toBeCloseTo(l.box.x / 1080)
    expect(t.y).toBeCloseTo(l.box.y / 1350)
  })
  it('the Apply line says what it keeps', () => {
    expect(keepsLine(3, 9)).toBe('Apply as v3 · keeps 9 layers')
  })
})

// UAT 2026-12-07: a picture split into 13 layers, changed with Make N changes and applied, came back as v3 with the edits in
// its picture and v2's layers as its stack ("Apply as v4 · keeps 13 layers"). The layers go with the new version only when
// the picture saved is the layers alone; a pixel change over them leaves them behind, said with Split again.
describe('what Apply does with the layers', () => {
  const frame: Pic = { sha: `sha256:${'a'.repeat(64)}`, w: 1080, h: 1350 }
  const filled: Pic = { sha: `sha256:${'f'.repeat(64)}`, w: 1080, h: 1350 }
  const stroke = { t: 'brush' as const, mode: 'add' as const, r: 0.03, soft: 0.2, pts: [{ x: 0.5, y: 0.5 }] }
  const applied = (s: EditSession) => {
    const w = workingLayers(s, {})!
    const p = sendPlan(s, frame, (e) => (e.kind === 'fill' || e.kind === 'whole' ? filled : undefined), 'apply', { steps: drawPlan(w.stack, w.layers, frame) }).plan
    return { w, p }
  }
  it('layer rows only (a move, a hide): the layers are the new version\'s own stack', () => {
    const base = withSplit()
    const l = workingLayers(base, {})!.layers.at(-1)!
    const moved = layerRow(base, { op: 'move', label: 'Moved it', patch: { [l.id]: { box: { ...l.box, x: l.box.x + 10 } } } }, 'r1')
    const hidden = layerRow(moved, { op: 'hide', label: 'Hid it', patch: { [l.id]: { visible: false } } }, 'r2')
    const { w, p } = applied(hidden)
    expect(layersFate(p, w)).toBe('keep')
    expect(keepsLine(3, w.layers.length)).toBe(`Apply as v3 · keeps ${w.layers.length} layers`)
  })
  it('a region edit (a fill, a plan\'s step) over them: the layers stay behind, never said as kept', () => {
    const base = withSplit()
    const s: EditSession = { ...base, edits: [...base.edits, { id: 'm1', kind: 'mask', name: 'Mask 1', ops: [stroke] },
      { id: 'f1', kind: 'fill', maskId: 'm1', jobId: 'job_2', words: 'oat stalk', ops: [stroke], keepOutside: true }] } as EditSession
    const { w, p } = applied(s)
    expect(layersFate(p, w)).toBe('left')
    expect(leftLine(3)).toBe('Apply as v3 · the layers stay behind: your edits change the picture over them')
    expect(leftLine(3)).not.toMatch(/keeps/)
  })
  it('text or a crop over them leaves them behind too; Change whole picture replaces them', () => {
    const base = withSplit()
    const text = applied({ ...base, edits: [...base.edits, { id: 't1', kind: 'text', text: 'Hi', x: 0.1, y: 0.1, size: 0.05 }] })
    expect(layersFate(text.p, text.w)).toBe('left')
    const crop = applied({ ...base, edits: [...base.edits, { id: 'c1', kind: 'crop', x: 0, y: 0, w: 540, h: 675 }] } as EditSession)
    expect(layersFate(crop.p, crop.w)).toBe('left')
    const whole = applied({ ...base, edits: [...base.edits, { id: 'w1', kind: 'whole', jobId: 'job_3', words: 'at night' }] } as EditSession)
    expect(layersFate(whole.p, whole.w)).toBe('left')
  })
  it('no layers: nothing to say', () => {
    expect(layersFate(undefined, undefined)).toBeUndefined()
  })
  it('a version made from a layered one with no stack of its own says its layers were left behind', () => {
    const frames = {
      v2: { kind: 'edited', stack_id: 'stack_1' },
      v3: { kind: 'edited', parent_id: 'v2' },
      v4: { kind: 'edited', parent_id: 'v2', stack_id: 'stack_2' },
      v5: { kind: 'edited', parent_id: 'v3' },
      g: { kind: 'generated', parent_id: 'v2' },
    }
    expect(layersLeftBehind({ frames }, 'v3')).toBe(true)
    expect(layersLeftBehind({ frames }, 'v4')).toBe(false) // it kept them
    expect(layersLeftBehind({ frames }, 'v5')).toBe(false) // its parent had none
    expect(layersLeftBehind({ frames }, 'g')).toBe(false)
    expect(layersLeftBehind({ frames }, undefined)).toBe(false)
    expect(LEFT_BEHIND).toBe('Layers were left behind because the picture changed')
  })
})
