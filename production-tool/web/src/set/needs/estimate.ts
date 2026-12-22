// About what a build costs and how long it takes, said before it starts (features/producer-reads-all.clan). The one place
// outside Decisions that names money (noPrices.test.ts): the owner asked for the cost of a full build to be shown first.
// It is worked out from what would be sent, at the relay's list prices (relay agent_cost.py), and rounded up. A source read
// before is free, so a second run costs less than this says.
import type { SetPlanInput } from '../../contracts/types'
import type { SetEntity } from '../model'
import type { LimitHit, Limits, Spend } from './limits'
import { inOrder } from './list'
import type { Source } from './sources'
import { PART_CHARS, PICTURES_A_READ } from './sources'

/** USD per million tokens in and out: the Set agent's model, and the cards' (relay agent_cost.DEFAULT_PRICES). */
const BIG = [4, 20] as const, SMALL = [2, 10] as const
const PICTURE = 2200     // tokens of a 1,536 px drawing
const usd = ([i, o]: readonly [number, number], tin: number, tout: number) => (tin * i + tout * o) / 1e6
export interface Estimate { usd: number; minutes: number; calls: number }

/** Reading: every source once, and one call to put it together. */
export function readEstimate(sources: readonly Source[]): Estimate {
  let cost = 0, calls = 0, pictures = 0
  for (const s of sources) {
    if (s.state === 'not_read') continue
    if (s.pdf) { cost += usd(BIG, 1500 + 3000 * Math.max(1, parseInt(s.size ?? '1', 10) || 1), 2500); calls++ }
    else if (s.text) { const n = Math.ceil(s.text.length / PART_CHARS); cost += usd(SMALL, 1500 * n + s.text.length / 3.5, Math.min(2500 * n, 400 + s.text.length / 9)); calls += n }
    else if (s.kind === 'drawing') { const n = s.pictures?.[0]?.sitePlan ? 2 : 1; cost += n * usd(BIG, 1500 + (n > 1 ? 3 : 5) * PICTURE, 2600); calls += n }
    else pictures++
  }
  const looks = Math.ceil(pictures / PICTURES_A_READ)
  cost += looks * usd(SMALL, 1500 + PICTURES_A_READ * 1100, 1200) + usd(BIG, 7000, 2200)
  calls += looks + 1
  return { usd: cost, calls, minutes: (Math.ceil((calls - 1) / 4) * 30 + 25) / 60 }
}

/** Building: a call for each load of lines still to do, a round to put things right for two in three, and the last check.
 *  Before the list is made its length is a guess from what there is to read. */
export function buildEstimate(set: Pick<SetEntity, 'items'> & Partial<Pick<SetEntity, 'requirements'>>, open?: number, sources = 0): Estimate {
  const lines = open ?? (set.requirements ? inOrder(set.requirements).filter((r) => r.type === 'need').length : Math.min(60, 12 + sources * 4))
  if (!lines) return { usd: 0, minutes: 0, calls: 0 }
  const first = Math.max(Math.min(5, lines), Math.ceil(lines / 11)), fixes = Math.ceil(first * 0.66)
  const plan = 60 * (Object.keys(set.items).length + lines / 2)
  // the kit and the rules of the prompt are read from the cache after the first call
  const kit = 900
  return { usd: first * usd(BIG, kit + plan + 1200 + 2 * PICTURE, 2400) + fixes * usd(BIG, kit + plan + 1500, 1300) + usd(BIG, 9000 * 1.25 + plan, 900), calls: first + fixes + 1, minutes: (first * 32 + fixes * 18 + 15) / 60 }
}
export const both = (a: Estimate, b: Estimate): Estimate => ({ usd: a.usd + b.usd, minutes: a.minutes + b.minutes, calls: a.calls + b.calls })

/** "About $0.90 and 6 minutes": the money up to the next 10 cents, the time to the next minute. */
export function estimateWords(e: Estimate): string {
  const m = Math.max(1, Math.ceil(e.minutes))
  return `About $${(Math.max(1, Math.ceil(e.usd * 10)) / 10).toFixed(2)} and ${m} ${m === 1 ? 'minute' : 'minutes'}`
}

/** What the person was shown, as a number: the soft cap of the build. */
export const shownCost = (e: Estimate): number => Math.max(1, Math.ceil(e.usd * 10)) / 10

// ── the most a call can cost, held before it is made (limits.ts Budget) ──
/** The longest answer the relay lets each kind of call give (relay setplan.CAPS, hard; limits.test.ts reads them there). */
export const ANSWER_MOST = { fix: 3000, list: 5000, build: 9000 } as const
const PROMPT_TOKENS = 15_000   // the relay's own words and the shape of the answer, on the high side
const REF_TOKENS = 800         // a picture of a build call (relay setplan.PICTURE_PX: 768 px)
const ASKED_TWICE = 2          // the relay asks again when an answer does not fit its shape, and sends it all again

export function worstCost(input: SetPlanInput): number {
  const { refs, ...rest } = input
  const fix = !!input.stage && (!!input.issues?.length || !!input.requirements?.some((r) => r.gap))
  const kind = input.step === 'check' || input.step === 'merge' ? 'list' : fix ? 'fix' : 'build'
  return usd(BIG, ASKED_TWICE * (PROMPT_TOKENS + JSON.stringify(rest).length / 3 + (refs?.length ?? 0) * REF_TOKENS), ANSWER_MOST[kind])
}

/** Why a build stopped at a hard cap. */
export const limitWords = (which: LimitHit['which'], l: Limits): string => ({
  calls: `It took ${l.callsHard} steps, the most one build may take.`,
  lost: `${l.lostHard} steps came back unfinished, so it stopped rather than spend more.`,
  usd: `The next step could have passed $${l.usdHard.toFixed(2)}, the most one build may cost.`,
})[which]
/** What it came to: "This build cost about $1.40." */
export const spentWords = (s: Spend): string => `This build cost about $${(Math.ceil(s.usd * 100) / 100).toFixed(2)}.${s.estimated ? ' Some of that is an estimate, on the high side, for steps that never came back.' : ''}`
