// TypeScript mirror of production-tool/contracts/*.schema.json (contract 3,
// 2026-10-13, features/contract-v3.clan). Hand-written, field for field;
// `src/contracts/contracts.test.ts` validates every example against the
// schemas with ajv and type-checks the typed fixtures, so a drift between these
// types and the schemas shows up as a failing test. Do not change a type here
// without the contract changing first.

import type { DelayerInput, DelayerResult, LayerStack, Placement, RelayoutPlan, StackLayer, WireStack } from '../layers/types'

// Picture layer stacks (features/delayering.clan): contracts/layer-stack.schema.json's types live in src/layers/types.ts
// (the layer base every tool shares) and are named here beside the document's other entities.
export type { BackgroundMethod, DelayerInput, DelayerResult, LayerBox, LayerKind, LayerRead, LayerStack, Placement, RelayoutPlan, SplitLayer, StackLayer, WireLayer, WireStack } from '../layers/types'

// ── common.schema.json ──────────────────────────────────────────────────────

export type ContractVersion = '3'

/** The join into a stitch clip (relay-api clips[].transition): a dissolve or dip overlaps s seconds. */
/** stitch: how a clip fills its shot, cut to it from its in point (trim, the default) or retimed whole (speed:
 *  an end-framed clip keeps its landing frame). */
export type StitchFit = 'trim' | 'speed'
/** A still: a picture, or the frame of a clip at atS (relay-api KeyframeRef). */
export type KeyframeRef = AssetRef | { asset: AssetRef; atS: number }
/** relay-api clip input.window for mode redo_window (Remake just this shot). */
export interface RedoWindow { source: AssetRef; inS: number; outS: number; withLast: boolean }
/** A planned cut in a take: shot k starts at atS (the first at 0), with its line of the prompt. */
export interface TakeCutPlan { atS: number; text: string }
/** Where a take's cut landed: the planned time, and the found one (null: none found near it). */
export interface TakeCut { planned_s: number; found_s: number | null }
/** relay-api clip mode (features/connected-video.clan). */
export type ClipJobMode = 'take' | 'take_refs' | 'frames' | 'alone' | 'redo_window' | 'continuous'
/** frame_edit: keep the picture and change what the words name, or draw the frame again (features/frame-edit-or-redraw.clan). */
export type FrameEditMode = 'edit' | 'redraw'
/** continue: the clip before landed on this clip's first frame; stitch ends its window one frame early so the
 *  shared frame shows once (features/connected-video.clan). */
export interface StitchTransition { kind: 'cut' | 'continue' | 'dissolve' | 'dip'; s?: number }
export const CONTRACT_VERSION: ContractVersion = '3'
/** `sha256:<64 hex>` */
export type Sha256 = string
/** Prefixed ULID: job_…, ref_…, shot_…, beat_…, frame_…, take_…, rev_…, link_…, q_… */
export type Id = string
/** A canvas element id (a group, a note, an ink group). */
export type SceneId = string
/** A solid key: one character, place or object. `^[a-z][a-z0-9]{1,23}$` (no underscore). */
export type Key = string
/** Free text after the key: `^[a-z0-9][a-z0-9-]{0,31}$` (laughing, front, red-coat). */
export type Variant = string
/** key_variant, as written after @ (maya_laughing). */
export type RefName = string
/** What words name after @: a bare key (the whole character) or key_variant (one look). */
export type Subject = string
export const KEY_RE = /^[a-z][a-z0-9]{1,23}$/
export const VARIANT_RE = /^[a-z0-9][a-z0-9-]{0,31}$/

export const RATIOS = ['16:9', '9:16', '1:1', '4:5'] as const
export type Ratio = (typeof RATIOS)[number]
export interface Aspect { w: number; h: number }
/** A fractional order key (clan-store/src/rank.ts). */
export type Rank = string

export const CAMERA_SIZES = ['extreme_wide', 'wide', 'medium_wide', 'medium', 'medium_close', 'close', 'extreme_close', 'insert', 'over_shoulder', 'two_shot', 'graphic'] as const
export type CameraSize = (typeof CAMERA_SIZES)[number]
export const CAMERA_ANGLES = ['eye_level', 'high_angle', 'low_angle', 'overhead', 'aerial', 'dutch', 'pov'] as const
export type CameraAngle = (typeof CAMERA_ANGLES)[number]
export const CAMERA_MOVEMENTS = ['static', 'pan', 'tilt', 'push_in', 'pull_out', 'track', 'orbit', 'handheld', 'crane_up', 'crane_down', 'drone'] as const
export type CameraMovement = (typeof CAMERA_MOVEMENTS)[number]
export type MovementSpeed = 'slow' | 'normal' | 'fast'
export interface Camera {
  size: CameraSize
  angle?: CameraAngle
  movement?: CameraMovement
  movement_speed?: MovementSpeed
  lens_mm?: number
  macro?: boolean
}
/** A change to a shot's camera: the leaves that change, each with its new value (common cameraPatch). */
export type CameraPatch = Partial<Camera>
/** The camera fields with a word table (common cameraWords). */
export type CameraWordField = 'size' | 'angle' | 'movement' | 'movement_speed'
/** How each camera value is said: the chip label and the phrases that mean it (common cameraWords). */
export type CameraWords = Record<CameraWordField, Record<string, { label: string; words: string[] }>>

/** Change this frame (director.schema.json#/$defs/frameEdit): how Dex read the words, and what ran. */
/** redraw: the frame drawn again from the shot and the words (features/frame-edit-or-redraw.clan). */
export type FrameReading = 'camera' | 'local' | 'both' | 'redraw'
export interface FrameEditOutput {
  reading: FrameReading
  runAs: 'frame' | 'region_edit' | 'none'
  camera?: CameraPatch
  maskUnused?: boolean
  words_as_given?: boolean
  /** redraw: Dex's sentence of who is where in the new frame (features/frame-edit-or-redraw.clan, 2026-11-17). */
  who?: string
}

export const BEAT_KINDS = ['moment', 'line', 'vo', 'music', 'sound', 'camera'] as const
export type BeatKind = (typeof BEAT_KINDS)[number]

/** set: the Set agent (features/set-contracts.clan, owner O5: a new cast member). */
export const CREW = ['dex', 'skye', 'wren', 'rhea', 'edie', 'ellis', 'jude', 'set'] as const
export type CrewId = (typeof CREW)[number]
export type TenantId = string
/** human:<personId> */
export type PersonRef = string
/** A person (human:<id>) or a crew member. */
export type ActorRef = PersonRef | CrewId
/** <doc-id>#<entity-keyed path> */
export type Address = string
export type DecisionId = string

export interface FormatRef { pack_id: string; pack_version: string; format_id: string; client_id?: string }
export type SafeArea =
  | { type: 'insets'; top: number; right: number; bottom: number; left: number; unit: '%' | 'px' | 'mm' }
  | { type: 'box'; width: number; height: number; unit: '%' | 'px' | 'mm'; basis: 'full_size'; anchor: 'centre' }
export interface DeliveryPx { width: number; height: number }

// ── Make all sizes (features/campaign-formats.clan; common.schema.json) ──
/** A box in a picture's own pixels, origin top-left. */
export interface PxBox { x: number; y: number; w: number; h: number }
/** What must stay in every size: a subject or a product, in the master's pixels. */
export interface ProtectBox extends PxBox { role: 'subject' | 'product' | 'other'; label?: string }
export const FORMAT_CHANNELS = ['film', 'social', 'ooh', 'print', 'display'] as const
export type FormatChannel = (typeof FORMAT_CHANNELS)[number]
/** relayout (features/delayering.clan): a size re-laid from the master's layer stack (Size.placed); free on the relay except its
 *  background. */
export const SIZE_METHODS = ['crop', 'extend', 'nearest', 'reframe', 'regenerate', 'layout', 'reedit', 'relayout'] as const
export type SizeMethod = (typeof SIZE_METHODS)[number]
export const TYPE_LAYER_KINDS = ['line', 'logo', 'supers', 'legal', 'captions'] as const
export type TypeLayerKind = (typeof TYPE_LAYER_KINDS)[number]
export interface TypeLayerOverride { hidden?: boolean; text?: string; box?: Region; scale?: number }
export const FORMAT_CHECK_CODES = ['subject_safe', 'logo_safe', 'clear_space', 'type_size', 'ooh_words', 'line_present', 'end_card', 'sound_off', 'brand_first_3s', 'logo_present', 'look_match'] as const
export type FormatCheckCode = (typeof FORMAT_CHECK_CODES)[number]
export interface FormatCheck { result: 'pass' | 'flag' | 'unverified'; note: string; ignored?: { by: PersonRef; at: string } }
/** A crop at a point through a window (0: its in, 1: its out): a slow pan moves between them. */
export interface CropKey { at: number; box: PxBox }
export interface SizeEdlWindow {
  shot_id: Id; generation_id?: Id; in_s: number; out_s: number; crop?: PxBox; end_card?: boolean
  /** A slow pan (phase 6), in the generation's pixels; wins over crop. */
  crop_keys?: CropKey[]
  crop_by?: 'rule' | 'person'
  /** The take's pixels, which crop and crop_keys are in. */
  take_size?: Aspect
}
/** A cutdown's beat (Dex's plan, phase 5): a shot of the master kept or dropped, with his reason. */
export interface SizeBeat { shot_id: Id; keep: boolean; why?: string; by?: 'dex' | 'person' }
/** A film's shot made again for a shape (phase 6): Aleph 2's new edges, or Remake for vertical. */
export interface Reframe { generation_id: Id; shot_id: Id; aspect: Aspect; method: 'outpaint' | 'remake'; job_id: Id; model?: string; asset?: Sha256; size?: Aspect }
/** relay-api TypeLayer: one type layer laid out for one size; the relay or stitch draws it. */
export interface TypeLayer {
  kind: TypeLayerKind
  box: Region
  text?: string
  image?: AssetRef
  sizeFrac?: number
  colour?: string
  align?: 'left' | 'centre' | 'right'
  weight?: 'regular' | 'bold'
  plate?: string
  /** A film's layer: when it shows and goes, in seconds from the film's start (captions, supers). */
  fromS?: number
  toS?: number
}

export const REF_ROLES = ['character', 'location', 'lighting', 'composition', 'product', 'style', 'wardrobe', 'pose', 'prop', 'texture', 'colour', 'layout', 'logo', 'palette', 'typography', 'brand_rule', 'document', 'other',
  /** A Set's (features/set-contracts.clan): a plan of the site, a picture for a surface. */
  'site_map', 'artwork'] as const
export type RefRole = (typeof REF_ROLES)[number]
export interface RefRoleLine {
  ui_line: string
  prompt_line: string
  views: boolean
  payload: 'image' | 'swatches' | 'font' | 'rule' | 'document'
  picker: 'main' | 'more'
}

/** op view: the turnaround view to make; also the variant its result is named by. */
export const VIEWS = ['front', 'three-quarter', 'side', 'back'] as const
export type View = (typeof VIEWS)[number]

export interface Region { x: number; y: number; w: number; h: number }

export const LINK_ENDPOINT_KINDS = ['board', 'group', 'note', 'ink', 'script', 'storyboard', 'video', 'ref', 'key', 'frame', 'render', 'sketch', 'document', 'format_set', 'shot', 'text', 'brief', 'brand_clan', 'media', 'set'] as const
export type LinkEndpointKind = (typeof LINK_ENDPOINT_KINDS)[number]
export interface LinkEndpoint { kind: LinkEndpointKind; id: string }
export type StructuralLinkRole = 'drives' | 'renders' | 'input' | 'note' | 'context' | 'brand' | 'master' | 'frame' | 'made_from' | 'note_on_shot' | 'brief'
  /** A media file's uses (features/pt-media-inputs.clan): move like this, speak in this voice, the sound the film is timed to. */
  | 'motion' | 'voice' | 'track'
  /** A set feeds the storyboard or shot it was made for (features/set-contracts.clan). */
  | 'made_for'
export type LinkRole = StructuralLinkRole | RefRole
export interface LinkRuleEntry {
  from: LinkEndpointKind[]
  to: LinkEndpointKind[]
  roles: LinkRole[]
  per_target: 'one' | 'many'
  per_source?: 'one'
  system?: boolean
  board_purpose?: BoardPurpose
  /** The rule holds only for a media file of this kind (features/pt-media-inputs.clan). */
  media_kind?: MediaKind
}
export interface LinkRule { generating: LinkEndpointKind[]; rules: LinkRuleEntry[] }

export interface RouteValue { route: string; node?: LinkEndpoint }
export interface QuestionOption {
  id: string
  label: string
  value?: RouteValue | string | number | boolean | Record<string, unknown> | unknown[]
  detail?: string
  cost?: { estimate: number; currency: 'USD' }
}
/** recast: a change to a frame would swap who is in it; options redraw and edit (features/frame-edit-or-redraw.clan). */
export type AskKind = 'block' | 'nudge' | 'ambiguity' | 'recast'
export interface Question {
  id: Id
  kind: AskKind
  text: string
  why?: string
  options: QuestionOption[]
  allow_text: boolean
  recommended_option_id?: string
  address?: Address
}
export type Answer = { option_id: string; text?: never } | { text: string; option_id?: never }

export const PROVIDERS = ['mock', 'runway'] as const
export type Provider = (typeof PROVIDERS)[number]
/** madeBy: the provider that made an output, as recorded then. Free text, not Provider. */
export type MadeBy = string

export const OPS = ['generate', 'view', 'shot_list', 'frame', 'region_edit', 'clip', 'clip_edit', 'stitch', 'frame_edit', 'clip_patch', 'cutout', 'write', 'resize', 'cutdown', 'upscale', 'read', 'delayer', 'set_plan'] as const
export type Op = (typeof OPS)[number]

export type QuotaClass = 'image' | 'video' | 'render' | 'text'

export const JOB_STATES = ['queued', 'submitting', 'submitted', 'fetching', 'validating', 'needs_input', 'completed', 'failed', 'cancelled', 'uncertain'] as const
export type JobState = (typeof JOB_STATES)[number]

export interface Cost {
  estimate?: number
  reserved?: number
  confirmed?: number
  /** The agents' Claude calls for the job (relay agent_cost.py; pt-film-r2 F21). */
  agentUsd?: number
  currency: 'USD'
  unknown: boolean
}

export type Mime =
  | 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml' | 'video/mp4' | 'audio/mpeg' | 'audio/wav' | 'audio/mp4' | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' | 'font/woff2' | 'font/ttf' | 'font/otf' | 'text/plain' | 'application/zip'
/** What jobs send: today's pictures and clips. */
export type InputMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4' | 'audio/mpeg' | 'audio/wav' | 'audio/mp4'

export interface AssetRef { sha256: Sha256; url: string; mime: Mime }

/** A clip made as one continuous move (relay-api JobInput.continuous). */
export interface ContinuousInput {
  frames: AssetRef[]
  start?: 'pin' | 'refs'
  /** In-between frames per join (0-2, one per join in order): a join whose frames are far apart is made in shorter parts. */
  bridges?: number[]
  /** Remake from segment N: the earlier move's job and N (2 or more); its segments before N are kept. */
  remake?: { jobId: string; from: number }
}
/** What a continuous move came to (relay-api Job.continuous): each shot's window of the one clip, the segments, the frame
 *  each later shot really reached, how the first segment started and a refs start's drift. */
export interface ContinuousResult {
  windows: { shot_id: string; in_s: number; out_s: number }[]
  segments: { jobId: string; fromS: number; toS: number; trimmedFrames: number; spike?: number | null; join?: number; heldFrames?: number; speed?: number }[]
  filmed: { shot_id: string; asset: AssetRef }[]
  start: 'pin' | 'refs'
  drift?: { firstScore: number; lastScore?: number | null; min: number; remade?: boolean }
}

export interface Output {
  sha256: Sha256
  url: string
  mime: string
  w?: number
  h?: number
  durationS?: number
  bytes?: number
  /** The model's size before the relay centre-cropped the picture to the job's shape (frame-aspect). */
  croppedFrom?: Aspect
}

export type ErrorCode =
  | 'invalid_input' | 'unauthorised' | 'blocked' | 'flag_off' | 'quota_exhausted' | 'spend_stop'
  | 'limit_reached' | 'not_allowed' | 'queue_full' | 'capability_missing' | 'moderated' | 'provider_failed' | 'provider_unavailable'
  | 'timeout' | 'uncertain' | 'conflict' | 'internal'

export interface ContractError {
  code: ErrorCode
  message: string
  retryable: boolean
  retryAfterS?: number
  providerCode?: string
}

// ── capabilities.schema.json ────────────────────────────────────────────────

/** The settings one job assumes (capabilities.schema.json $defs/defaults); contracts/pricing.py prices
 *  them for the relay. The web app shows no price (owner, 2026-10-13). */
export interface OpDefaults {
  outputs?: number
  ratio?: string
  resolution?: string
  quality?: 'very_low' | 'low' | 'medium' | 'high'
  preciseEdit?: boolean
  refs?: number
  durationS?: number
  audio?: boolean
  inputS?: number
  fps?: number
  inputPx?: number
  scaleFactor?: number
}

export interface OpSheet {
  model: string
  endpoint: string
  defaults: OpDefaults
  maxS?: number
  minS?: number
  durationsS?: number[]
  regionModel?: string
  regionEndpoint?: string
  /** clip only: where a clip with no first frame goes, made from words alone (ui-behaviour 3.5). */
  textEndpoint?: string
  /** The model's name in the regenerate menu, and one line on what it is good for. */
  label?: string
  note?: string
  /** Vetted models a person may pick when they regenerate (features/model-choice.clan). */
  alternates?: OpAlternate[]
  /** This op's model takes masks this way, over the sheet's (Runway region_edit on ideogram_4_5). */
  mask?: CapabilitySheet['mask']
  /** With no region and no mask, the op edits the whole image keeping its composition. */
  preciseEdit?: boolean
  /** clip, clip_edit (features/clip-quality.clan): the size each level makes; a family's name; an edit that keeps the clip's size. */
  quality?: QualityMap
  family?: string
  familyLabel?: string
  keepsSize?: boolean
}

/** Clip quality (features/clip-quality.clan; common.schema.json clipQuality). */
export const QUALITIES = ['draft', 'standard', 'final'] as const
export type ClipQuality = (typeof QUALITIES)[number]
/** The size one level makes on a model (capabilities.schema.json $defs/quality). */
export interface QualityEntry { tier: string; resolution?: string; draft?: boolean }
export type QualityMap = Partial<Record<ClipQuality, QualityEntry>>

/** One alternate model for an op: its fields replace the op's, its overrides the sheet's. */
export interface OpAlternate {
  model: string
  endpoint: string
  textEndpoint?: string
  defaults: OpDefaults
  label: string
  note?: string
  maxS?: number
  minS?: number
  durationsS?: number[]
  seed?: boolean
  outputs?: number[]
  tagSyntax?: CapabilitySheet['tagSyntax']
  refs?: CapabilitySheet['refs']
  series?: number
  outputsPerCall?: number
  video?: CapabilitySheet['video']
  mask?: CapabilitySheet['mask']
  preciseEdit?: boolean
  quality?: QualityMap
  family?: string
  familyLabel?: string
  keepsSize?: boolean
}

/** One model in the sheet's catalogue: its checked limits and its published price (read by the relay). */
/** What a model takes of a linked video or audio file as itself (capabilities model.media; features/pt-media-inputs.clan). */
export interface MediaTake { max: number; totalS: number; withFrame: boolean; withoutFrame: boolean; needsWords?: boolean }
export interface ModelSheet {
  /** Video and audio sent as themselves on a clip (features/pt-media-inputs.clan, part 2). */
  media?: { video?: MediaTake; audio?: MediaTake }
  /** The company that makes the model and receives what a job sends it; an agency's allow.makers
   *  turns models on or off by it (features/tenant-limits.clan). */
  maker: string
  endpoint?: string
  label: string
  /** aspect: the price column GPT Image prices the ratio by (features/art-director.clan, 2026-12-06). */
  ratios?: { ratio: string; tier?: string; aspect?: '1:1' | '4:5' | '3:4' | '2:3' | '9:16' | '21:9' }[]
  durationsS?: number[]
  inputS?: { min?: number; max?: number; maxFps?: number }
  outputs?: number[]
  promptMax?: number
  promptUnit?: 'utf16'
  refs?: { max: number; maxCharacter?: number; maxObject?: number }
  mask?: 'none' | 'png_black_edit' | 'png_white_edit'
  preciseEdit?: boolean
  keyframes?: { max: number; range?: 'whole_seconds_end_exclusive' }
  targetAspectRatios?: string[]
  firstLastFrame?: boolean
  audioDefault?: boolean
  scaleFactors?: number[]
  resolutions?: string[]
  /** features/runway-video-models.clan: the request's audio switch, Veo's negativePrompt, the pictures one
   *  clip carries with its frames (Kling O3: 7), WAN's auto ratio with a frame, and how the model edits a clip. */
  audioParam?: boolean
  negativePrompt?: boolean
  imagesMax?: number
  keyframeRatio?: 'auto_tier'
  v2v?: { videoField: 'videoUri' | 'promptVideo'; mode?: 'edit'; durationAuto?: boolean; keepOriginalSound?: boolean; audioParam?: boolean; ratio?: boolean; refsMax: number; inputMaxS?: number }
  /** A draft can be made at 1080p later from its task id (Seedance 2.5; features/clip-quality.clan). */
  draftPromote?: boolean
  /** The width / height range of a picture it is sent; the relay pads one outside it (pt-film-r2 F5). */
  refAspect?: { min: number; max: number }
  /** The fields besides uri each reference picture takes (absent: tag and subject; features/art-director.clan). */
  refFields?: ('tag' | 'subject')[]
  pricing: { unit: 'image' | 'second' | 'frame'; source: string[]; [k: string]: unknown }
}

/** capabilities.schema video.lastFrameFidelity: tight (0.97 or more), loose (never planned as frames), untested. */
export type LastFrameFidelity = 'tight' | 'loose' | 'untested'
/** capabilities.schema video.take (features/connected-video.clan). maxS…field are there when ok is true. */
export interface VideoTake {
  ok: boolean
  maxS?: number
  maxShots?: number
  /** A take may also end on a given last frame (false until paid test P1). */
  withLast?: boolean
  cutAccuracyS?: number | null
  field?: 'prompt' | 'multiPrompt'
}

/** How a prompt names reference pictures: @tag, by name, or by their place (GPT Image "the first image", Seedream
 *  "Figure 1"; features/art-director.clan, 2026-12-06). */
export type TagSyntax = 'at_tag' | 'none' | 'order_image' | 'order_figure'

export interface CapabilitySheet {
  contractVersion: ContractVersion
  provider: Provider
  checked: string
  usdPerCredit: number
  sources: { url: string; fetched: string }[]
  ops: Partial<Record<Op, OpSheet>>
  models: Record<string, ModelSheet>
  tagSyntax: TagSyntax
  refs: { max: number; maxCharacter?: number; maxObject?: number }
  seed: boolean
  outputsPerCall?: number
  mask: 'none' | 'png_black_edit' | 'png_white_edit'
  segment: boolean
  angles: boolean
  series: number
  video: {
    firstFrameWithRefs: boolean
    lastFrame: boolean
    /** How closely a clip lands on its last frame (features/connected-video.clan): absent where lastFrame is false. */
    lastFrameFidelity?: LastFrameFidelity
    /** How a clip reaches its last frame (features/make-together-continuous.clan): eases (Kling O3) or snaps (WAN 3);
     *  absent: untested, treated as snaps. */
    lastFrameLanding?: 'eases' | 'snaps'
    /** One take of several shots in one generation; absent: the model makes no takes. */
    take?: VideoTake
    regionEdit: 'none' | 'temporal_keyframe' | 'mask'
    feelEdit: 'none' | 'prompt' | 'strength'
    audioDefault: boolean
    audioControl?: boolean
    /** A clip with no first frame can carry reference pictures (features/runway-video-models.clan). */
    refsWithoutFrame?: boolean
  }
  inputs: { headRequired: boolean; followsRedirects: boolean; maxImageMb?: number; maxVideoMb?: number }
  results: { mode: 'poll' | 'webhook' | 'poll_or_webhook'; minPollS: number; idempotencyKey: boolean; outputUrlTtlH?: number | null; cancel?: boolean }
  concurrency: { image: number; video: number; note?: string }
}

// ── config.schema.json ──────────────────────────────────────────────────────
// config.json names only what differs from the schema's defaults (features/config-defaults.clan):
// ConfigFile is the file, Config what the app reads (contracts/load.ts withDefaults fills it).

/** Every flag, as the app reads it: the file's value, else the schema's default. */
export interface Flags {
  /** Clips and their edits; the kill switch for video (default on). */
  video: boolean
  /** Boxed region edits on a clip (default off). */
  videoRegionEdit: boolean
  /** Feel edits on a clip (default off). */
  feelEdit: boolean
  /** Ask for 4 variants instead of 1 (default off). */
  moreOptions: boolean
  /** The beta's record: notice, Beta tag, thumbs, POST /dogfood/* (features/production-tool-dogfood.clan; default off). */
  dogfood: boolean
  /** Fix this moment, op clip_patch (features/clip-moment-edit.clan; default off). */
  clipPatch: boolean
  /** Shots made as runs that join (features/connected-video.clan; default on, false is the kill switch). */
  connectedVideo: boolean
  /** The size planner (features/art-director.clan; default on, false is the kill switch: the rules plan). */
  artDirectorPlan?: boolean
  /** Auto: with no pick, Dex picks the model on generate, frame, region_edit and single clips (features/claude-layer.clan;
   *  default on, false is the kill switch: the routed default). */
  autoModel?: boolean
  /** Split into layers in the Image editor and the Art Director (features/delayering.clan; default off until the owner's
   *  UAT walk; off, a delayer job answers flag_off). */
  layers?: boolean
  /** Pro mode: Make it for me on the Film node (features/pt-producer.clan; default off, absent is off). */
  producer?: boolean
  /** Video and audio files as inputs on the canvas (features/pt-media-inputs.clan; default off). */
  mediaInputs?: boolean
  /** Claude decides on every step: the step runs and the card rows (features/pt-step-controls.clan; default off). */
  stepControls?: boolean
  /** Storyboard frames that follow on: staging, the storyboard's own frames offered, crowds, the storyboard check
   *  (features/pt-storyboard-continuity.clan; default off, absent is off). */
  storyboardContinuity?: boolean
  /** The Set node and its room, op set_plan (features/set-contracts.clan; default off; off, set_plan answers flag_off). */
  set?: boolean
}

/** Fix this moment's settings (config.schema clipPatch); every key optional. */
export interface ClipPatchSettings {
  model?: string
  /** range (the default): the whole take, the window as the keyframe's range. cut: only the window. */
  send?: 'range' | 'cut'
  contextS?: number
  crossfadeS?: number
  seamMin?: number
}

/** How hard a Claude step thinks (config.schema director.efforts; features/claude-layer.clan). */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type EffortStep = 'generate' | 'view' | 'frame' | 'frame_edit' | 'region_edit' | 'clip' | 'clip_edit' | 'clip_patch' | 'shot_list' | 'write' | 'cutdown' | 'edit_plan' | 'read'
  | 'delayer' | 'layer_read' | 'picture_check'
  /** The Set agent (features/set-contracts.clan): layout and change rounds (absent: medium), fix rounds (absent: low). */
  | 'set_plan' | 'set_fix'

/** config.json as uploaded: routing, director and flags optional (config.schema.json). */
export type ConfigFile = Omit<Config, 'routing' | 'flags' | 'allow'> & {
  routing?: Partial<Record<Op, Provider[]>>
  flags?: Partial<Flags>
}

export interface Config {
  contractVersion: ContractVersion
  /** Every op, in order of preference (the file's entry, else the schema's default, else runway).
   *  Runway is the floor of every job routed to it (features/runway-fallback.clan). */
  routing: Partial<Record<Op, Provider[]>>
  /** Optional, every key too: the relay runs its newest prompt and its own models when absent. */
  director?: {
    promptVersion?: string; perClickModel?: string; shotListModel?: string
    /** The size planner's model and effort (features/art-director.clan); absent: Opus 5.5 at medium. */
    sizePlanModel?: string; sizePlanEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    /** The agency's default planner for a set with no choice of its own, the Fable planner's Bedrock id and its Bedrock
     *  project (features/art-director.clan, decision A). Absent: opus; the relay's own. */
    sizePlanner?: SizePlanner; fableModel?: string; fableProject?: string
    prices?: Record<string, { inputPerMTok: number; outputPerMTok: number }>
    /** How hard each Claude step thinks (features/claude-layer.clan); absent: medium for every step. */
    efforts?: Partial<Record<EffortStep, Effort>>
    /** The picture cards' model (relay cards.py); absent: Sonnet 5.5. */
    cardModel?: string
    /** The Set agent's model for set_plan (features/set-contracts.clan); absent: the relay's own. */
    setPlanModel?: string
    /** The most candidates a job offers Claude (relay picks.py; features/pt-claude-picks.clan); 0 turns offering off. */
    offerMax?: number
  }
  quotas: { image: number; video: number; render: number }
  inFlightPerParticipant: number
  jobTimeoutS: { image: number; video: number }
  /** How long a job may wait for a free slot (the relay's default when absent: 1800 s each). */
  queueTimeoutS?: { image: number; video: number }
  spend: { capUsd: number; warnUsd: number }
  flags: Flags
  clipPatch?: ClipPatchSettings
  banner: string
  /** Not in config.json: the agency's allowlist from GET /me, which useConfig applies (withAllow):
   *  routing keeps only providers with a model the agency allows, and the model menus list only those. */
  allow?: Allow
}

/** Where an agency's material may go (spend-policy.schema.json#/$defs/allow, features/tenant-limits.clan). */
export interface Allow {
  /** The director and the character cards (Claude on Amazon Bedrock). */
  claude: boolean
  /** The makers whose models may run; any other is off. */
  makers: string[]
}


// ── director.schema.json (only the parts the UI reads) ──────────────────────

export interface AgentBlock {
  model: string
  promptVersion: string
  output: Record<string, unknown>
  rationale: string
  latencyMs?: number
  /** The director call's token counts (pt-canvas-r4). */
  usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  /** What the director received, after the relay's cuts, kept small (director.schema.json agentBlock.input;
   *  features/pt-canvas-r1.clan). Absent on the passthrough and on older jobs. */
  input?: Record<string, unknown>
  /** The character cards the director was given (features/character-cards.clan). The relay's
   *  Job carries them; the document's jobs[].director does not (jobs/runner.ts agentForDocument). */
  cards?: DirectorCard[]
  /** The job went to the model on the passthrough: why, and whether Claude itself was unavailable (a usage limit, an
   *  outage) rather than its answer failing a check (director.schema.json agentBlock.fallback; features/pt-producer.clan). */
  fallback?: { reason: string; unavailable: boolean }
}

export interface DirectorCard {
  tag: string
  sha256: Sha256
  kind: 'character' | 'object' | 'setting' | 'style' | 'other'
  card: string
}

export interface PlannedBeat { kind: BeatKind; at_s: number; text: string; speaker?: string; parenthetical?: string }
/** One shot as Dex plans it (director.schema.json#/$defs/plannedShot). */
export interface PlannedShot {
  id?: Id
  kind: 'shot' | 'end_card'
  scene_heading?: string
  duration_s: number
  camera: Camera
  action: string
  direction?: string
  refs: Subject[]
  beats?: PlannedBeat[]
  /** With flags.storyboardContinuity (features/pt-storyboard-continuity.clan): who is where, how full the place is, the
   *  props' state, where the camera stands (at most 500 characters). */
  staging?: string
  /** The 1-based number of an earlier shot of this plan that this one continues from; absent: none. */
  continues_from?: number
  /** The views this shot needs that no picture has yet, as key_view names ("visitor_back"). */
  needs_views?: string[]
}

// ── document.schema.json ────────────────────────────────────────────────────

/** What every entity carries: its id (= its map key), its version, and the version that wrote each leaf. */
export interface EntityBase {
  id: Id
  v: number
  /** leaf path ('camera/size') → the entity version that wrote it */
  field_v: Record<string, number>
}

/** ProseMirror JSON of a live-text fragment (clan-store/src/text). */
export interface Prose { type: 'doc'; content?: Record<string, unknown>[] }
export interface TextProblem { field: string; length: number; limit: number; message: string }
export interface Pick { current: Id; alternates?: Id[] }
export interface LibraryCopy { shelf: string; key: Key; ver: number; by: PersonRef; at: string }
export type TargetKind = 'ref' | 'frame' | 'generation' | 'render' | 'video' | 'shot' | 'scene' | 'beat' | 'script' | 'storyboard' | 'size' | 'format_set' | 'sketch' | 'document' | 'board' | 'key' | 'brief'
export interface Target { kind: TargetKind; id: Id }
export interface NoteWindow { from_s: number; to_s: number }

export type AssetKind = 'image' | 'video' | 'audio' | 'document' | 'font' | 'vector'
export type AssetOrigin = 'uploaded' | 'drawn' | 'generated' | 'mock' | 'edited' | 'extracted'
/** Whether a client may be shown it (features/prod-assets-route.clan): unknown is an upload until a person says. */
export type AssetRights = 'generated' | 'own' | 'licensed' | 'unknown'
export interface DocAsset {
  sha256: Sha256
  kind: AssetKind
  mime: Mime
  bytes?: number
  w?: number
  h?: number
  duration_s?: number
  pages?: number
  origin: AssetOrigin
  /** Absent: not stated (made before it, an edit, a mock); readers infer from origin. */
  rights?: AssetRights
  /** Hash of a JPEG still extracted from this video. */
  poster?: Sha256
  /** On the poster image, hash of the source video. */
  poster_of?: Sha256
  job_id?: Id
  /** Ignored: bytes are found by sha256 (lib/media.ts). Never written; old documents may still carry it. */
  locations?: string[]
  thumb?: string
}

export type BoardPurpose = 'script' | 'character' | 'location' | 'reference' | 'product' | 'storyboard' | 'video' | 'sketches' | 'brand' | 'formats' | 'none'
export interface Board extends EntityBase {
  title: string
  purpose: BoardPurpose
  rank: Rank
  name_prefix?: Key
  source?: { document_id: Id }
  library?: LibraryCopy
}
export interface Sketch extends EntityBase {
  aspect: Aspect; ratio?: Ratio; format?: FormatRef; board_id?: Id; drawn_by: PersonRef
  /** The sketch area's Claude decides switch: stored only as false (off); absent is on (features/pt-step-controls.clan). */
  claude_decides?: false
}
export interface Script extends EntityBase { title: string; target_s: number }
export interface Scene extends EntityBase {
  script_id: Id
  rank: Rank
  heading: string
  hands_off?: CrewId[]
  prose?: Prose
  text?: string
  last_writer?: ActorRef
}
export interface Storyboard extends EntityBase {
  title: string; ratio: Ratio; target_s: number; implicit?: boolean; video_id?: Id
  /** The continuity sheet from the shot list that planned these shots, and that job (features/claude-layer.clan). */
  continuity?: Continuity
  continuity_job?: Id
  /** The exact number of drawn shots a plan makes, 2 to 24; absent is Auto (features/pt-step-controls.clan). */
  shot_count?: number
  /** The storyboard step's Claude decides switch: stored only as false (off); absent is on. */
  claude_decides?: false
}
/** common.schema.json continuity: per person what they look like, wear and carry; per place its look and light. */
export interface Continuity {
  people?: { name: string; look?: string; wardrobe?: string; props?: string }[]
  places?: { name: string; look?: string; light?: string }[]
}
export type ShotStatus = 'planned' | 'needs_review' | 'locked'
export interface Shot extends EntityBase {
  storyboard_id: Id
  rank: Rank
  kind: 'shot' | 'end_card'
  scene_id?: Id
  duration_s: number
  camera: Camera
  status: ShotStatus
  pick?: Pick
  hands_off?: CrewId[]
  prose?: Prose
  action?: string
  direction?: string
  /** Ref ids the shot's text mentions. */
  refs?: Id[]
  text_problem?: TextProblem
  last_writer?: ActorRef
  direction_condensed?: { text: string; from_hash: Sha256; job_id: Id }
  /** The shot list's staging (features/pt-storyboard-continuity.clan): who is where, how full the place is, the props'
   *  state, where the camera stands. At most 600 characters. */
  staging?: string
  /** The shot (same storyboard) this one continues from: its frame is drawn first. */
  continues_from?: Id
}
export interface Beat extends EntityBase {
  shot_id: Id
  rank: Rank
  at_s: number
  kind: BeatKind
  speaker?: string
  parenthetical?: string
  moment_id?: Id
  hands_off?: CrewId[]
  prose?: Prose
  text?: string
  last_writer?: ActorRef
}
export interface FrameEdit { op: string; params?: Record<string, unknown> }
/** A still version: a shot's frame, a frame made from a sketch area, a format size, or a version of a canvas
 *  picture (node; features/edit-canvas-pictures.clan), whose v1 is kind original (no crew made it). */
export interface Frame extends EntityBase {
  shot_id?: Id
  sketch_id?: Id
  size_id?: Id
  /** The canvas picture (pic or gen node id) this is a version of. */
  node?: SceneId
  /** A canvas picture's version: when it was made or picked; the picture shows the latest. */
  picked_at?: string
  version: number
  parent_id?: Id
  kind: 'generated' | 'mock' | 'edited' | 'original'
  asset: Sha256
  job_id?: Id
  /** Who made it; absent on a canvas picture's original. */
  crew?: CrewId
  model?: string
  provider?: MadeBy
  edits?: FrameEdit[]
  cropped_to?: { from: Aspect; to: Aspect }
  /** This version's layers (features/delayering.clan): asset stays the composite; never changed after Apply. */
  stack_id?: Id
  /** The frame a continuous move really reached in this shot (features/make-together-continuous.clan): "From the film".
   *  parent_id is the drawing it was made from; job_id the move. */
  from_film?: true
}
/** Where a take ends: on the next shot's storyboard frame (frame_id, the version it was sent), or nowhere given. */
export interface TakeEnd {
  kind: 'next_storyboard' | 'none'
  frame_id?: Id
  /** Where the take reached that frame (the job's landS): it is used up to that frame, retimed into its slot. */
  at_s?: number
  /** That frame's SSIM against the one given (the job's landScore). */
  score?: number
}
/** document generation.kind (features/make-and-edit.clan). */
export type GenerationKind = 'clip' | 'together' | 'change' | 'patch' | 'feel' | 'combine' | 'extend' | 'upload' | 'render'
export type GenerationDeltaField = 'camera.size' | 'camera.angle' | 'camera.movement' | 'camera.movement_speed' | 'camera.lens_mm' | 'words' | 'refs'
  | 'start_frame' | 'end_frame' | 'moment' | 'feel' | 'length' | 'model' | 'quality' | 'sources'
/** One thing a generation changed from its parent (document generationDelta). */
export interface GenerationDelta { field: GenerationDeltaField; shot_id?: Id; from?: unknown; to: unknown }
/** Where a shot is in a generation (a box made together). */
export interface GenerationSegment { shot_id: Id; in_s: number; out_s: number; by?: 'prompt' | 'detected' | 'human' }
export interface GenerationInputs {
  frames?: { role: 'start' | 'end' | 'still'; asset: Sha256; shot_id?: Id }[]
  refs?: { name?: RefName; asset: Sha256; role?: RefRole }[]
  words?: string
  camera?: Record<Id, Camera>
  model?: string
  quality?: ClipQuality
  size?: string
  length_s?: number
  sources?: { generation_id?: Id; asset: Sha256; in_s?: number; out_s?: number }[]
}
/** One generation, a take (document generation): everything Make produced, uploaded or rendered, each once. */
export interface Generation extends EntityBase {
  kind: GenerationKind
  parent_id?: Id
  delta?: GenerationDelta[]
  label?: string
  inputs?: GenerationInputs
  box_id?: Id
  shot_ids: Id[]
  segments?: GenerationSegment[]
  patched?: { in_s: number; out_s: number; job_id: Id; generation_id?: Id }[]
  asset?: Sha256
  duration_s?: number
  state: 'making' | 'ready' | 'failed'
  job_id?: Id
  provider?: MadeBy
  crew?: CrewId
  mock?: true
  end?: TakeEnd
  created_at: string
  by: PersonRef
}
/** The join into a timeline clip (document transitionIn): its overlap comes from the outgoing clip's footage
 *  after its out point. Absent: a cut. */
export interface TransitionIn { kind: 'cut' | 'dissolve' | 'dip_black' | 'dip_white'; s?: number }
/** One clip or text on a video's timeline (document timelineItem). */
export interface TimelineItem {
  track: 'V1' | 'V2' | 'text'
  start_s?: number
  source?: { generation_id?: Id; asset?: Sha256; in_s: number; out_s: number }
  follows?: { box_id?: Id; shot_id?: Id }
  fade_in_s?: number
  fade_out_s?: number
  transition_in?: TransitionIn
  speed?: number
  hold_s?: number
  opacity?: number
  words?: string
  style?: 'caption' | 'title' | 'super'
  from_s?: number
  to_s?: number
}
/** The person's own end card (document endCard), drawn by the relay as the locked last piece of V1. */
export interface EndCard { headline?: string; line: string; cta?: string; legal?: string; bg: string; logo_asset?: Sha256; s: number; transition_in?: TransitionIn }
/** How a shot joins the one before it (features/connected-video.clan): continue (same setup, action carries on),
 *  cut (new angle or place), match (new angle, same moment), dissolve or dip (asked for). by: Dex, or a person. */
export type SeamKind = 'cut' | 'continue' | 'match' | 'dissolve' | 'dip'
export interface Seam { kind: SeamKind; s?: number; by: 'crew' | 'human' }
/** How a video's shots join: as one film (runs), or shot by shot (each alone, as before). */
export type VideoJoin = 'film' | 'shots'
/** How a run is made: one take (pinned on its first frame, or from references), one clip per shot landing on
 *  the next frame on continue joins, or each shot alone. (Carry, phase C, is not in the contract yet.) */
export type RunMode = 'take' | 'take_refs' | 'frames' | 'alone' | 'continuous'
/** A run of shots made together (video.runs[id]). */
export interface VideoRun {
  shot_ids: Id[]
  mode: RunMode
  model: string
  state: 'planned' | 'running' | 'done' | 'failed'
  /** The take's one clip job (take, take_refs, continuous). */
  job_id?: Id
  planned_by: 'crew' | 'human'
  /** The person chose One take with cuts for this box: one generation with timed cuts, not one continuous move
   *  (features/make-together-continuous.clan; absent: continuous where the model and the frames allow). */
  cuts?: true
}
export interface Video extends EntityBase {
  title: string
  ratio: Ratio
  /** The video step's Claude decides switch: stored only as false (off); absent is on (features/pt-step-controls.clan). */
  claude_decides?: false
  target_s?: number
  /** The project's default quality for this video's clips (absent: standard). */
  quality?: ClipQuality
  pick?: Pick
  /** The cut (features/make-and-edit.clan): items keyed by id ({} when empty). It replaced edl. */
  timeline: Record<Id, TimelineItem>
  end_card?: EndCard
  /** features/connected-video.clan: absent means film when flags.connectedVideo is on. */
  join?: VideoJoin
  runs?: Record<Id, VideoRun>
}
export interface Render extends EntityBase { video_id: Id; version: number; parent_id?: Id; asset: Sha256; job_id: Id }
export interface Review extends EntityBase {
  target: { kind: 'frame' | 'generation' | 'render' | 'ref' | 'video'; id: Id }
  video_id?: Id
  render_id?: Id
  shot_id?: Id
  at_s?: number
  window?: NoteWindow
  region?: Region
  still?: Sha256
  chips?: string[]
  by: ActorRef
  state: 'open' | 'resolved'
  resolved_by_job?: Id
  fixed_in_render?: Id
  prose?: Prose
  text?: string
  last_writer?: ActorRef
  created_at: string
}
export interface Link extends EntityBase {
  from: LinkEndpoint; to: LinkEndpoint; role: LinkRole; label?: string
  /** A media file's link only (features/pt-media-inputs.clan, part 2): the part of the file that goes; absent: all of it. */
  window?: { in_s: number; out_s: number }
  /** A track link into a Film only (features/pt-media-inputs.clan, part 3): its start under the film (ad time; absent 0) and its one level (absent 0 dB). */
  start_s?: number; gain_db?: number
}
/** A solid reference key: one character or object. */
export interface KeyEntry extends EntityBase { key: Key; role: RefRole; library?: LibraryCopy }
/** A named reference: key_variant and its role's payload. */
export interface NamedRef extends EntityBase {
  key: Key
  variant: Variant
  role: RefRole
  label?: string
  asset?: Sha256
  swatches?: { hex: string; name?: string }[]
  font?: { family: string; use?: string; file?: Sha256 }
  rule?: { kind: 'do' | 'dont' | 'tone'; text: string; page?: number }
  document_id?: Id
  /** The canvas node the name sits on. */
  node?: SceneId
  library?: LibraryCopy
  named_at?: string
}
/** A text on the canvas (texts[id]; features/canvas-text.clan): its words and its canvas element. Linked into a node, its words are the node's input words. */
export interface CanvasText extends EntityBase {
  /** The canvas element that is this text (a sceneId). */
  node: string
  words: string
}
/** A picture a person marked final (finals[id]; features/prod-assets-route.clan): the exact picture by hash,
 *  and what it is of. A size or a picture keeps one; a final stands until unmarked. */
export interface Final extends EntityBase {
  /** frame: a frame version (frames[id]); size: sizes[id]; picture: a canvas picture with no versions (its node id). */
  of: { kind: 'frame' | 'size' | 'picture'; id: string }
  asset: Sha256
  /** The version shown when it was marked. */
  version?: number
  /** A size's format set, format and lane, copied when it was marked. */
  set_id?: Id
  format?: FormatRef
  channel?: FormatChannel
  at: string
  by: PersonRef
}
export interface DocDocument extends EntityBase {
  title: string
  file_name: string
  asset: Sha256
  pages: number
  excerpt?: string
  read: { state: 'unread' | 'reading' | 'read' | 'failed'; pages_read: number }
}
/** A Video file or an Audio file node (document.schema media; features/pt-media-inputs.clan). */
export type MediaKind = 'video' | 'audio'
export interface MediaFile extends EntityBase {
  kind: MediaKind
  title: string
  file_name: string
  asset: Sha256
  /** Its length, measured in the browser as it was added. */
  duration_s: number
  /** Whether it has words that matter: the person's answer, or true once linked as a voice. Absent: not said. */
  has_speech?: boolean
  /** Asked once whether it has words that matter, and answered (or Later): not asked again. */
  asked?: boolean
  /** An audio file's loudness in even steps (0-100), its waveform. */
  levels?: number[]
  /** A video's stills from its read, in time order. */
  stills?: { asset: Sha256; at_s: number }[]
  /** A video's card from its read (at most 600 characters). */
  card?: { text: string }
  /** The words in it that matter, typed by the person. */
  words?: { text: string }
  read: { state: 'unread' | 'reading' | 'read' | 'failed' }
}
/** A brief's spine (common.schema.json#/$defs/briefSpine; features/brief-node.clan): what every agent reads. */
export interface BriefSpine {
  insight?: string
  proposition?: string
  audience?: string
  tone?: string
  feel?: string
  mandatories?: string[]
  donts?: string[]
  format?: string
  /** Budget & scope (UAT 2026-12-21 R13): read by the set planner only. */
  scope?: string
  /** The brief's open questions: unknowns, never facts (read by the set planner only). */
  open_questions?: string[]
  /** The brief's reference pictures as words, "<role>: <caption>" (R15; read by the set planner only). */
  pictures?: string[]
}
export type BriefSpinePart = keyof BriefSpine
export const BRIEF_SPINE_PARTS: readonly BriefSpinePart[] = ['insight', 'proposition', 'audience', 'tone', 'feel', 'mandatories', 'donts', 'format', 'scope', 'open_questions', 'pictures']
/** One labelled part of the whole brief (common.schema.json#/$defs/briefWhole; features/producer-whole-brief.clan). */
export interface BriefWholePart { path: string; label: string; text: string; confidential?: true; cut?: true }
/** The whole brief in words, every part not marked Internal only, at most 40,000 characters (read by the Set's Producer only). */
export interface BriefWhole { parts: BriefWholePart[]; cut?: true }
/** One of the brief's own pictures (Brief Maker reference_assets), as a link by hash: never bytes. */
export interface BriefPicture { sha256: Sha256; label: string; caption?: string; role?: string; media_type: string }
/** Where a Brief node was taken from (as the OS keeps a link: clan_sdk Attached). */
export interface BriefSource {
  document_id: string
  /** A route node: Territories, or an Ideation board (its campaigns are routes of the same shape); a Research node: the Research Tool. */
  app_id: 'ie.napkin.brief-maker' | 'ie.napkin.territories' | 'ie.napkin.ideation' | 'ie.napkin.campaign-research'
  /** sha256 of the brief's shared/data.yaml as taken (a route node: of the Territories document). */
  data_sha256: Sha256
  /** Production's own copy counter: 1 when linked, one more on each update taken. Not the brief's version. */
  taken: number
  /** The brief's version as Brief Maker says it: the approvals count (at least 1), as of the copy taken. */
  version: number
  at: string
  how: 'link' | 'spinoff'
  /** A newer version the person chose not to take. */
  kept?: Sha256
}
/** One picture of a route, held by link: its hash and the rights the Territories document stated (absent: unstated, read "Rights to supply"). Never bytes. */
export interface RoutePicture { sha256: Sha256; caption?: string; rights?: 'generated' | 'own' | 'licensed'; final?: boolean }
/** The route a Territories node holds (features/territories-spinoff-out-production.clan): frozen words, never edited here. */
export interface RouteCopy {
  /** The route's id in the Territories document. */
  id: string
  /** The Territories document's version when the route was sent (its Greenlight approvals, at least 1). */
  version?: number
  name: string
  thought: string
  why?: string
  words?: string[]
  /** Hex colours, in the order the route gives them. */
  palette?: string[]
  /** What the route must not be (its risks). */
  not?: string[]
  pictures?: RoutePicture[]
  /** Sketches the route holds (palette drawings, not pictures) and touchpoints with no picture yet. */
  mockups?: number
  gaps?: number
}
/** One line of a Research node's report and what it rests on ('F3 · 2 pins'). */
export interface ResearchLine { text: string; tag?: string }
/** A Research node's copy (features/pt-upstream-node-open.clan): the Research Tool's report as it said it, frozen. Words only: never
 *  the facts, their sources or pins; rejected findings are counted, never copied. */
export interface ResearchCopy {
  client?: string
  headline?: string
  headline_tag?: string
  summary?: ResearchLine[]
  ask?: { label: string; value: string; said?: string; wide?: boolean }[]
  findings?: { n: number; statement: string; status: 'verified' | 'proposed'; confidence?: 'high' | 'medium' | 'low' }[]
  rejected?: number
  sections?: { eyebrow?: string; title: string; claims?: ResearchLine[]; gaps?: { text: string; note?: string }[] }[]
  not_researched?: string[]
  pins?: number
}
/** A Territories node is a Brief node that also holds a route: it carries the brief and research it was made from. */
export interface RouteCarries { brief?: { title: string; v: number }; research?: { title: string } }
/** A Brief node: a Brief Maker brief's spine, frozen at the version taken. Read-only in Production. */
/** A Brand Clan's published Brand Bible as a Brand Clan node takes it (docs/contracts/brand-clan.md section 8). */
export interface BrandBible {
  visual?: { logos?: { id: string; variant?: string; asset?: string; label?: string }[]; colours?: { id: string; name?: string; hex: string; role?: string }[]; typography?: { id: string; family: string; role?: string; use?: string; weight?: string }[] }
  voice?: { tone?: string; rules?: { id: string; text: string; kind?: 'do' | 'dont' | 'tone' | string }[] }
  imagery?: { style?: string; bans?: string[] }
}
/** A Brand Clan node (Brand Clan phase 2, DESIGN 4a): one of the client's Brand Clans, frozen at the version taken. */
export interface BrandClanNode extends EntityBase {
  title: string
  client?: { id: string; name?: string }
  source: { document_id: string; path: string; app_id: 'ie.napkin.brand'; version: number; at: string; how: 'default' | 'pick'; kept?: number }
  bible: BrandBible
  /** The Brand Clan's logo as a project picture (assets[sha256]): the end card's and the sizes' when linked and there is no Brand board logo. */
  logo?: { sha256: Sha256; w: number; h: number }
}
export interface BriefNode extends EntityBase {
  title: string
  source: BriefSource
  spine: BriefSpine
  /** The whole brief in words, frozen with the spine (features/producer-whole-brief.clan): read by the Set's Producer only. */
  whole?: BriefWhole
  /** The brief's own pictures, by hash (features/producer-whole-brief.clan): fetched from Napkin when they go. */
  pictures?: BriefPicture[]
  /** Spine parts made from brief parts marked Confidential: never in Napkin's own records. */
  confidential?: BriefSpinePart[]
  /** Territories node: the route this node is (a frozen copy), its spine the brief it carries. Absent: a Brief Maker brief. */
  route?: RouteCopy
  carries?: RouteCarries
  /** A Research node: the Research Tool's report, frozen; its spine is empty and it is never the node's brief. */
  research?: ResearchCopy
}
export interface FormatSet extends EntityBase {
  /** picture: a canvas picture node (its id is the node's). asset, w, h: the master's picture when the set was made. */
  master: { kind: 'frame' | 'ref' | 'render' | 'video' | 'picture'; id: string; asset?: Sha256; w?: number; h?: number
    /** The master split into layers (features/delayering.clan): the stack every relaid size reads. */
    stack_id?: Id }
  pack: { pack_id: string; pack_version: string; client_id?: string }
  plan?: { kind: 'pack' | 'plan'; id: string; lengths_s?: number[] }
  protect?: { boxes?: ProtectBox[]; generations?: Record<Id, ProtectBox[]>; keep_middle?: boolean }
  copy?: { line?: string; legal?: string; supers?: string[] }
  /** A film's shots made again for a shape, keyed `<generation id>@<w>x<h>`. */
  reframes?: Record<string, Reframe>
  /** The size planner the person chose for this set (features/art-director.clan, decision A); absent: the agency's default. */
  planner?: SizePlanner
}
export interface Size extends EntityBase {
  set_id: Id
  rank: Rank
  format: FormatRef
  aspect: Aspect
  delivery: DeliveryPx
  bleed_mm?: number
  safe_area?: SafeArea
  method: SizeMethod
  media: 'image' | 'video'
  asset?: Sha256
  job_id?: Id
  /** Absent: not made yet. */
  status?: 'making' | 'ready' | 'look' | 'stale'
  locked?: boolean
  /** The master's asset it was made from. */
  from_asset?: Sha256
  /** The part of the master it shows, in the master's pixels. */
  crop?: PxBox
  crop_by?: 'rule' | 'person'
  layers?: Partial<Record<TypeLayerKind, TypeLayerOverride>>
  length_s?: number
  edl?: SizeEdlWindow[]
  /** A cutdown's beat plan: every shot of the master, kept or dropped. */
  beats?: SizeBeat[]
  checks?: Partial<Record<FormatCheckCode, FormatCheck>>
  /** The picture before its type layers: Edit type draws on it again for free; Export at full size upscales it. */
  plate?: Sha256
  /** Edited by hand in the image editor: the version (a frame with size_id) the plate is now. Update sizes and the
   *  other remakes leave it alone unless the person says so; cleared when the size is made again from the master. */
  edited?: { frame: Id; by?: PersonRef; at: string }
  /** The size planner's plan (features/art-director.clan, slice C): the plan in words for the Booth, the method and model,
   *  the scene words, where the line, the logo and the product go; by claude or the rules. notes: Redo with words. */
  plan?: { words: string; method: SizeMethod; model?: string; scene?: string; boxes?: PlanBoxes; legalOff?: boolean; product?: ProductPlace; relayout?: RelayoutPlan; notes?: string; by: 'claude' | 'rules'; at: string }
  /** person: the person chose the method over the plan's (features/delayering.clan, owner Q3), so a new plan keeps it. */
  method_by?: 'plan' | 'person'
  /** Facts measured when the picture landed (Jude reads them): type layers the relay drew, and how far its look is from the master's (0-1). */
  render?: { drawn?: number; look?: number; product?: 'kept' | 'restored' | 'changed' }
  /** The delivery-size file Export at full size made, for the asset it was made for (from). */
  full?: { asset?: Sha256; job_id?: Id; from: Sha256; scale?: 4 | 8 }
  /** method relayout (features/delayering.clan): how this size shows its master's layer stack. */
  placed?: Placement
}
export interface Check extends EntityBase {
  target: Target
  crew: 'jude'
  job_id?: Id
  result: 'pass' | 'flag'
  reason_code: string
  rule_ref?: Id
  /** A flag against a linked brief (reason_code brief_mandatory or brief_dont). */
  brief_id?: Id
  note: string
  ignored?: { by: PersonRef; at: string }
}
export interface AskAnswer { option_id?: string; text?: string; by: PersonRef; at: string }
export interface Ask extends EntityBase {
  question: Question
  node: LinkEndpoint
  job_id?: Id
  crew: CrewId
  state: 'open' | 'answered' | 'withdrawn'
  answers: AskAnswer[]
}
export interface Suggestion extends EntityBase {
  target: { kind: 'scene' | 'shot' | 'beat'; id: Id }
  crew: 'skye'
  job_id: Id
  for: PersonRef
  base_hash: Sha256
  /** How the draft is meant to land: `draft` is a whole-block insertion (Keep / Discard, no word-diff);
   *  `revise` is a rewrite shown as a word-diff (Keep / Keep mine). Absent reads as `revise`. */
  mode?: WriteMode
  proposed: {
    prose: Prose
    text: string
    /** A shot's new length, applied on Keep in the same step. */
    duration_s?: number
    /** Beats Keep adds to the shot in the same step. */
    new_beats?: { kind: BeatKind; at_s: number; speaker?: string; moment_id?: Id; prose: Prose }[]
  }
  note: string
  state: 'open' | 'kept' | 'dropped' | 'stale'
  decided_by?: PersonRef
}
export interface SpinIn extends EntityBase {
  source: { document_id: string; app: string; title?: string }
  plan: { kind: 'script' | 'ref' | 'document' | 'brand'; title: string; note?: string }[]
  state: 'waiting' | 'brought_in' | 'dismissed'
  decided_by?: PersonRef
}
export interface JobInputRow {
  kind: 'ref' | 'sketch' | 'text' | 'note' | 'ink' | 'document' | 'brand' | 'frame' | 'generation' | 'render' | 'board' | 'group' | 'brief' | 'media'
  ref?: Id
  link_id?: Id
  used_as: string
  included: boolean
  confirmed?: boolean
  text?: string
}
export interface DocJob extends EntityBase {
  op: Op
  state: JobState
  node: LinkEndpoint
  purpose?: string
  started_by: PersonRef
  tenant_id: TenantId
  nonce: string
  crew: CrewId
  inputs?: JobInputRow[]
  region?: Region
  text?: string
  chips?: string[]
  ask_id?: Id
  parent_ids: Id[]
  input_hashes: Sha256[]
  outputs?: Sha256[]
  director?: AgentBlock
  cost?: Cost
  error?: ContractError
  stopped_by?: PersonRef
  provider?: MadeBy
  model?: string
  remote_id?: string
  created_at: string
  updated_at?: string
}
export interface StaleMark extends EntityBase { target: Target; caused_by: Target; reason: string; marked_at?: string }
export type ExportKind = 'ad_mp4' | 'bundle_zip' | 'media_zip' | 'clan_bundle' | 'script_pdf' | 'script_fountain' | 'storyboard_pdf' | 'sizes_zip'
export interface ExportEntry extends EntityBase { kind: ExportKind; asset: Sha256; job_id?: Id; created_at: string }

export interface Project { id: Id; tenant_id: TenantId; client_id?: string; title: string; created_by: PersonRef; created_at: string }

/** Every entity map of the document, by name. */
export interface EntityMaps {
  boards: Record<Id, Board>
  sketches: Record<Id, Sketch>
  scripts: Record<Id, Script>
  scenes: Record<Id, Scene>
  storyboards: Record<Id, Storyboard>
  shots: Record<Id, Shot>
  beats: Record<Id, Beat>
  frames: Record<Id, Frame>
  videos: Record<Id, Video>
  generations: Record<Id, Generation>
  renders: Record<Id, Render>
  reviews: Record<Id, Review>
  links: Record<Id, Link>
  keys: Record<Id, KeyEntry>
  refs: Record<Id, NamedRef>
  documents: Record<Id, DocDocument>
  /** Optional: a document made before texts could be linked has none (contracts README item 20). */
  texts?: Record<Id, CanvasText>
  /** Optional: a document made before the Brief node has none (features/brief-node.clan). */
  briefs?: Record<Id, BriefNode>
  brand_clans?: Record<Id, BrandClanNode>
  /** Optional: the pictures marked final (features/prod-assets-route.clan); a document made before it has none. */
  finals?: Record<Id, Final>
  format_sets: Record<Id, FormatSet>
  sizes: Record<Id, Size>
  checks: Record<Id, Check>
  asks: Record<Id, Ask>
  suggestions: Record<Id, Suggestion>
  spin_ins: Record<Id, SpinIn>
  jobs: Record<Id, DocJob>
  stale: Record<Id, StaleMark>
  exports: Record<Id, ExportEntry>
  /** Optional: picture layer stacks and their layers (features/delayering.clan); a document made before them has none. */
  layer_stacks?: Record<Id, LayerStack>
  stack_layers?: Record<Id, StackLayer>
  /** Optional: Video file and Audio file nodes (features/pt-media-inputs.clan); a document made before them has none. */
  media?: Record<Id, MediaFile>
  /** Optional: Sets (features/set-contracts.clan); a document made before them has none. */
  sets?: Record<Id, SetEntity>
}
export type MapName = keyof EntityMaps
export const MAP_NAMES: readonly MapName[] = ['boards', 'sketches', 'scripts', 'scenes', 'storyboards', 'shots', 'beats', 'frames', 'videos', 'generations', 'renders', 'reviews',
  'links', 'keys', 'refs', 'documents', 'texts', 'briefs', 'brand_clans', 'finals', 'format_sets', 'sizes', 'checks', 'asks', 'suggestions', 'spin_ins', 'jobs', 'stale', 'exports',
  'layer_stacks', 'stack_layers', 'media', 'sets']

export interface ProductionDocument extends EntityMaps {
  contract_version: ContractVersion
  app: 'production-tool'
  project: Project
  /** What the project was spun off from (os-layer §5.2). Host-written, read-only. */
  upstream?: Record<string, Record<string, unknown>>
  /** The host's projection of facts, findings and sources (os-layer §5). Host-written, read-only; kept on save. */
  projection?: Record<string, unknown>
  assets: Record<Sha256, DocAsset>
}

// ── customdata.schema.json ──────────────────────────────────────────────────

export type GenOp = 'generate' | 'view' | 'region_edit' | 'resize'

export type CustomData =
  | { kind: 'pic'; id: Id; asset: Sha256 }
  | { kind: 'drawn'; id: Id; asset: Sha256 }
  | { kind: 'note'; id: Id }
  | { kind: 'gen'; id: Id; op: GenOp; parentIds: Id[]; state: JobState; asset?: Sha256; view?: View; shape?: string; mock?: boolean }
  | { kind: 'provenance'; from: Id; to: Id }
  | { kind: 'board' | 'sketch' | 'script' | 'storyboard' | 'video' | 'link' | 'document' | 'media' | 'format_set' | 'suggestion' | 'set'; id: Id }

// ── set.schema.json, set-plan.schema.json (features/set-contracts.clan) ─────
// The plan's own shapes are generated from production-tool/set-engine/src/plan/schema.ts into
// contracts/set-plan.schema.json; here they are typed only as far as the web reads them.

/** An item of a set: its key is its id, rank orders it; its fields are its kind's (set-kit.json). */
export interface SetItem { kind: string; rank: string; name?: string; pinned?: boolean | string[]; [field: string]: unknown }
export interface SetCamera { rank: string; name?: string; pos?: [number, number, number]; look?: [number, number, number]; fov?: number; plan?: boolean; attach?: string; [field: string]: unknown }
export interface SetMove { rank: string; name?: string; keys: { t: number; pos: [number, number, number]; look?: [number, number, number]; fov?: number }[]; [field: string]: unknown }
/** A drawing under the plan (set-plan.schema.json $defs.site underlay; features/set-underlay.clan): a reference picture
 *  laid on the ground in the room's Plan view. px: its pixels when picked; m_per_px: metres of ground per pixel; at: its
 *  middle on the site; yaw: its turn, as an item's; cal: the two points clicked (its pixels) and the real length between. */
export interface SetUnderlay {
  ref: Id; px: [number, number]; m_per_px: number; at: [number, number]; yaw?: number
  opacity?: number; hidden?: boolean; locked?: boolean
  cal?: { a: [number, number]; b: [number, number]; m: number }
}
export interface SetSite { w: number; d: number; use?: 'outdoor' | 'stand'; underlay?: SetUnderlay }
/** relay-api setPlan.refs[].sitePlan: where the set's site drawing lies on the ground. */
export interface SetSitePlan { mPerPx: number; px: [number, number]; at: [number, number]; yaw: number; calibrated: boolean; part?: boolean }
// What a set's job needs, and what it was read from (set.schema.json; features/producer-reads-all.clan).
export const SET_STAGES = ['site', 'ground', 'structures', 'inside', 'people', 'cameras'] as const
export type SetStage = (typeof SET_STAGES)[number]
export type SetSourceKind = 'brief' | 'document' | 'research' | 'route' | 'note' | 'drawing' | 'picture'
type Ground = [number, number]
/** What a line says of the thing itself: how many, how big, where on the ground. */
export interface SetNeedFacts {
  kind?: string; count?: number; w?: number; d?: number; h?: number; qty?: number; unit?: 'm' | 'm²'
  at?: Ground; places?: Ground[]; points?: Ground[]; on?: string
}
export type SetNeedStatus = 'met' | 'partly' | 'missing' | 'unknown'
/** One line of what the job needs (set.schema.json $defs.requirement). */
export interface SetRequirement extends SetNeedFacts {
  rank: string; what: string; type: 'need' | 'rule' | 'cannot' | 'conflict'; stage: SetStage; basis: 'stated' | 'measured' | 'assumed'
  sources?: { name: string; where?: string; says?: string }[]
  why?: string
  /** conflict: the line it is about, what each source says, and whether the person picked. */
  about?: string
  options?: { says: string; source?: string; count?: number; w?: number; d?: number; h?: number }[]
  settled?: boolean
  /** The person wrote or changed it: a new reading leaves it as it is. */
  edited?: boolean
  /** The items that stand for it. */
  items?: string[]
  /** The model's judgement of a line nothing can measure, for the plan with this hash only. */
  judged?: { status: SetNeedStatus; why?: string; plan: string }
}
export interface SetSourceRead { name: string; kind: SetSourceKind; state: 'read' | 'part' | 'not_read'; size?: string; about?: string; why?: string }
export interface SetReading { at: string; key?: string; sources: SetSourceRead[]; questions?: string[]; built?: SetStage[] }
/** A line as the Producer reads it (relay-api setPlan.requirements). */
export interface SetNeedLine extends SetNeedFacts { id: string; what: string; type?: SetRequirement['type']; stage?: SetStage; basis?: SetRequirement['basis']; from?: string; items?: string[]; gap?: string }
/** What one source says (relay-api SetFinding): places are fractions of the picture it was seen on. */
export interface SetFinding {
  what: string; type: 'need' | 'rule' | 'cannot'; stage: SetStage; basis: SetRequirement['basis']
  kind?: string; count?: number; w?: number; d?: number; h?: number; qty?: number; unit?: 'm' | 'm²'; where?: string
  picture?: number; box?: [number, number, number, number]; line?: [number, number][]; spots?: [number, number][]
}
export interface SetGroup { ids: string[]; what?: string; type?: SetFinding['type']; stage?: SetStage; conflict?: string; why?: string }
/** A build phase as the set keeps it (set-plan.schema.json $defs.phaseEntry; features/set-phases.clan): its key is its
 *  id, rank orders it. */
export interface SetPhase { rank: string; name: string; start?: string; end?: string; note?: string }
/** A phase in a list (a proposal's, the room's): its id and its fields, in order. */
export interface SetPhaseRow { id: string; name: string; start?: string; end?: string; note?: string }
/** A proposal's camera changes (set-plan.schema.json $defs.patch cameras). */
export interface SetCameraOps {
  set?: Record<string, Record<string, unknown>>
  add?: (Record<string, unknown> & { id: string })[]
  remove?: string[]
  why?: Record<string, string>
}
/** The plan the engine reads and set_plan sends (set-plan.schema.json). */
export interface SetPlan {
  name?: string; version?: number; title?: string; note?: string; style?: string
  site: SetSite
  items: Record<string, SetItem>
  cameras?: Record<string, SetCamera>
  camera_paths?: Record<string, SetMove>
  phases?: Record<string, SetPhase>
}
/** A Set (set.schema.json $defs.set): its v is the version a proposal names. */
export interface SetEntity extends EntityBase {
  name: string
  engine: { plan_form: number; kit: number }
  site: SetSite
  items: Record<string, SetItem>
  cameras?: Record<string, SetCamera>
  camera_paths?: Record<string, SetMove>
  /** The build phases, keyed by id and ordered by rank; absent: the defaults (features/set-phases.clan). */
  phases?: Record<string, SetPhase>
  /** The stills a camera made that became refs, keyed by the camera's id. */
  views?: Record<string, { ref: Id; at: string }>
  made_by?: { job: Id }
  /** What the job needs, keyed by id, and what it was read from (features/producer-reads-all.clan). */
  requirements?: Record<string, SetRequirement>
  reading?: SetReading
}
/** What a proposal or a fix changes (set-plan.schema.json $defs.patch): a why per item. */
export interface SetPatch {
  set?: Record<string, Record<string, unknown>>
  add?: (Omit<SetItem, 'rank'> & { id: string })[]
  remove?: string[]
  why?: Record<string, string>
  /** The site's new sides; a scale of everything about a point; the whole list of phases; camera changes (added
   *  2026-12-22, features/set-phases.clan; additive). */
  site?: { w?: number; d?: number }
  scale?: { by: number; about?: [number, number] }
  phases?: SetPhaseRow[]
  cameras?: SetCameraOps
}
export interface SetProposal extends SetPatch { base_version: number }
export type SetIssueLevel = 'error' | 'warn' | 'info'
/** One of the engine's findings (set-plan.schema.json $defs.issue). id and ids are data, never prompt text. */
export interface SetIssue { check: string; id: string; msg: string; level: SetIssueLevel; ids?: string[]; fix?: string; fix_patch?: SetPatch; field?: string; count?: number; [detail: string]: unknown }
/** relay-api JobInput.setPlan. */
export interface SetPlanInput {
  step: 'site' | 'units' | 'people' | 'change' | 'read' | 'merge' | 'check'
  base_version: number
  plan: SetPlan
  issues?: SetIssue[]
  words?: string
  views?: AssetRef[]
  refs?: { role: RefRole; name?: string; asset: AssetRef; sitePlan?: SetSitePlan; from?: 'brief' }[]
  /** features/producer-reads-all.clan: change's stage and lines; read's source; merge's findings; check's lines. */
  stage?: SetStage
  requirements?: SetNeedLine[]
  reading?: { kind: SetSourceKind; name: string; part?: string; text?: string; file?: AssetRef }
  findings?: { id: string; source: string; what: string; says?: string; kind?: string; type?: SetFinding['type']; stage?: SetStage }[]
}
/** relay-api Job.setPlan: by rules when Claude was off or its answer failed a check (then maybe no proposal). */
export interface SetPlanResult {
  proposal?: SetProposal
  words: string
  by: 'claude' | 'rules'
  /** The answer's changes the relay left out, each with its reason (at most 20; added 2026-12-21, additive). */
  dropped?: string[]
  /** features/producer-reads-all.clan: the items a change says stand for each line; a read's, a merge's and a check's answer. */
  meets?: Record<string, string[]>
  read?: { about?: string; unread?: string; cached?: boolean }
  findings?: SetFinding[]
  groups?: SetGroup[]
  questions?: string[]
  judged?: { id: string; status: SetNeedStatus; why: string; items?: string[] }[]
}

// ── relay-api.schema.json ───────────────────────────────────────────────────

/** GET /me: who the relay's identity seam says is asking; 401 when no one. */
export interface Me {
  participantId: string
  handle: string
  /** The person's display name, when Napkin Studio knows it. */
  name?: string
  /** The person's agency (the tenant's name). */
  team: string
  /** The agency's workspace: the tenant id (a UUID). */
  workspace: string
  /** The agency the person signed in under (features/os-sign-in.clan). */
  tenant: { id: string; agency: string }
  /** Where the agency's material may go (features/tenant-limits.clan). */
  allow: Allow
  /** Remaining today, per quota class, while the agency's daily quotas are on; null while off (the default). */
  quotas: { image: number; video: number; render: number } | null
  /** Only while flags.dogfood is on: whether this person has read the beta notice. */
  dogfood?: { consented: boolean }
}

/** One of the agency's Production projects: a library document (GET /api/t/{t}/library). */
export interface SavedProject {
  /** The library document's id. */
  id: Id
  name?: string
  savedAt: string
  bytes: number
  /** SHA-256 (hex) of the saved .clan, the version; '' when the listing did not say (the library lists none). */
  etag: string
  client?: { id: string; name: string } | null
}

export interface UploadRequest { sha256: Sha256; mime: Mime; bytes: number }
export interface UploadResponse {
  exists: boolean
  putUrl?: string
  /** Headers the PUT carries besides Content-Type, as given (x-amz-checksum-sha256: features/tenant-limits.clan). */
  putHeaders?: Record<string, string>
  url: string
}

/** An image input: a named ref (name = key_variant) or an unnamed canvas node. The relay makes the wire tags. */
/** A job's input picture, one it was asked to send (JobInput.refs: every one required). */
/** `about`: what the picture shows in words the web knows (a Set view's shot, note and the set items in frame; relay-api
 *  JobInput.refs[].about, added 2026-12-21): the Director pairs a view with a shot by it, never by its number. */
export interface JobInputRef { id: Id; name?: RefName; role: RefRole; label?: string; about?: string; kind: 'drawing' | 'picture' | 'generated'; asset: AssetRef }
/** A candidate nobody asked for (JobInput.offered; features/pt-claude-picks.clan): Claude reads its card and adds it only
 *  with a reason (director output `added`). `from`: where it came from, in words. */
export interface JobOfferRef extends JobInputRef { from: string }

/** A reference the director sent beyond those asked for (director.schema.json `added`): its wire tag and why. */
export interface DirectorAddition { name: string; why: string }
/** What the relay says did not go of the offered pictures (director.schema.json `left`; features/pt-claude-picks.clan). */
export interface DirectorLeft { count: number; uncarded?: string[] }

export type Strength = 'adhere' | 'flex' | 'reimagine'

/** A shot as a job sends it (relay-api JobShot). */
export interface JobShot {
  id: Id
  kind: 'shot' | 'end_card'
  duration_s: number
  camera: Camera
  action: string
  direction?: string
  direction_condensed?: string
  refs: Subject[]
  beats?: PlannedBeat[]
  /** The shot's staging (features/pt-storyboard-continuity.clan), with flags.storyboardContinuity. */
  staging?: string
}

/** imagery (features/claude-layer.clan): a brand's imagery bans and imagery style, kept apart from its voice so picture
 *  ops read them first. */
export interface JobContext { kind: 'note' | 'document' | 'brand_rule' | 'imagery' | 'palette' | 'typography' | 'media'; title?: string; text: string }
/** What one step's agent reads of the words linked to a job (common opReads; features/pt-context-budgets.clan): the brief's
 *  characters and its parts (whole first, then sharing what is left), the context's characters and its kinds in order, and
 *  whether it paints (an image or a video: on-screen copy is taken out of what it reads, except on an end card). */
export interface OpRead {
  /** entire (features/producer-whole-brief.clan): the characters of the whole brief it reads besides; absent: never sent it. */
  brief: { chars: number; entire?: number; whole: BriefSpinePart[]; share: BriefSpinePart[] }
  context: { chars: number; kinds: JobContext['kind'][] }
  paints?: boolean
  /** The most candidates one job of this op offers Claude (JobInput.offered; features/pt-claude-picks.clan); absent: none. */
  offers?: number
}
/** Keyed by op, plus edit_plan (the edit planner: a region_edit with input.editPlan). */
export type OpReads = Partial<Record<Op | 'edit_plan', OpRead>>

export interface JobBrief { title: string; spine: BriefSpine; whole?: BriefWhole; route?: JobRoute }
/** The route a job on a Territories node reads: words and palette, its pictures by hash with their rights. */
export interface JobRoute { name: string; thought: string; why?: string; words?: string[]; palette?: string[]; not?: string[]; pictures?: { sha256: Sha256; rights: string }[] }

export interface JobInput {
  text?: string
  /** region_edit: the Image editor's Remove. No words: the relay writes the removal (relay-api input.remove). */
  remove?: true
  chips?: string[]
  refs?: JobInputRef[]
  /** Candidates nobody asked for, up to 40 (features/pt-claude-picks.clan; jobs/candidates.ts). */
  offered?: JobOfferRef[]
  view?: View
  /** view: who or what the source shows, from its front's reference (features/pt-canvas-r1.clan). */
  subject?: { role: RefRole; name?: string; label?: string }
  script?: string
  targetS?: number
  /** shot_list: exactly this many drawn shots, the end card not counted (features/pt-step-controls.clan). */
  shotCount?: number
  /** shot_list: false keeps to the script's own moments, no coverage shots; absent is true. */
  addShots?: boolean
  shot?: JobShot
  shots?: JobShot[]
  previousFrame?: AssetRef
  anchorFrame?: AssetRef
  /** frame_edit with mode redraw: a neighbouring shot's frame that was itself redrawn; its people are kept
   *  (Dex's @cast; features/frame-edit-or-redraw.clan, 2026-11-17). */
  castFrame?: AssetRef
  image?: AssetRef
  region?: Region
  mask?: AssetRef
  video?: AssetRef
  atS?: number
  feel?: { strength?: Strength }
  ratio?: Ratio
  aspect?: Aspect
  delivery?: DeliveryPx
  safeArea?: SafeArea
  context?: JobContext[]
  /** The brief in the node's scope, its spine only (features/brief-node.clan). Absent: no brief. */
  brief?: JobBrief
  /** stitch: the takes in cut order. inS/outS: the edl item's in and out points; transition: the join into this
   *  clip (features/connected-video.clan; absent: a cut). */
  clips?: { asset: AssetRef; trimS?: number; inS?: number; outS?: number; transition?: StitchTransition; endCard?: boolean; fit?: StitchFit }[]
  /** clip: the frame the clip ends on (features/connected-video.clan; a model without lastFrame gets 400). */
  lastFrame?: KeyframeRef
  /** clip, mode continuous (features/make-together-continuous.clan): each shot's storyboard frame in shot order; how the first
   *  segment starts (pin: on frame 1; refs: frames 1 and 2 as references, made again pinned when it drifts); an earlier move
   *  made again from segment N. */
  continuous?: ContinuousInput
  /** clip, a take: where each shot after the first starts and what happens in it. */
  cuts?: TakeCutPlan[]
  /** clip: how it is made (absent: alone, as before). */
  mode?: ClipJobMode | FrameEditMode
  /** clip_patch: the note's window. clip with mode redo_window: one shot's window of a take (source, the take's
   *  video) made again, landing on its out still when withLast (the next join is a continue). */
  window?: NoteWindow | RedoWindow
  /** write: what Skye drafts or rewrites (features/script-editor.clan). */
  write?: WriteInput
  /** Change: the new answer to the parent job's question. */
  answer?: JobAnswer
  /** upscale: how many times each side grows (features/image-editor.clan; 8 for Export at full size). */
  scale?: 2 | 4 | 8
  /** upscale for delivery (Export at full size, with delivery): the size's type layers, drawn by the relay. */
  layers?: TypeLayer[]
  /** resize: one size of a format set (features/campaign-formats.clan). */
  resize?: ResizeInput
  /** cutdown: a length or shape of the film from the same takes (phases 5 and 6). */
  cutdown?: CutdownInput
  /** stitch in timeline mode: the video's timeline as one compiled plan (never with clips). */
  timeline?: TimelinePlan
  /** region_edit: one step of an edit plan (Job.editPlan), run on the passthrough director (features/claude-layer.clan). */
  planned?: { planJobId: Id; step: number }
  /** region_edit, step plan: two to eight masks with their words, planned in one free call. */
  editPlan?: EditPlanRequest
  /** read: the file Nell reads (application/pdf or text/plain). */
  document?: { asset: AssetRef; fileName: string; title?: string }
  /** Video and audio files the person brought (features/pt-media-inputs.clan); a read takes exactly one. */
  media?: JobMedia[]
  /** delayer (features/delayering.clan): split a picture the agency holds, or read a split job's layers. */
  delayer?: DelayerInput
  /** frame, picture check (features/pt-producer.clan; relay picture_check.v1): Claude looks at a picture; nothing is made.
   *  kind storyboard (features/pt-storyboard-continuity.clan): Claude looks at a storyboard's frames in order. */
  check?: CheckInput | StoryboardCheckInput
  /** set_plan (features/set-contracts.clan): what the Set agent is asked. */
  setPlan?: SetPlanInput
}

/** relay-api JobInput.check: the picture, what it should show, the references it should match. */
export interface CheckInput {
  picture: AssetRef
  kind: 'reference' | 'frame'
  /** Who (@names), where, what happens, the light: at most 4000 characters. */
  expect: string
  refs?: JobInputRef[]
  /** The first check's problems, on the check after a picture was made again. */
  previous?: { problems: string[] }
  /** A frame: the frame before it, which it should follow on from (features/pt-storyboard-continuity.clan). */
  before?: AssetRef
  /** A frame: its shot's staging. */
  staging?: string
}
/** relay-api JobInput.check of kind storyboard (features/pt-storyboard-continuity.clan): every frame in shot order (at most
 *  12), each with its shot number and what it should show, against the script. */
export interface StoryboardCheckInput {
  kind: 'storyboard'
  frames: { n: number; picture: AssetRef; expect: string }[]
  script?: string
}
/** relay-api Job.check of a storyboard check: the verdict, and each frame to redraw (by shot number), why and with what words. */
export interface StoryboardCheck {
  verdict: 'pass' | 'fix' | 'unverifiable'
  problems: { n: number; problem: string; fixWords: string }[]
  by?: 'claude' | 'none'
  why?: string
}
/** relay-api Job.check: the verdict. unverifiable: the check could not tell (problems may say why); never a redo. */
export interface PictureCheck {
  verdict: 'pass' | 'fix' | 'unverifiable'
  problems: string[]
  fixWords?: string
  by: 'claude' | 'none'
  /** by none: the call to Claude failed (a usage limit, an outage, a timeout), in its own words. */
  why?: string
}

/** relay-api JobInput.media's item (features/pt-media-inputs.clan). */
export interface JobMedia {
  id: Id
  kind: MediaKind
  asset: AssetRef
  fileName: string
  title?: string
  durationS: number
  use?: 'input' | 'motion' | 'track' | 'voice'
  /** The part of the file that goes (part 2); absent: the whole file. */
  window?: { inS: number; outS: number }
  hasSpeech?: boolean
  words?: string
}
/** relay-api Job.media: what a read of a media file kept. */
export interface MediaRead {
  kind: MediaKind
  durationS: number
  stills: { asset: Output; atS: number }[]
  card?: string
  cached?: boolean
}

/** relay-api JobInput.editPlan (features/claude-layer.clan). */
export interface EditPlanRequest { step: 'plan'; masks: { n: number; mask: AssetRef; region: Region; text?: string; remove?: true }[] }
/** relay-api Job.editPlan: one pass on a whole-picture model, or ordered masked steps. */
export interface EditPlan {
  mode: 'one_pass' | 'steps'
  by: 'claude' | 'rules'
  /** one_pass: the whole-picture model and its prompt. */
  model?: string
  prompt?: string
  /** steps: each with its masks (by n), model, prompt and the refs it sends (by name). */
  steps?: { n: number; masks: number[]; model: string; prompt: string; refs?: string[]; remove?: true }[]
  words: string
}
/** relay-api Job.excerpt: what Nell kept of a document. */
export interface DocumentExcerpt { text: string; pages: number }

/** How far away a format is read (format-packs read_at; features/art-director.clan slice F). */
export type ReadAt = 'phone' | 'arm' | '2m' | '50m'
export type ProductAnchor = 'top-left' | 'top' | 'top-right' | 'left' | 'centre' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right'
/** Where the size planner puts the product: the part of the size and the share of its height. */
export interface ProductPlace { anchor: ProductAnchor; scale: number }
/** Where the size planner puts the line and the logo, 0-1 of the size. */
export interface PlanBoxes { line?: Region; logo?: Region }
/** One size as the size planner reads it (resize step plan). */
export interface PlanSize {
  sizeId: Id; formatId: string; name?: string; channel: FormatChannel; delivery: DeliveryPx; safe?: Region; readAt?: ReadAt
  methods: SizeMethod[]; rule: SizeMethod
}
/** relay-api Job.sizePlan: one plan per size asked for (features/art-director.clan, slice C). */
export interface SizePlanEntry {
  sizeId: Id; method: SizeMethod; model?: string; scene?: string; words: string; boxes?: PlanBoxes; product?: ProductPlace
  /** The size's own line, only when the person's words on it asked for words (Redo with words): written as the size's
   *  line text (layers.line.text) and laid by our type engine (features/art-director.clan, 2026-12-06). */
  lineText?: string
  /** The plan left the set's legal off this size (UAT 2026-12-07): the type engine does not lay it there. */
  legalOff?: boolean
  /** method relayout (features/delayering.clan, phase 2c): the plan's placement of the master's layers on this size. */
  relayout?: RelayoutPlan
}
/** The master's own words as the planner read them off a finished design (features/art-director.clan, UAT 2026-12-06):
 *  written as the set's copy only when the set has none, so our type engine lays the poster's headline on every size. */
export interface MasterCopy { line: string; support?: string[]; legal?: string }
/** The size planner a person may pick (features/art-director.clan, decision A): Claude Opus 5.5 on Bedrock's EU route, or
 *  Claude Fable 5.2 on its global route (the web warns before Fable takes effect). */
export type SizePlanner = 'opus' | 'fable'
/** Which planner answered: the one asked for, the one used, and a note when they differ (a Fable call that failed). */
export interface SizePlanPlanner { asked: SizePlanner; used?: SizePlanner; note?: string }
export interface SizePlanResult { by: 'claude' | 'rules'; sizes: SizePlanEntry[]; masterCopy?: MasterCopy; planner?: SizePlanPlanner }
/** A reference picture linked to the set, for the planner to look at (decision B); never sent to the image model. */
export interface PlanPicture { asset: AssetRef; role: RefRole; label?: string }

export interface ResizeInput {
  /** Absent on the size planner's step. */
  method?: SizeMethod
  masterSize: Aspect
  /** plan: the size planner (features/art-director.clan, slice C); absent or make: one size is made. */
  step?: 'plan' | 'make'
  /** step plan: the sizes to plan, at most 6 (one channel's). */
  sizes?: PlanSize[]
  /** step plan: the words every size lays (the relay draws them; never sent to the image model). */
  copy?: { line?: string; legal?: string }
  /** step plan, one size: Redo with words (to the planner only). */
  notes?: string
  /** step plan: the planner the set's person chose (decision A); absent: the agency's default. */
  planner?: SizePlanner
  /** step plan: up to 4 reference pictures linked to the set, for the planner only (decision B). */
  pictures?: PlanPicture[]
  /** extend and regenerate: the planner's scene words (the relay wraps them in its fixed rules). */
  scene?: string
  /** regenerate: where the planner put the product. */
  product?: ProductPlace
  protect?: ProtectBox[]
  crop?: PxBox
  previewMaxPx?: number
  background?: string
  /** layout: where the picture sits on the colour field, 0-1 of the size. */
  panel?: Region
  layers?: TypeLayer[]
  /** regenerate: what the picture is; a sketch (a scamp) is drawn as a finished picture. */
  source?: 'picture' | 'sketch' | 'background'
  /** regenerate: another size of the same ad, made already, whose look the new picture matches (art-director). */
  look?: AssetRef
  /** The master's layer stack (features/delayering.clan, phase 2c): the planner reads it (step plan); relayout composes it. */
  stack?: WireStack
  /** relayout: how this size shows the stack (Size.placed). */
  placed?: Placement
}
/** A shot of the master as Dex's plan reads it (cutdown step plan). */
export interface CutdownShot {
  shotId: Id; takeId?: Id; words?: string; spoken?: string; inS: number; outS: number; takeS?: number
  takeSize?: Aspect; endCard?: boolean; stills?: AssetRef[]
  /** plan: the shot's timed beats in shot time, so a cut never lands mid-line (features/claude-layer.clan). */
  beats?: CutdownBeat[]
}
export interface CutdownBeat { kind: 'line' | 'vo' | 'music' | 'sound' | 'moment'; at_s: number; text: string; speaker?: string }
/** plan: the film's on-screen words and when they show, in master film time. */
export interface CutdownSuper { text: string; fromS: number; toS: number; role?: 'line' | 'legal' | 'super' | 'end_line' }
export type AlephRatio = '16:9' | '4:3' | '3:2' | '1:1' | '2:3' | '3:4' | '9:16' | '21:9'
export interface CutdownClip { asset: AssetRef; inS: number; outS: number; takeSize?: Aspect; crop?: PxBox; cropKeys?: CropKey[]; outpaint?: boolean; endCard?: boolean }
/** relay-api cutdown: plan (Dex's beats and crops, free), render (stitch, free; the default), outpaint (Aleph 2, paid). */
export interface CutdownInput {
  step?: 'plan' | 'render' | 'outpaint'
  lengthS?: number
  shots?: CutdownShot[]
  supers?: CutdownSuper[]
  lengths?: number[]
  aspects?: Aspect[]
  targetRatio?: AlephRatio
  clips?: CutdownClip[]
  /** render: the size carries the film's own end card (never a studio card, owner 2026-11-23). */
  endCard?: boolean
  /** render: the film's own end card, drawn by the relay at the size (features/pt-film-r1.clan). */
  clientCard?: { headline?: string; line: string; cta?: string; legal?: string; bg: string; logo?: AssetRef; s: number }
  fadeOutS?: number
  layers?: TypeLayer[]
}
/** relay-api Job.cutdownPlan: each length's beats (windows fitted to it) and each shot's crop at each shape. */
export interface CutdownPlan {
  lengths: { lengthS: number; why?: string; beats: { shotId: Id; keep: boolean; why: string; inS: number; outS: number }[] }[]
  crops: { shotId: Id; aspect: Aspect; keys: CropKey[]; subject?: PxBox; cuts: boolean; why?: string }[]
}

export type WriteIntent = 'draft' | 'tighten' | 'fit_seconds' | 'add_beat' | 'write_vo' | 'rephrase' | 'cut_name' | 'instruct'
/** How Skye works and how her result lands. `draft` reads `instruction` and writes whole new lines
 *  (an insertion, Keep / Discard); `revise` rewrites the item's own `lines` (a word-diff, Keep / Keep mine). */
export type WriteMode = 'revise' | 'draft'
export interface WriteTarget { kind: 'scene' | 'shot' | 'beat'; id: Id }
export interface WriteLine { type: 'action' | 'character' | 'parenthetical' | 'dialogue' | 'direction' | 'transition' | 'centered'; text: string }
export interface WriteInput {
  intent: WriteIntent
  /** draft reads instruction and inserts; revise rewrites lines as a word-diff. Absent reads as draft for the draft intent, revise otherwise. */
  mode?: WriteMode
  target: WriteTarget
  base_hash: Sha256
  /** draft, or a free 'Tell Skye' ask: the brief Skye writes from. Never planted in the document, never diffed as the writer's own words. */
  instruction?: string
  lines: WriteLine[]
  selection?: { from: number; to: number; text: string }
  seconds?: number
  /** cut_name: the @name to take out. */
  name?: string
  /** A person pressed it on a target Skye was asked to leave alone. */
  explicit?: boolean
  /** refs[].asset: the front picture, only for refs the item's words name (features/claude-layer.clan). */
  context: { script_title?: string; target_s?: number; scene_heading?: string; neighbours: string; refs: { name: string; role: RefRole; label?: string; asset?: AssetRef }[] }
}
/** The mode a write runs in: explicit, else draft for the draft intent and revise for the rest. */
export function writeMode(w: { intent: WriteInput['intent']; mode?: WriteInput['mode'] }): WriteMode {
  return w.mode ?? (w.intent === 'draft' ? 'draft' : 'revise')
}
/** One of Skye's drafts: lands as a suggestion; nothing changes until Keep. */
export interface Write {
  target: WriteTarget
  base_hash: Sha256
  /** The write's mode, echoed from the input by the relay, so the draft lands the right way after a reload. */
  mode?: WriteMode
  lines: WriteLine[]
  note: string
  reasoning?: string
  duration_s?: number
  new_beats?: { kind: BeatKind; at_s: number; speaker?: string; text: string }[]
}

export interface JobRequest {
  contractVersion: ContractVersion
  jobId: Id
  op: Op
  projectId: Id
  nonce: string
  purpose?: string
  node: LinkEndpoint
  parentIds: Id[]
  input: JobInput
  /** The model picked when regenerating; absent means the routing's default. */
  modelChoice?: ModelChoice
  /** clip, clip_edit: the size to make (absent: standard); promoteFrom: Remake as Final of that job's take. */
  quality?: ClipQuality
  promoteFrom?: Id
  /** clip, clip_patch, clip_edit: a new take from a parent with one thing changed (Change this…, features/make-and-edit.clan). input is {}. */
  remakeWith?: RemakeWith
  /** Auto (features/claude-layer.clan): Dex picks the model; ignored with modelChoice (the person's pick wins). */
  autoModel?: boolean
}

/** relay-api RemakeDelta: one change to the parent's held request. */
export type RemakeDelta =
  | { field: 'camera.movement'; shotId?: Id; to: CameraMovement }
  | { field: 'words'; shotId?: Id; to: string }
  | { field: 'moment'; to: { inS: number; outS: number; note: string; region?: Region; still?: AssetRef } }
  | { field: 'feel'; to: { words?: string; strength?: Strength } }
  /** Tell the Camera agent (UAT round 3, R3-F5): the person's words, sent as the held request's input.text. */
  | { field: 'ask'; to: string }
export interface RemakeWith { parentJobId: Id; parentId?: Id; delta: RemakeDelta[] }
/** relay-api TimelinePlan: stitch in timeline mode (Render ad). */
export interface TimelinePlan {
  clips: { asset: AssetRef; startS: number; inS: number; outS: number; speed?: number; holdS?: number; fadeInS?: number; fadeOutS?: number; transitionIn?: TransitionIn }[]
  texts?: { words: string; style: 'caption' | 'title' | 'super'; fromS: number; toS: number; fadeInS?: number; fadeOutS?: number }[]
  endCard?: { headline?: string; line: string; cta?: string; legal?: string; bg: string; logo?: AssetRef; s: number; transitionIn?: TransitionIn }
  lengthS: number
  /** Audio files under the film (features/pt-media-inputs.clan, part 3): inS..outS of each from startS, at one level. */
  tracks?: { asset: AssetRef; startS: number; inS: number; outS: number; gainDb: number }[]
}

export interface ModelChoice {
  provider: Provider
  model: string
}

export interface JobAnswer {
  contractVersion: ContractVersion
  questionId: Id
  optionId?: string
  text?: string
}

export interface Job {
  contractVersion: ContractVersion
  jobId: Id
  participantId: string
  tenantId: TenantId
  projectId: Id
  startedBy: PersonRef
  crew: CrewId
  node: LinkEndpoint
  nonce: string
  purpose?: string
  op: Op
  quotaClass: QuotaClass
  state: JobState
  queuePosition?: number
  /** A job that runs in several provider calls (a stepped extend): the call it is on, of how many (pt-canvas-r4). */
  progress?: { step: number; steps: number }
  nextPollS?: number
  provider?: Provider
  model?: string
  fallbackFrom?: ModelChoice
  fallbackReason?: string
  /** clip, clip_edit: the level it ran at and the size asked ("360p", "2K"). */
  quality?: { level: ClipQuality; size: string }
  requestId?: string
  inputHashes: Sha256[]
  director?: AgentBlock
  question?: Question
  answeredBy?: PersonRef
  answer?: Answer
  shots?: PlannedShot[]
  /** write only: Skye's drafts. */
  writes?: Write[]
  outputs?: Output[]
  kind?: 'generated' | 'mock'
  error?: ContractError
  cost: Cost
  /** clip_patch only: what was patched and how (relay-api Job.patch). */
  patch?: JobPatch
  /** clip, a take: where its cuts landed (features/connected-video.clan). */
  cuts?: TakeCut[]
  /** clip made to end on a given frame: the time of its frame that best matches that frame (the relay's land
   *  stage; the model reaches it early and carries on past it), and that frame's SSIM. */
  landS?: number
  landScore?: number
  /** clip, mode continuous, once completed (features/make-together-continuous.clan). */
  continuous?: ContinuousResult
  /** clip: Runway's text check refused the first words, so the relay sent them once more, plainer. */
  softened?: true
  /** resize only: how the size was made. */
  resize?: { method: SizeMethod; crop: PxBox; previewPx: DeliveryPx; layers?: number; plate?: Output; product?: { state: 'kept' | 'restored' | 'changed'; score?: number } }
  /** cutdown step plan only. */
  cutdownPlan?: CutdownPlan
  /** resize step plan only (features/art-director.clan, slice C). */
  sizePlan?: SizePlanResult
  /** A remake (JobRequest.remakeWith): its parent and what changed, `from` filled from the parent's held request. */
  remake?: { parentJobId: Id; parentId?: Id; delta: { field: RemakeDelta['field']; shotId?: Id; from?: unknown; to: unknown }[]; window?: { from_s: number; to_s: number }; atS?: number }
  /** The person chose another op when asked, and this job was cancelled, free: a clip_patch's "Remake the whole
   *  clip" (op clip, through the send tray), or the Image editor's whole-frame change on a shot's frame answered
   *  "Redraw frame" (op frame_edit, mode redraw, on the Storyboard; features/frame-edit-or-redraw.clan). */
  handoff?: { op: 'clip' } | { op: 'frame_edit'; mode: 'redraw' }
  /** frame_edit and region_edit: the picture came back the same as the one sent, so no Apply is offered. */
  unchanged?: boolean
  /** The job ran on Auto: model is the one Dex picked (features/claude-layer.clan). */
  autoModel?: boolean
  /** shot_list: the continuity sheet the plan came with. */
  continuity?: Continuity
  /** frame with input.check: Claude's verdict on the picture (features/pt-producer.clan), or on a storyboard's frames. */
  check?: PictureCheck | StoryboardCheck
  /** region_edit with input.editPlan: the plan. */
  editPlan?: EditPlan
  /** read: what Nell kept of the document. */
  excerpt?: DocumentExcerpt
  /** read of a media file (features/pt-media-inputs.clan): a video's stills and card, an audio file's length. */
  media?: MediaRead
  /** delayer: the layers a split landed, and after the read step their names, kinds and words. */
  layers?: DelayerResult
  /** set_plan (features/set-contracts.clan): the Set agent's proposal and words. */
  setPlan?: SetPlanResult
  createdAt: string
  updatedAt: string
}

/** relay-api Job.patch (features/clip-moment-edit.clan). */
export interface JobPatch {
  send?: 'range' | 'cut' | 'frames'
  window: NoteWindow
  cut: { from_s: number; to_s: number }
  range?: { start_s: number; end_s: number }
  keyframe: 'none' | 'still' | 'edited'
  model: string
  exact?: boolean
  seams?: { at_s: number; score: number; ok: boolean }[]
  rawOutput?: Output
}

export interface AnswerConflict { error: ContractError; answeredBy: PersonRef; answer: Answer }

export interface LogEntry {
  level: 'error' | 'report' | 'info'
  message: string
  jobId?: Id
  node?: LinkEndpoint
  browser?: string
  canvasElements?: number
  stack?: string
}

export interface ErrorResponse { error: ContractError }

export type LibraryKind = 'key' | 'brand_kit' | 'format_pack'
export interface LibraryRef { variant: Variant; asset: AssetRef }
export interface LibraryPublish { kind: LibraryKind; role?: RefRole; baseVer: number; refs?: LibraryRef[]; payload?: Record<string, unknown> }
export interface LibraryEntry {
  workspace: string
  shelf: string
  kind: LibraryKind
  key: Key
  ver: number
  role?: RefRole
  by: string
  at: string
  refs?: LibraryRef[]
  payload?: Record<string, unknown>
}
export interface LibraryIndex {
  workspace: string
  shelf: string
  keys: { key: Key; kind: LibraryKind; ver: number; role?: RefRole; by: string; at: string; variants?: Variant[]; cover?: AssetRef }[]
}
/** The shelf for what no client owns. */
export const AGENCY_SHELF = 'agency'

export const TERMINAL_STATES: readonly JobState[] = ['completed', 'failed', 'cancelled']
