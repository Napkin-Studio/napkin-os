export type { Doc, DocAsset, DocumentStore, Entity, MapName, Person, Project, Why } from './types'
export { MAP_NAMES } from './types'
export {
  ClanDocumentStore, CONTRACT, UnsupportedContract, assertIntegrity, newProjectData, newUlidId, MIGRATION_AGENT, MIGRATION_ACTION, BRIEF_VERSION_ACTION,
  type BeforeBytes, type ChainEntry, type ClanStoreApi, type ClanStoreOptions, type MirrorPost, type MirrorReason, type SaveWhere, type SpunOffFrom,
} from './store'
export { indexedDbPersistence, memoryPersistence, type Persistence, type Saved } from './persist'
export { buildExportZip, assetPath, assetExt, clanFileName, sha256Hex, type AssetResolver, type ExportZip } from './bundle'
export { problems, assertValid, InvalidDocument } from './validate'
export { mergePatch, diffMergePatch, deepEqual } from './merge-patch'
export { HostRefused, loadWasm } from './host'
export {
  cardsFromRationale, crewFor, jobRationale, opVerb, recordJobOutcome, SAW, TERMINAL, CREW,
  type DirectorCard, type JobEntry, type Recorder, type SeenCard,
} from './attribution'
// contract 3: the buses, text, integrity, ranks and time
export type { ApplyOptions, EntityName, Patch, PatchBatch, PatchBus, PatchConflict, PatchResult, PatchWhy, RefusalReason } from './bus/types'
export { LocalPatchBus, LEAF_TARGETS_MAX, expectHolds, type Expect } from './bus/local'
export { LocalTextBus, type TextBus, type TextWindow } from './bus/text'
export { LocalUndo, skippedNotice, MAX_STEPS, type SerializedUndo, type TextChange, type UndoStep } from './bus/undo'
export { entityAddress, isComposite, leafAddress, leafProblem, readPath, TEXT_OWNED } from './bus/leaf'
export { checkpoint, hydrate, proseOf, proseHash, proseFromLines, fragmentName, shapeProblem, flatText, unknownNames, MAX_PROSE_BYTES, EMPTY_PROSE, LIMITS, type CheckpointResult, type Prose, type PMNode, type RefNames } from './text/checkpoint'
export { TEXT_EXTENSIONS, FRAGMENT_BLOCKS, textSchema, type FragmentKind } from './text/extensions'
export { landPlan, keepSuggestion, keepMine, markStale, moveShot, StaleSuggestion, type PlanLanding, type PlannedEntity, type ShotPlace } from './text/moves'
export { integrity, linkRuleFor, itemLength, LINK_RULE, ENDPOINT_MAP, type TimelineItemLike } from './integrity'
export { rankBetween, ranksBetween, isValidRank, validateRank, RankError } from './rank'
export { noteWindow, windowProblem, MIN_WINDOW_S, type NoteWindow } from './time'
// Fix this moment (features/clip-moment-edit.clan), on generations
export {
  noteToTakeWindow, momentWindow, patchPlan, patchedStretches, patchedRanges, applyPatchGeneration, KEYFRAME_EPS_S, MAX_PATCHED, MAX_INPUT_S,
  type TakeWindow, type PatchPlan, type PatchSend, type KeyframeKind, type Patched, type PatchGeneration, type PatchDoc, type PatchJob, type NoteLike, type CutItemLike,
} from './patch'
// Make and Edit (features/make-and-edit.clan): the one move, and the timeline's arithmetic
export { migrateToGenerations, needsGenerations, generationIds } from './migrate'
export {
  adTimeToSource, compileTimeline, compileTracks, MAX_TRACKS, TRANSITION_S,
  type TrackSource, type PlanTrack, type SourceMoment, type TimelineItem, type TimelineVideo, type EndCard, type PlanClip, type PlanText, type PlanEndCard, type CompiledTimeline,
} from './timeline'
export { sha256Digest, sha256Sync, hexOfBytes } from './sha256'
// Sound (features/audio-studio.clan): radio ads, the mix, and what is left to make
export {
  arrangeRadio, cuesOf, filmLayers, outstanding, radioLayers, sameWords, soundOf, spokenSeconds, spokenWords, staleCue,
  EFFECTS_UNDER_DB, MIX_TARGETS, MUSIC_UNDER_DB, SPEED_MAX,
  type CueLike, type MixLayer, type Outstanding, type OutstandingWhy, type PlacedCue, type RadioArrangement, type SoundDoc, type SoundMix, type SoundOwner, type TakeLike,
} from './sound'
export { radioFromScript, soundsOfScript, type ScriptDoc, type ScriptSound } from './radio-script'
