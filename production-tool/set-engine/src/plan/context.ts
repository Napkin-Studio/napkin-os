// The compile's state, as the generators, the rules and the checks read it. compileSteps (plan/compile.ts) makes
// one per build and adds to it as it goes (the cameras after the structures, the checks' shared helpers when the
// checks start). Each piece names what it reads at its top.
import type { Json } from '../types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Ctx = Record<string, any>
export type { Json }
