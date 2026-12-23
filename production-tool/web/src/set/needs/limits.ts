// What a build may take, so it is economical and still gets to the end (features/producer-reads-all.clan). A soft cap is where it
// adapts: smaller parts, no more polishing. A hard cap is where it stops cleanly: what is built is kept and Build carries on.
// What one call may take is the relay's (relay setplan.CAPS); this counts the calls and the money.
import type { SetPlanInput } from '../../contracts/types'
import type { SetAnswer } from '../agent/jobs'
import { worstCost } from './estimate'

export interface Limits { callsSoft: number; callsHard: number; lostSoft: number; lostHard: number; usdHard: number }
export const LIMITS: Limits = {
  callsSoft: 14,   // a large site's six stages and a first fix each: past this, no more polishing
  callsHard: 30,   // twice that: more is a sign it is going round in circles
  lostSoft: 3,     // calls that came back with nothing: the parts are too big for the time there is, so they are halved
  lostHard: 8,     // still nothing: something else is wrong, and each one is paid for
  usdHard: 3,      // USD a build; the soft one is the estimate the person saw
}

/** A call that ran out of time or whose answer was cut off (the relay says `timeout` for both): too much for one call. */
export const tooMuch = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'timeout'
const unreadable = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'internal'

/** A hard cap was reached: the next call was not made. */
export class LimitHit extends Error {
  readonly which: 'calls' | 'lost' | 'usd'
  constructor(which: LimitHit['which']) { super('This reached the most one run may take. What is done is kept: start it again to go on.'); this.name = 'LimitHit'; this.which = which }
}

/** `calls`: those that brought something back. `lost`: those that did not. `estimated`: some of `usd` is the most a call can
 *  have cost, since it never said. */
export interface Spend { calls: number; lost: number; usd: number; estimated: boolean }

export class Budget {
  readonly spend: Spend = { calls: 0, lost: 0, usd: 0, estimated: false }
  /** How far off the list prices the relay's turned out to be (its config may name a dearer model). */
  private dear = 1
  private readonly ask: (input: SetPlanInput) => Promise<SetAnswer>
  readonly limits: Limits
  usdSoft = Infinity
  constructor(ask: (input: SetPlanInput) => Promise<SetAnswer>, limits: Limits = LIMITS) { this.ask = ask; this.limits = limits }

  /** Past a soft cap: no more polishing. */
  get tight(): boolean { return this.spend.calls >= this.limits.callsSoft || this.spend.usd >= this.usdSoft }

  /** One call. Its worst case is held first, so no call can pass the hard cap. An answer nobody could read is asked for once more. */
  async send(input: SetPlanInput, again = false): Promise<SetAnswer> {
    const { spend: s, limits: l } = this
    const list = worstCost(input), worst = list * this.dear
    if (s.calls >= l.callsHard) throw new LimitHit('calls')
    if (s.lost >= l.lostHard) throw new LimitHit('lost')
    if (s.usd + worst > l.usdHard) throw new LimitHit('usd')
    const settle = (usd: number | undefined, guess = false) => {
      s.usd += usd ?? worst
      if (guess || usd === undefined) s.estimated = true
      else this.dear = Math.max(this.dear, usd / list)
    }
    let answer: SetAnswer
    try { answer = await this.ask(input) } catch (e) {
      const { usd, estimated, name } = e as { usd?: number; estimated?: boolean; name?: string }
      const lost = tooMuch(e) || unreadable(e)
      if (lost) s.lost++
      // (a call that was stopped is billed too; one that was refused is not)
      if (lost || name === 'AbortError') settle(usd, estimated)
      else if (usd) settle(usd, estimated)
      if (unreadable(e) && !again) return this.send(input, true)
      throw e
    }
    s.calls++
    settle(answer.usd)
    return answer
  }
}

/** How much goes in one part: smaller after a part that went past a soft cap, half after one that was lost, and a quarter
 *  bigger again after one that came back within the soft caps, never past where it started: a relay that hung up three
 *  times must not leave every later part one line long (limits.test.ts, the replay of the UAT run). */
export class Size {
  now: number
  private readonly least: number
  private readonly most: number
  constructor(now: number, least = 1) { this.now = now; this.least = least; this.most = now }
  over(was: number): void { this.now = Math.max(this.least, Math.min(this.now, was * 0.75)) }
  ok(): void { this.now = Math.min(this.most, this.now * 1.25) }
  lost(was: number): void { this.now = Math.max(this.least, Math.min(this.now, was / 2)) }
  halve(): void { this.lost(this.now) }
}
