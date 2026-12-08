// @vitest-environment happy-dom
// Baseline C5 (round 2): the conflict box says WHO saved the newer version and when, as napkin-web's 409 now
// carries it (save.rs `refused`: `by.name`, `saved_at`), and "Save this as a new version" saves with the reason
// `conflict`, so the host keeps the version it replaces whatever its 10-minute rule says.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { ServicesContext, ShellContext } from '../app/context'
import type { ProductionDocument } from '../contracts/types'
import { ProjectServer, SaveConflict } from '../projects/server'
import { ServerCopy } from '../projects/serverCopy'
import { memoryStorage } from '../projects/storage'
import { SaveConflictBox } from './SaveConflict'
import { whenOf } from './conflictWhen'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('who saved the newer version', () => {
  it('the 409 names them, and the refusal carries it', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('/session')) return json(200, { tenant: 't1' })
      return json(409, {
        error: { code: 'conflict', message: 'This project was saved from somewhere else since you opened it.' },
        latest: 'sha256:theirs', by: { id: 'keith@wk', name: 'Keith' }, saved_at: '2026-12-08T10:42:00Z',
      })
    })
    const server = new ProjectServer({ host: '/api', signedIn: () => true, fetchFn: fetchFn as unknown as typeof fetch })
    const err = await server.save('doc-1', new Uint8Array([1]), { reason: 'conflict', ifMatch: 'e0' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SaveConflict)
    expect((err as SaveConflict).by).toBe('Keith')
    expect((err as SaveConflict).at).toBe('2026-12-08T10:42:00Z')
    expect((err as SaveConflict).latest).toBe('theirs')
    const sent = fetchFn.mock.calls.find((c) => String(c[0]).endsWith('/save')) as unknown as [string, { headers: Record<string, string> }]
    expect(sent[1].headers['X-Clan-Reason']).toBe('conflict')
  })

  it('the box says their name; without one it says what it always said', async () => {
    const at = new Date()
    at.setHours(10, 42, 0, 0)
    for (const [by, words] of [['Keith', 'Not saved: Keith saved this project at'], [undefined, 'saved from another browser or tab']] as const) {
      const server = {
        signedIn: true,
        save: vi.fn(async () => { throw new SaveConflict('This project was saved from somewhere else since you opened it.', 'sha256:theirs', by, at.toISOString()) }),
        version: vi.fn(async () => null),
      }
      const copy = new ServerCopy({
        id: 'p1', server: server as never, index: { get: () => ({ id: 'p1', name: 'Ad' }), setServer: vi.fn(async () => {}) } as never, storage: memoryStorage(),
        doc: () => ({ assets: {} }) as unknown as ProductionDocument, upload: async () => undefined,
        base: { mark: { etag: 'e0', savedAt: '2026-11-23T12:00:00Z' }, unsaved: true },
      })
      ;(copy as unknown as { base: unknown }).base = { etag: 'e0', savedAt: '2026-11-23T12:00:00Z' }
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      await act(async () => {
        root.render(
          <ShellContext.Provider value={{} as never}>
            <ServicesContext.Provider value={{ serverCopy: copy, clan: null } as never}><SaveConflictBox /></ServicesContext.Provider>
          </ShellContext.Provider>,
        )
      })
      await act(async () => { await copy.post(new Uint8Array([1, 2, 3]), { reason: 'interval' }).catch(() => {}) })
      expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain(words)
      root.unmount()
    }
  })

  it('the time reads as today\'s, or with its day', () => {
    const now = new Date('2026-12-08T15:00:00')
    expect(whenOf('2026-12-08T10:42:00', now)).toMatch(/^ at /)
    expect(whenOf('2026-12-03T10:42:00', now)).toMatch(/^ on /)
    expect(whenOf(undefined, now)).toBe('')
    expect(whenOf('not a time', now)).toBe('')
  })
})
