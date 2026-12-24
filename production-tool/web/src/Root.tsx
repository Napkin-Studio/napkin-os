// What shows: signed out, or the open project (features/project-home.clan). The tool has no Home of its own (the
// studio's library lists the projects): with none open once start-up is done, a blank one starts (owner 2026-11-18:
// Production opens on the blank canvas and asks nothing). Each project gets its own services (document, UI, runner),
// and the App is keyed by the project, so nothing on screen carries over from another one.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { TourHost } from '@napkin/app/tour'
import { App } from './App'
import { DogfoodGate } from './dogfood/Dogfood'
import { RouterContext, ServicesContext, ShellContext } from './app/context'
import { routeProject, type Router } from './app/route'
import type { Shell } from './projects/shell'
import { LookProvider } from './ui/shell/look'
import { PlaceBar } from './ui/shell/ShellBar'
import { NO_ACCESS, signInHref, type Access, type AccessStore } from './relay/access'

export function Root({ shell, access, router }: { shell: Shell; access: AccessStore; router: Router }) {
  const state = useSyncExternalStore(shell.subscribe, shell.get)
  const app = useSyncExternalStore(shell.deps.app.subscribe, shell.deps.app.get)
  const why = useSyncExternalStore(access.subscribe, access.get)
  const { relay } = shell.deps
  const route = useSyncExternalStore(router.subscribe, router.get)
  // Reduce motion (ui-behaviour 6.6): the account menu's switch stills every loader and animation.
  useEffect(() => {
    if (app.motion === 'still') document.documentElement.dataset.motion = 'still'
    else delete document.documentElement.dataset.motion
  }, [app.motion])
  // A project's route belongs to it being open: with none open, or in another project, it goes (the open project's
  // App writes its own; app/useProjectRoute).
  const open = state.view === 'project' ? state.session?.id : undefined
  useEffect(() => {
    const of = routeProject(route)
    if (of && of !== open && !state.busy) router.replace({ kind: 'none' })
  }, [route, open, state.busy, router])
  const signedOut = relay.kind === 'http' && (why !== 'ok' || !app.me)
  // None open after start-up (a project moved to the Trash, one that could not open): a blank one starts. Once per
  // drop: `starting` holds until it is open, and a failure waits for Try again, so it can never loop.
  const starting = useRef(false)
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    if (signedOut || !state.started || state.session || state.busy || state.pending || failed || starting.current) return
    starting.current = true
    shell.newProject().then(() => { starting.current = false }, (e) => {
      starting.current = false
      setFailed(e instanceof Error ? e.message : String(e))
    })
  }, [signedOut, state.started, state.session, state.busy, state.pending, failed, shell])
  const tourOn = !signedOut && state.view === 'project' && !!state.session
  const modal = useModalOpen()
  let body
  if (signedOut) body = <NoAccess why={why === 'ok' ? 'signed_out' : why} />
  else if (state.view === 'project' && state.session) {
    body = (
      <ServicesContext.Provider value={state.session.services} key={state.session.id}>
        <App initialCanvas={state.session.initialCanvas} />
      </ServicesContext.Provider>
    )
  } else body = <Opening busy={state.busy} failed={failed} onRetry={() => setFailed(null)} />
  return (
    <ShellContext.Provider value={shell}>
      <RouterContext.Provider value={router}>
        {/* The agency's look, from who is signed in (features/production-new-ui.clan). */}
        <LookProvider me={app.me}>
          {body}
          {/* The beta's notice, once signed in (features/production-tool-dogfood.clan). */}
          <DogfoodGate shell={shell} />
          {/* Guided tours (features/guided-tours.clan): only once a project is open, so the first call to /api/me/tours is
              not a new visitor's first request; no tool frame here, every target is in the page. */}
          {tourOn && <TourHost here="prod" tours={['prod']} mayStart={!state.busy && !state.pending && !modal} />}
        </LookProvider>
      </RouterContext.Provider>
    </ShellContext.Provider>
  )
}

/** Whether a modal dialog (the beta notice, a sheet, the data-sharing card) is on screen: the tour waits behind it. */
function useModalOpen(): boolean {
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const look = () => setOpen(document.querySelector('[aria-modal="true"]') !== null)
    look()
    const watch = new MutationObserver(look)
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal'] })
    return () => watch.disconnect()
  }, [])
  return open
}

/** No project open yet: the page is opening one (start-up, or a blank film after one left), or could not. */
function Opening({ busy, failed, onRetry }: { busy: string | null; failed: string | null; onRetry: () => void }) {
  return (
    <div className="access-view" data-access="opening">
      <PlaceBar />
      <main className="access-main">
        {failed ? (
          <section className="access-card" role="alert">
            <span className="lbl">Production</span>
            <h1>Could not start a film</h1>
            <p>{failed}</p>
            <button type="button" className="btn-rect primary" onClick={onRetry}>Try again</button>
          </section>
        ) : <p className="faint" role="status" aria-busy="true">{busy ?? 'Opening…'}</p>}
      </main>
    </div>
  )
}

/** Why this person cannot use the tool now (relay/access.ts; UI spec 3.15), under the shell bar of the new UI.
 *  The tool has no sign-in of its own: Napkin Studio's signs you in and comes back to this same page
 *  (features/os-sign-in.clan). */
function NoAccess({ why }: { why: Exclude<Access, 'ok'> }) {
  const words = NO_ACCESS[why]
  return (
    <div className="access-view" data-access={why}>
      <PlaceBar />
      <main className="access-main">
        <section className="access-card" role="status">
          <span className="lbl">Production</span>
          <h1>{words.title}</h1>
          {words.body && <p>{words.body}</p>}
          {why === 'signed_out' && <a className="btn-rect primary" href={signInHref(location)}>Sign in</a>}
        </section>
      </main>
    </div>
  )
}
