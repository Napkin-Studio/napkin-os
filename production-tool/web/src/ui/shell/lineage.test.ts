// Production's Made from and Made into (features/os-bar-portals.clan): the film's library document, opened for a
// token as the shell opens any, and the host's two answers on it. No new route.
import { describe, expect, it } from 'vitest'
import { readLineage } from './lineage'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function os(routes: Record<string, () => Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    const hit = routes[url]
    return hit ? hit() : json(404, { error: 'no' })
  }
  return { calls, fetcher }
}

describe("the film's lineage", () => {
  it('opens the film for a token, then asks the host where it came from and what was made from it', async () => {
    const { calls, fetcher } = os({
      '/api/session': () => json(200, { tenant: 'ten-1' }),
      '/api/t/ten-1/d/doc-1': () => json(200, { token: 'tok', sandbox_origin: null }),
      'http://napkin.test/s/tok/upstream': () => json(200, { document_id: 'doc-1', carried: null, upstream: [
        { document_id: 't1', direct: true, in_store: true, title: 'Copperell Refill · Territories', app_id: 'ie.napkin.territories', path: 'ie-napkin-territories-1', locked: true, status: 'current' },
        { document_id: 'b1', direct: false, in_store: true, title: 'Copperell Refill · Brief', app_id: 'ie.napkin.brief-maker', path: 'ie-napkin-brief-maker-1', status: 'current' },
        { document_id: 'gone', direct: false, in_store: false, status: 'unknown' },
      ] }),
      'http://napkin.test/s/tok/related': () => json(200, { document_id: 'doc-1', upstream: [], downstream: [
        { document_id: 'd1', title: 'Refill deck', app_id: 'ie.napkin.deck-maker', path: 'ie-napkin-deck-maker-1', how: 'made_into' },
      ] }),
    })
    const got = await readLineage('doc-1', { fetcher, origin: 'http://napkin.test' })
    expect(got?.source).toMatchObject({ title: 'Copperell Refill · Territories', path: 'ie-napkin-territories-1', appId: 'ie.napkin.territories', changed: false, locked: true })
    expect(got?.madeInto).toEqual([{ id: 'd1', title: 'Refill deck', path: 'ie-napkin-deck-maker-1', appId: 'ie.napkin.deck-maker', noun: null }])
    // Where each document upstream opens (features/pt-upstream-node-open.clan): a spun-off node holds its parent's manifest
    // id, which the OS cannot open; the host's /upstream names the library path for every one it holds.
    expect(got?.paths).toEqual({ t1: 'ie-napkin-territories-1', b1: 'ie-napkin-brief-maker-1' })
    // The token is the authority on /s/: no cookie goes there; the session and the open go with the page's.
    for (const c of calls.filter((c) => c.url.includes('/s/tok/'))) expect(c.init?.credentials).toBeUndefined()
    for (const c of calls.filter((c) => c.url.startsWith('/api/'))) expect(c.init?.credentials).toBe('same-origin')
    expect(calls.every((c) => (c.init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('reaches /s/ on the sandbox origin when Napkin names one, as the shell does', async () => {
    const { calls, fetcher } = os({
      '/api/session': () => json(200, { tenant: 't' }),
      '/api/t/t/d/doc-1': () => json(200, { token: 'k', sandbox_origin: 'https://sandbox.test' }),
      'https://sandbox.test/s/k/upstream': () => json(200, { upstream: [] }),
      'https://sandbox.test/s/k/related': () => json(200, { upstream: [], downstream: [] }),
    })
    expect(await readLineage('doc-1', { fetcher, origin: 'http://napkin.test' })).toEqual({ source: null, linked: [], madeInto: [], paths: {} })
    expect(calls.map((c) => c.url)).toContain('https://sandbox.test/s/k/related')
  })

  it('says nothing where Napkin cannot: signed out, not in the library, or no shell at all', async () => {
    expect(await readLineage('doc-1', { ...os({ '/api/session': () => json(401, { signin: true }) }) })).toBeNull()
    expect(await readLineage('doc-1', { ...os({ '/api/session': () => json(200, { tenant: 't' }) }) })).toBeNull()
    expect(await readLineage('doc-1', { fetcher: async () => { throw new TypeError('no server') } })).toBeNull()
  })

  it('one answer missing leaves the other standing', async () => {
    const { fetcher } = os({
      '/api/session': () => json(200, { tenant: 't' }),
      '/api/t/t/d/doc-1': () => json(200, { token: 'k' }),
      'http://n/s/k/related': () => json(200, { upstream: [], downstream: [{ document_id: 'd1', how: 'made_into', title: 'Deck' }] }),
    })
    const got = await readLineage('doc-1', { fetcher, origin: 'http://n' })
    expect(got?.source).toBeNull()
    expect(got?.madeInto.map((m) => m.title)).toEqual(['Deck'])
  })
})
