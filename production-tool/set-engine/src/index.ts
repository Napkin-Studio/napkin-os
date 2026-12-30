// The Set engine (features/set-engine.clan): validate, compile, check and build a set plan; pins and proposals;
// the art atlas; the prompt. Pure TypeScript on three; no React, no document store (they call it).

// plans: the gate, the compiler, proposals, migration
export { prepare, pinOf } from './plan/validate'
export type { Prepared, Pin } from './plan/validate'
export { compile, compileAsync, compileSteps, yieldToMain } from './plan/compile'
export type { CompileOptions, Compiled } from './plan/compile'
export { applyProposal, applyProposalAsync, pinPrints, rankAfter } from './plan/proposal'
export type { Proposed } from './plan/proposal'
export { migrate, rankAt } from './plan/migrate'
export type { Migrated } from './plan/migrate'
export { isDocForm, toBuildList } from './plan/form'
export { occlusion, gondolaCam, gondolaPeriod } from './plan/cameras'
export { quantities, quantitiesCsv, quantityLabel, unitsFor, unitSize, QUANTITY_COLUMNS } from './plan/quantities'
export type { QuantityLine, QuantityUnit, QuantityBasis, QuantitySource } from './plan/quantities'
export { squareInTent } from './plan/shelter'
export { moveAt, moveLength, keysOf, movesOfCamera } from './plan/moves'
export type { Pose } from './plan/moves'
export { planAtPhase, phaseOnDay, datedSpan } from './plan/phases'
export * as G from './plan/geom'
export * as schema from './plan/schema'

// art: requests, the atlas, resolving
export { ArtRequests, textDraws } from './art/requests'
export type { ArtRef, ArtRequest, TextSpec, ImageOpts } from './art/requests'
export { Atlas, ArtSwaps, itemOf } from './art/atlas'
export type { ArtSwap, AtlasOptions, Cell } from './art/atlas'
export { resolveArt, resolveArtSteps } from './art/resolve'
export { shrinkImages, unreadable, tooBig } from './art/images'

// render and view
export { build, buildSteps, makeMaterials, withUvRect, PRIMS } from './render/batch'
export { createCrowd, createCrowdSteps } from './render/crowd'
export { createScene } from './render/scene'
export type { Scene } from './render/scene'
export { SetView, BUDGET } from './view/SetView'
export type { RunOptions, RunResult, ViewHooks } from './view/SetView'

// words
export { buildPrompt } from './export/prompt'
export { clean, cleanText, quote, promptText } from './text/clean'
export type { Issue, Json } from './types'
