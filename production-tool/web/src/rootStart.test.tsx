// @vitest-environment happy-dom
// No Home (features/pt-cleanup.clan): with no project open once start-up is done, Root starts a blank one, once per
// drop, never in a loop; one that cannot start waits for Try again; signed out shows Sign in and starts nothing.

import { act } from 'react'
import { createRoot, type Root as ReactRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Router } from './app/route'
import { SnapshotStore } from './doc/store'
import { initialAppUi, type AppUi } from './doc/ui'
import type { Shell, ShellState } from './projects/shell'
import { AccessStore } from './relay/access'
import { libraryHref } from './ui/shell/bar'
import { Root } from './Root'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: ReactRoot | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

const ME = { participantId: 'p', handle: 'maya', team: 'napkin', workspace: 'w', tenant: { id: 'w', agency: 'napkin' }, allow: null, quotas: null, projects: 0 }

function fakeShell(kind: 'http' | 'mock', signedIn: boolean, newProject: () => Promise<unknown>) {
  let state: ShellState = { view: 'home', session: null, busy: null, notice: null, started: false, pending: 0 }
  const subs = new Set<() => void>()
  const app = new SnapshotStore<AppUi>({ ...initialAppUi(), ...(signedIn ? { me: ME as never } : {}) }, null)
  const shell = {
    get: () => state,
    subscribe: (fn: () => void) => { subs.add(fn); return () => subs.delete(fn) },
    set(p: Partial<ShellState>) { state = { ...state, ...p }; for (const fn of subs) fn() },
    newProject: vi.fn(newProject),
    deps: { app, relay: { kind }, remoteConfig: null },
  }
  return shell
}

async function mount(shell: ReturnType<typeof fakeShell>, access = new AccessStore()) {
  const router = new Router({ base: '/', history: { replaceState() {}, pushState() {}, back() {} } as never, location: { pathname: '/', search: '' }, win: { addEventListener() {} } })
  const el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
  await act(async () => root!.render(<Root shell={shell as unknown as Shell} access={access} router={router} />))
  return el
}

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

describe('no project open: a blank one starts (no Home)', () => {
  it('waits for start-up, then starts one blank film, once', async () => {
    // Still under way (it resolves once the film is open, and Root then shows it).
    const shell = fakeShell('mock', true, () => new Promise(() => {}))
    const el = await mount(shell)
    expect(shell.newProject).not.toHaveBeenCalled() // start-up may still open the film a link names
    expect(el.querySelector('[data-access="opening"]')).toBeTruthy()
    await act(async () => shell.set({ started: true }))
    await settle()
    expect(shell.newProject).toHaveBeenCalledTimes(1)
    // The renders between its steps (busy on, busy off) start no second one.
    await act(async () => shell.set({ busy: 'Starting a new project…' }))
    await act(async () => shell.set({ busy: null }))
    await settle()
    expect(shell.newProject).toHaveBeenCalledTimes(1)
  })

  it('never between two steps of an action under way (pending), only once the shell is idle', async () => {
    const shell = fakeShell('mock', true, () => new Promise(() => {}))
    await mount(shell)
    await act(async () => shell.set({ started: true, pending: 1 }))
    await settle()
    expect(shell.newProject).not.toHaveBeenCalled()
    await act(async () => shell.set({ pending: 0 }))
    await settle()
    expect(shell.newProject).toHaveBeenCalledTimes(1)
  })

  it('one that cannot start says so and waits for Try again: no loop', async () => {
    const shell = fakeShell('mock', true, async () => { throw new Error('offline') })
    const el = await mount(shell)
    await act(async () => shell.set({ started: true }))
    await settle()
    await act(async () => shell.set({ busy: null }))
    await settle()
    expect(shell.newProject).toHaveBeenCalledTimes(1)
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('offline')
    await act(async () => (el.querySelector('[role="alert"] button') as HTMLButtonElement).click())
    await settle()
    expect(shell.newProject).toHaveBeenCalledTimes(2)
  })

  it('signed out shows Sign in and starts nothing', async () => {
    const shell = fakeShell('http', false, async () => {})
    const el = await mount(shell)
    await act(async () => shell.set({ started: true }))
    await settle()
    expect(shell.newProject).not.toHaveBeenCalled()
    expect(el.querySelector('[data-access="signed_out"]')).toBeTruthy()
    expect(el.textContent).toContain('Sign in')
  })
})

describe('All projects is the studio\'s library', () => {
  it('the client\'s Production list when the film has a client, else the studio; none when the tool runs on its own', () => {
    expect(libraryHref('cli_0a1b2c3d', '/production/')).toBe('/#tool-cli_0a1b2c3d-prod')
    expect(libraryHref(undefined, '/production/')).toBe('/')
    expect(libraryHref('not a client', '/production/')).toBe('/')
    expect(libraryHref('cli_0a1b2c3d', '/')).toBeNull()
  })
})
