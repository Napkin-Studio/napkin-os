// Picture layer stacks (features/delayering.clan): the TypeScript side of contracts/layer-stack.schema.json.
// Phase 2 moves these beside the document's other entity types (contracts/types.ts) when the document maps
// layer_stacks and stack_layers land; until then the base lives here and nothing outside src/layers reads it.

export type LayerKind = 'background' | 'product' | 'person' | 'object' | 'text' | 'logo' | 'graphic' | 'shadow'
export const LAYER_KINDS: readonly LayerKind[] = ['background', 'product', 'person', 'object', 'text', 'logo', 'graphic', 'shadow']

/** Where a layer's pixels sit, in its stack's pixels (signed: a layer may lie partly off the picture). */
export interface LayerBox { x: number; y: number; w: number; h: number }

export interface LayerText {
  words: string
  read_by: 'claude' | 'model' | 'person'
  confirmed: boolean
  as_type?: boolean
  style?: { colour?: string; weight?: 'regular' | 'bold'; align?: 'left' | 'centre' | 'right'; cap_px?: number }
}

export interface LayerSource {
  op: 'delayer' | 'region_edit' | 'generate' | 'upload' | 'merge'
  job_id?: string
  model?: string
  model_name?: string
  model_box?: [number, number, number, number]
  z_index?: number
}

export interface LayerStack {
  id: string
  v: number
  field_v: Record<string, number>
  of: { kind: 'frame' | 'format_set' | 'size' | 'picture'; id: string }
  w: number
  h: number
  source: string
  job_id?: string
  provider?: string
  model?: string
  made_at?: string
  composite?: string
  composed_from?: string
}

export interface StackLayer {
  id: string
  v: number
  field_v: Record<string, number>
  stack_id: string
  rank: string
  kind: LayerKind
  name: string
  asset: string
  box: LayerBox
  rotation: number
  opacity: number
  visible: boolean
  locked: boolean
  guessed?: boolean
  source?: LayerSource
  from?: string
  text?: LayerText
  variants?: { asset: string; job_id?: string }[]
  active_variant?: number
}

/** Size.placed: how one size shows its master's stack. */
export interface Placement {
  stack_id: string
  layers: Record<string, { box?: LayerBox; hidden?: boolean; by: 'plan' | 'person' }>
  background?: string
}

/** One layer as the relay's delayer op lands it (Job.layers.layers[]). */
export interface SplitLayer {
  asset: string
  px: { w: number; h: number }
  box: LayerBox
  z: number
  name: string
  kind: LayerKind
  guessed?: boolean
  words?: string
  model_name?: string
  model_box?: [number, number, number, number]
}

export interface LayerRead { z: number; name: string; kind: LayerKind; words?: string; confidence?: 'high' | 'medium' | 'low' }

/** Job.layers: what a delayer job made (contracts layer-stack.schema.json $defs.delayerResult). */
export interface DelayerResult {
  w: number
  h: number
  source: string
  model?: string
  layers: SplitLayer[]
  read?: LayerRead[]
  read_by?: 'claude' | 'rules'
}

/** The document maps a stack lives in. */
export interface LayerMaps {
  layer_stacks: Record<string, LayerStack>
  stack_layers: Record<string, StackLayer>
}
