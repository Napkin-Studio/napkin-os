// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The guided tours' host: the Help pill, the automatic offers, and the tour itself (features/guided-tours.clan).
// The shell (App.tsx) and Production (Root.tsx) mount it once. TourView is the pure half, rendered by the tests;
// TourHost adds the state, the server's memory of what was seen, the keyboard and the frame probe.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { autoStart } from './auto'
import { STILLS, TOURS } from './content'
import { IDLE, step as stepMachine, stepOf, viewOf, wrapFocus, type Action, type Mark, type TourState, type Tours } from './machine'
import { EndCard, HelpMenu, HelpPill, IntroCard, Picker, Toast, WelcomeCard } from './Menus'
import { Overlay, type Live } from './Overlay'
import type { Size } from './place'
import { probe } from './probe'
import { higher, serverSeenStore } from './seen'
import type { Rect, Seen, SeenStore, Still, TourHostProps, TourId } from './types'
import { W } from './words'
import { useViewport } from './viewport'
import './tour.css'

/** Test seams: other tours and pictures than the shipped ones. */
export interface HostExtras { content?: Tours; stills?: Readonly<Record<string, Still>>; viewport?: Size }

export interface Handlers {
  onHelp(): void
  onQuick(): void
  onPro(): void
  onPick(n: number): void
  onNext(): void
  onBack(): void
  onSkip(): void
  onCloseEnd(): void
  onClosePicker(): void
}

export interface ViewProps {
  here: TourId
  tours: readonly TourId[]
  content: Tours
  stills: Readonly<Record<string, Still>>
  /** The server says tours are on for this person. */
  on: boolean
  state: TourState
  /** Ids of the finished chapters of the tour in view. */
  done: readonly string[]
  live: Live
  viewport: Size
  h: Handlers
}

/** What shows, for a state. Nothing at all while tours are off. */
export function TourView({ here, tours, content, stills, on, state, done, live, viewport, h }: ViewProps) {
  if (!on || !tours.includes(here)) return null
  const tour = state.tour ? content[state.tour] : null
  const st = stepOf(state, content)
  const view = viewOf(state, content)
  const showPill = state.mode === 'idle' || state.mode === 'menu' || state.mode === 'toast' || !!st?.help
  return (
    <>
      {showPill && <HelpPill onClick={h.onHelp} expanded={state.mode === 'menu'} popup={here === 'welcome' ? 'dialog' : 'menu'} />}
      {state.mode === 'menu' && tour && <HelpMenu tour={tour} onQuick={h.onQuick} onPro={h.onPro} />}
      {state.mode === 'intro' && tour && <IntroCard tour={tour} onQuick={h.onQuick} onPro={h.onPro} onSkip={h.onSkip} />}
      {view && st?.card && <WelcomeCard label={view.label} title={st.title} text={st.text} onNext={h.onNext} onSkip={h.onSkip} />}
      {view && st && !st.card && (
        <Overlay view={view} live={st.target ? live : null} still={st.still ? stills[st.still] : undefined} stillKey={st.still}
          viewport={viewport} onNext={h.onNext} onBack={h.onBack} onSkip={h.onSkip} />
      )}
      {state.mode === 'end' && tour && <EndCard tour={tour} onPro={h.onPro} onClose={h.onCloseEnd} />}
      {state.mode === 'picker' && tour && <Picker tour={tour} done={done} onPick={h.onPick} onClose={h.onClosePicker} />}
      {state.mode === 'toast' && <Toast text={state.tour === 'welcome' ? W.toastWelcome : W.toastQuick} />}
    </>
  )
}

const isOpen = (s: TourState) => s.mode === 'intro' || s.mode === 'menu' || s.mode === 'run' || s.mode === 'end' || s.mode === 'picker'
const FOCUSABLE = 'button:not([disabled]):not([tabindex="-1"])'

let defaultStore: SeenStore | null = null
const theServer = () => (defaultStore ??= serverSeenStore())

export function TourHost({ here, mayStart, tours, store, onEvent, content = TOURS, stills = STILLS, viewport }: TourHostProps & HostExtras) {
  const st = useMemo(() => store ?? theServer(), [store])
  const [seen, setSeen] = useState<Seen | null>(null)
  const [state, setState] = useState<TourState>(IDLE)
  const stateRef = useRef<TourState>(IDLE)
  const hereRef = useRef(here)
  const eventRef = useRef(onEvent)
  useEffect(() => { hereRef.current = here; eventRef.current = onEvent })
  const vp = useViewport()
  const view = viewport ?? vp

  // What this person has seen: read once. A failure or a 404 is on:false, and the host shows nothing.
  useEffect(() => {
    let live = true
    void st.read().then(s => { if (live) setSeen(s) }, () => { if (live) setSeen({ on: false, existing: true, seen: {} }) })
    return () => { live = false }
  }, [st])

  // Where focus was when a tour opened, taken at the click (before the pill it was on leaves the page).
  const was = useRef<Element | null>(null)
  const wasOpen = useRef(false)

  const remember = useCallback((m: Mark) => {
    void st.mark(m.key, m.state)
    setSeen(s => (s ? { ...s, seen: { ...s.seen, [m.key]: higher(s.seen[m.key], m.state) } } : s))
  }, [st])

  // A tour belongs to the screen it began on: when the screen changes, it is gone (it never navigates anything).
  const current = (): TourState => (stateRef.current.tour && stateRef.current.tour !== hereRef.current ? IDLE : stateRef.current)
  const dispatch = useCallback((a: Action) => {
    const before = current()
    const r = stepMachine(before, a, content)
    if (!isOpen(before) && isOpen(r.state)) was.current = document.activeElement
    stateRef.current = r.state
    setState(r.state)
    if (r.mark) remember(r.mark)
    if (before.tour && a.t !== 'toastGone') {
      const where = before.mode === 'run' ? `${before.tour}${before.chapter >= 0 ? ` pro ${content[before.tour].pro[before.chapter]?.id}` : ''} step ${before.i + 1}` : `${before.tour} ${before.mode}`
      eventRef.current?.(`${where} ${a.t}`)
    } else if ('tour' in a && a.tour) eventRef.current?.(`${a.tour} ${a.t}`)
    else if (a.t === 'welcome') eventRef.current?.('welcome start')
  }, [content, remember])

  const cur = state.tour && state.tour !== here ? IDLE : state

  // Offers by themselves: the welcome on the desk, a tool's intro the first time. The offer is remembered at once,
  // so a reload never shows it twice. Once per key in this page's life.
  const offered = useRef(new Set<string>())
  useEffect(() => {
    if (!seen?.on || !tours.includes(here) || current().mode !== 'idle') return
    const what = autoStart(here, seen.seen, seen.existing, mayStart)
    if (!what || offered.current.has(here)) return
    offered.current.add(here)
    // The offer is an external fact (what the server says) turned into the screen: the one place state is set from an effect.
    /* eslint-disable react-hooks/set-state-in-effect */
    if (what === 'welcome') { dispatch({ t: 'welcome' }); remember({ key: 'welcome', state: 'offered' }) }
    else if (here !== 'welcome') { dispatch({ t: 'intro', tour: here }); remember({ key: `quick:${here}`, state: 'offered' }) }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [seen, here, mayStart, tours, dispatch, remember])

  // Where the current step's element is: asked of the page, or of the frame.
  const step = stepOf(cur, content)
  const stepKey = cur.mode === 'run' && step ? `${cur.tour}:${cur.chapter}:${cur.i}` : ''
  const target = step && !step.card ? step.target : undefined
  const [found, setFound] = useState<{ key: string; rect: Rect | null }>({ key: '', rect: null })
  useEffect(() => {
    if (!stepKey || !target) return
    const off = probe.watch(target, rect => setFound({ key: stepKey, rect }))
    return () => { off(); probe.stop() }
  }, [stepKey, target])
  const live: Live = !target ? null : found.key === stepKey ? found.rect : 'pending'

  // Focus: back to where it was when the tour closes; into the card or bubble when one opens.
  const open = isOpen(cur)
  useEffect(() => {
    if (!open && wasOpen.current) {
      // The Help pill is not on screen during a step, so a focus that was on it goes to its new self.
      const prev = was.current as HTMLElement | null
      const el = prev?.isConnected ? prev : prev?.closest?.('.tour-help') ? document.querySelector<HTMLElement>('.tour-help') : null
      was.current = null
      if (el && el.isConnected && typeof el.focus === 'function') el.focus({ preventScroll: true })
    }
    wasOpen.current = open
  }, [open])
  useEffect(() => {
    if (cur.mode === 'intro' || cur.mode === 'end' || cur.mode === 'picker' || (cur.mode === 'run' && step?.card)) {
      document.querySelector<HTMLElement>('.tour-veil [data-tour-focus]')?.focus({ preventScroll: true })
    }
  }, [cur.mode, step?.card])

  // The keyboard, in the capture phase while a tour is open: Escape closes (the picker, then the end card, then the
  // tour, intro or menu: one at a time), arrows step, Tab stays inside. Nothing reaches the page or the frame.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      const s = current()
      const stop = () => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation() }
      if (e.key === 'Escape') { stop(); dispatch({ t: 'esc' }) }
      else if (s.mode === 'run' && e.key === 'ArrowRight') { stop(); dispatch({ t: 'next' }) }
      else if (s.mode === 'run' && e.key === 'ArrowLeft') { stop(); dispatch({ t: 'back' }) }
      else if (e.key === 'Tab' && s.mode !== 'menu') {
        const root = document.querySelector('[data-tour-root], .tour-veil')
        const list = Array.from(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        if (!list.length) return
        stop()
        list[wrapFocus(list.length, list.indexOf(document.activeElement as HTMLElement), e.shiftKey)]?.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, dispatch])

  // The menu closes when a click lands outside it.
  useEffect(() => {
    if (cur.mode !== 'menu') return
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.('.tour-menu, .tour-help')) dispatch({ t: 'skip' })
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [cur.mode, dispatch])

  // The toast goes by itself.
  useEffect(() => {
    if (cur.mode !== 'toast') return
    const t = setTimeout(() => dispatch({ t: 'toastGone' }), 7000)
    return () => clearTimeout(t)
  }, [cur.mode, dispatch])

  const h: Handlers = useMemo(() => ({
    onHelp: () => { if (here === 'welcome') dispatch({ t: 'welcome' }); else dispatch({ t: 'menu', tour: here }) },
    onQuick: () => dispatch({ t: 'quick' }),
    onPro: () => dispatch({ t: 'pro' }),
    onPick: (n: number) => dispatch({ t: 'pick', n }),
    onNext: () => dispatch({ t: 'next' }),
    onBack: () => dispatch({ t: 'back' }),
    onSkip: () => dispatch({ t: 'skip' }),
    onCloseEnd: () => dispatch({ t: 'closeEnd' }),
    onClosePicker: () => dispatch({ t: 'closePicker' }),
  }), [here, dispatch])

  const done = cur.tour && cur.tour !== 'welcome'
    ? content[cur.tour].pro.filter(c => seen?.seen[`pro:${cur.tour}:${c.id}`] === 'done').map(c => c.id)
    : []
  return <TourView here={here} tours={tours} content={content} stills={stills} on={!!seen?.on} state={cur} done={done} live={live} viewport={view} h={h} />
}

export default TourHost
