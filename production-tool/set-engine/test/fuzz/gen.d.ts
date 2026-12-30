// Types for gen.js (the prototype fuzzer's plan generator, kept as JavaScript).
import type { Json } from '../../src/types'
export const MARK: string
export function rng(seed: number): () => number
export function make(seed: number, opts?: { big?: boolean; hostile?: boolean }): Json
export function breakOne(plan: Json, seed: number): { plan: Json; id: string; how: string }
export function shuffleKeys(v: Json, R: () => number): Json
export function proposal(plan: Json, seed: number): Json
