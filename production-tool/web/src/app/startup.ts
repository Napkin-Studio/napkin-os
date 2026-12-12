// What the page does once it knows who is signed in: open the project the link names (or a blank one), then tidy blank
// drafts.
// It runs after the first render (UAT 2026-11-23: opening Production sat on "Opening Napkin Studio…" for about 15 s,
// because the render waited for every round trip below: the library, the .clan and its pictures). The tidy-up runs last,
// so it never holds the opening, and it leaves the project that was just opened alone.

import type { Shell } from '../projects/shell'
import type { Router } from './route'
import { openRouteProject } from './routeOpen'

/** The page was opened to start a film (`?new=1`: the shell's "+" on a client's Production row, UAT acceptance A40).
 *  Read once and taken off the address, so a reload or Back never makes a second film. */
export function takeNewFilm(loc: Pick<Location, 'search' | 'pathname' | 'hash'> = window.location, replace: (url: string) => void = (u) => window.history.replaceState(window.history.state, '', u)): boolean {
  const q = new URLSearchParams(loc.search)
  if (q.get('new') !== '1') return false
  q.delete('new')
  const rest = q.toString()
  replace(loc.pathname + (rest ? `?${rest}` : '') + loc.hash)
  return true
}

export async function startUp(shell: Pick<Shell, 'pruneDrafts' | 'newProject' | 'markStarted'>, router: Router, open: typeof openRouteProject = (s, r) => openRouteProject(s as Shell, r), newFilm: () => boolean = () => takeNewFilm()): Promise<void> {
  // A link or a reload that names a film opens that film. Otherwise (asked for a new film by the shell's "+" for a
  // client, or no film named) a blank film starts, for the page's ?client= when it has one: Production opens on the
  // blank canvas and asks nothing (owner 2026-11-18). The tool has no list of its own; the studio's library is it.
  const opened = !newFilm() && await open(shell as Shell, router).catch((e) => {
    console.error('could not open the linked project', e)
    return false
  })
  if (!opened) {
    await shell.newProject().catch((e) => console.error('could not start a new film', e))
  }
  // Blank films nothing was added to are not kept (owner 2026-11-18): those an earlier visit left go. Never the open one.
  await shell.pruneDrafts().catch((e) => console.warn('could not tidy blank films', e))
  // From now on a page left with no film open starts a blank one (Root); one that could not start here offers Try again.
  shell.markStarted()
}
