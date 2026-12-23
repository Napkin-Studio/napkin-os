// Undo and Redo for anything a person did to the document, any time (doc/undo.ts): the bordered
// pair in an editor's bar and the canvas's zoom pill, and Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z (or Ctrl+Y),
// registered once by UndoKeys. The shortcuts leave typing alone, and the canvas, which keeps its own
// undo ([data-own-canvas], ui/undoKeys.ts).

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useDoc, useServices, useUi } from '../app/context'
import { redo, stepWords, undo, undoLabels } from '../doc/undo'
import { keepsItsOwnUndo } from './undoKeys'
import { canvasTakesUndo } from './undoOrder'
import { MenuItem } from './Float'

// The last undo note, shared by every pair on screen (the pill and an editor's bar say the same).
let note: string | null = null
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | null = null
function say(n: string | null) {
  note = n
  for (const l of listeners) l()
  if (timer) clearTimeout(timer)
  if (n) timer = setTimeout(() => say(null), 4000)
}
const subscribe = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l) }

function useRun() {
  const { doc } = useServices()
  return useCallback(async (way: 'undo' | 'redo') => {
    const r = await (way === 'undo' ? undo(doc) : redo(doc))
    if (!r) return
    // A step someone changed since is skipped with the spec's notice (LocalUndo).
    if (!r.done) {
      if (r.notice) say(r.notice)
    } else say(`${way === 'undo' ? 'Undid' : 'Redid'}${r.label ? `: ${stepWords(r.label)}` : ''}${r.notice ? ` · ${r.notice}` : ''}`)
  }, [doc])
}

/** The keyboard: mounted once, by App. */
export function UndoKeys() {
  const run = useRun()
  const ref = useRef(run)
  useEffect(() => { ref.current = run }, [run])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || keepsItsOwnUndo(e.target)) return
      const k = e.key.toLowerCase()
      if (k === 'z' || k === 'y') {
        e.preventDefault()
        const way = k === 'y' || e.shiftKey ? 'redo' : 'undo'
        // The canvas was touched last (a pen stroke): its step goes first (UAT round 4 S3-3).
        if (canvasTakesUndo(way)) return
        void ref.current(way)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return null
}

/** The pair of buttons; `bare` sits inside another pill (the canvas's zoom pill). */
export function UndoButtons({ bare = false }: { bare?: boolean }) {
  const { doc } = useServices()
  // Read again on every document or UI change: a write or an undo moves the steps.
  useDoc()
  useUi()
  const { undo: last, redo: next } = undoLabels(doc)
  const run = useRun()
  const said = useSyncExternalStore(subscribe, () => note)
  const buttons = (
    <>
      <button type="button" disabled={!last} onClick={() => void run('undo')}
        aria-label={last ? `Undo: ${stepWords(last)}` : 'Nothing to undo'} title={last ? `Undo: ${stepWords(last)} (Ctrl+Z)` : 'Nothing to undo'}>↶</button>
      <button type="button" disabled={!next} onClick={() => void run('redo')}
        aria-label={next ? `Redo: ${stepWords(next)}` : 'Nothing to redo'} title={next ? `Redo: ${stepWords(next)} (Shift+Ctrl+Z)` : 'Nothing to redo'}>↷</button>
      {said && <span className="undonote" role="status">{said}</span>}
    </>
  )
  if (bare) return buttons
  return <span className="pt-pair undobtns" role="group" aria-label="Undo and redo">{buttons}</span>
}

/** Undo and Redo as More's rows, where the bar has no room for the pair (tight, on a fine pointer). */
export function UndoMenuItems({ close }: { close: () => void }) {
  const { doc } = useServices()
  useDoc()
  useUi()
  const { undo: last, redo: next } = undoLabels(doc)
  const run = useRun()
  return (
    <>
      <MenuItem icon="↶" hint="Ctrl+Z" disabled={!last} onSelect={() => { close(); void run('undo') }}>{last ? `Undo: ${stepWords(last)}` : 'Nothing to undo'}</MenuItem>
      <MenuItem icon="↷" hint="Shift+Ctrl+Z" disabled={!next} onSelect={() => { close(); void run('redo') }}>{next ? `Redo: ${stepWords(next)}` : 'Nothing to redo'}</MenuItem>
    </>
  )
}
