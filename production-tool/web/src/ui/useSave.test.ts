import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createSaveStore, merged, saveThrough } from './useSave'

// One save state (features/topbar-declutter.clan): the canvas bar's status and More's "Save now"
// read the same store, and Ctrl/Cmd+S is bound once.

describe('the saved line has one source (live test 2026-11-18)', () => {
  const at = new Date('2026-11-18T06:17:00Z')
  it('the server copy\'s time, from a 5-minute or lock save, or after a reload, says saved', () => {
    expect(merged({ kind: 'idle' }, '2026-11-18T06:22:58Z')).toEqual({ kind: 'saved', at: new Date('2026-11-18T06:22:58Z') })
    expect(merged({ kind: 'saved', at }, '2026-11-18T06:37:58Z')).toEqual({ kind: 'saved', at: new Date('2026-11-18T06:37:58Z') })
  })
  it('a later Save now wins; a running or failed one says so; nothing saved yet is idle', () => {
    expect(merged({ kind: 'saved', at }, '2026-11-18T06:00:00Z')).toEqual({ kind: 'saved', at })
    expect(merged({ kind: 'saving' }, '2026-11-18T06:22:58Z').kind).toBe('saving')
    expect(merged({ kind: 'failed', why: 'x' }, '2026-11-18T06:22:58Z').kind).toBe('failed')
    expect(merged({ kind: 'idle' }, null).kind).toBe('idle')
    expect(merged({ kind: 'idle' }, 'not a date').kind).toBe('idle')
    // A choice waiting (a newer version elsewhere, this browser's changes here): not "saved".
    expect(merged({ kind: 'idle' }, '2026-11-18T06:22:58Z', 'newer there')).toEqual({ kind: 'failed', why: 'newer there' })
    expect(merged({ kind: 'saving' }, '2026-11-18T06:22:58Z', 'newer there').kind).toBe('saving')
  })
})

describe('the save store', () => {
  it('a conflict resolved by saving as a new version clears "not saved" (re-test N-C)', async () => {
    const s = createSaveStore()
    const me = {}
    const conflict = new Error('This project was saved from somewhere else')
    await s.run(me, async () => { throw conflict })
    expect(s.get(me).kind).toBe('failed')
    await saveThrough(me, async () => {}, s)
    expect(s.get(me).kind).toBe('saved')
    await expect(saveThrough(me, async () => { throw conflict }, s)).rejects.toBe(conflict)
    expect(s.get(me).kind).toBe('failed')
  })
  it('saving, then saved', async () => {
    const s = createSaveStore()
    const me = {}
    let seen = ''
    s.subscribe(() => { seen += s.get(me).kind + ' ' })
    const r = await s.run(me, async () => {})
    expect(r.kind).toBe('saved')
    expect(seen.trim()).toBe('saving saved')
  })
  it('a failure keeps its reason', async () => {
    const s = createSaveStore()
    const me = {}
    const r = await s.run(me, async () => { throw new Error('the relay is down') })
    expect(r).toEqual({ kind: 'failed', why: 'the relay is down' })
    expect(s.get(me)).toEqual(r)
  })
  it('one save at a time, and another project starts idle', async () => {
    const s = createSaveStore()
    const me = {}
    let runs = 0
    let done!: () => void
    const first = s.run(me, () => { runs++; return new Promise<void>((r) => { done = r }) })
    expect((await s.run(me, async () => { runs++ })).kind).toBe('saving')
    done()
    await first
    expect(runs).toBe(1)
    expect(s.get({}).kind).toBe('idle')
    expect(s.get({})).toBe(s.get({}))
  })
})

describe('Ctrl+S is bound once', () => {
  const SRC = fileURLToPath(new URL('../', import.meta.url))
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [p] : []
  })
  it("only SaveKeys listens for it, and App mounts it", () => {
    const binders = files(SRC).filter((p) => /key\.toLowerCase\(\) === 's'/.test(readFileSync(p, 'utf8')))
    expect(binders.map((p) => p.slice(SRC.length))).toEqual(['ui/SaveButton.tsx'])
    expect(readFileSync(join(SRC, 'App.tsx'), 'utf8')).toContain('<SaveKeys />')
  })
})

describe('an edit the server does not hold yet (issue #582)', () => {
  it('is Saving…, never an older Saved; a Save now and a failure still say their own', () => {
    expect(merged({ kind: 'idle' }, '2026-12-22T06:22:58Z', null, true)).toEqual({ kind: 'saving', background: true })
    expect(merged({ kind: 'saved', at: new Date('2026-12-22T06:00:00Z') }, null, null, true)).toEqual({ kind: 'saving', background: true })
    expect(merged({ kind: 'saving' }, null, null, true)).toEqual({ kind: 'saving' })
    expect(merged({ kind: 'idle' }, '2026-12-22T06:22:58Z', 'The server did not take the last save: no', true).kind).toBe('failed')
    expect(merged({ kind: 'idle' }, '2026-12-22T06:22:58Z', null, false).kind).toBe('saved')
  })
})
