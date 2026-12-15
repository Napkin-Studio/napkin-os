import { describe, expect, it, vi } from 'vitest'
import { startUp, takeNewFilm } from './startup'

const fakeShell = (order: string[]) => ({
  pruneDrafts: vi.fn(async () => { order.push('prune') }),
  newProject: vi.fn(async () => { order.push('new') }),
  markStarted: vi.fn(() => { order.push('started') }),
})

describe('start up after the first render (Tidewell UAT: ~15 s on "Opening Napkin Studio…")', () => {
  it('opens the linked film first, then tidies the drafts; a blank film when none opens (no Home)', async () => {
    const order: string[] = []
    const shell = fakeShell(order)
    await startUp(shell as never, {} as never, async () => { order.push('open'); return true }, () => false)
    expect(order).toEqual(['open', 'prune', 'started'])
    order.length = 0
    await startUp(shell as never, {} as never, async () => { order.push('open'); return false }, () => false)
    expect(order).toEqual(['open', 'new', 'prune', 'started'])
    // A link that throws is a link that did not open: still a blank film.
    order.length = 0
    await startUp(shell as never, {} as never, async () => { order.push('open'); throw new Error('gone') }, () => false)
    expect(order).toEqual(['open', 'new', 'prune', 'started'])
  })

  it('a blank film that cannot start still ends start-up (Root then offers Try again), and starts only one', async () => {
    const order: string[] = []
    const shell = fakeShell(order)
    shell.newProject.mockImplementationOnce(async () => { throw new Error('offline') })
    await startUp(shell as never, {} as never, async () => false, () => false)
    expect(shell.newProject).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['prune', 'started'])
  })
})

describe('the shell\'s "+" on a client\'s Production row starts a film (UAT acceptance A40: it did nothing)', () => {
  it('?new=1 starts one film, before the tidy-up, and opens no link', async () => {
    const order: string[] = []
    const shell = fakeShell(order)
    await startUp(shell as never, {} as never, async () => { order.push('open'); return true }, () => true)
    expect(order).toEqual(['new', 'prune', 'started'])
  })

  it('is read once: ?new=1 leaves the address and the client stays, so a reload makes no second film', () => {
    const went: string[] = []
    expect(takeNewFilm({ pathname: '/production/', search: '?client=cli_e8711bc5&new=1', hash: '' }, (u) => went.push(u))).toBe(true)
    expect(went).toEqual(['/production/?client=cli_e8711bc5'])
    expect(takeNewFilm({ pathname: '/production/', search: '?client=cli_e8711bc5', hash: '' }, (u) => went.push(u))).toBe(false)
    expect(went).toHaveLength(1)
  })
})
