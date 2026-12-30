// The one door from the room to the Set engine (features/set-node.clan): a small API the room and the card use, so
// React never holds meshes (ui-spec §13b) and the room passes plan data in and gets ids and pictures back. The engine
// is loaded by dynamic import only when a set card or the room mounts, so three is never in the main bundle.
//
// Each call to loadSetEngine() gives the same module, but every view is its own instance (the card's preview and the
// open room never share scene state: rework risk "engine module state shared").

import type { QuantityLine } from '../../../set-engine/src/plan/quantities'
import type { Field } from './fields'
import type { SetUnderlay } from '../contracts/types'
import type { NewItem, Proposal, SetItem, SetSite, Vec2 } from './model'

/** A footprint on the ground: centre, half sizes, turn in radians (the engine's geom.js `foot`). */
export interface Foot { cx: number; cz: number; hw: number; hd: number; yaw: number }

/** Where an item sits in the outliner (ui-spec §3.1, fixed order). */
export type ItemGroup = 'structures' | 'rows' | 'paths' | 'people' | 'dressing'
export const GROUPS: readonly { group: ItemGroup; label: string }[] = [
  { group: 'structures', label: 'Structures' },
  { group: 'rows', label: 'Rows and grids' },
  { group: 'paths', label: 'Paths and fences' },
  { group: 'people', label: 'People' },
  { group: 'dressing', label: 'Dressing' },
]

/** What the engine built of one item, for the panels and the overlays (never a mesh). */
export interface BuiltItem {
  id: string
  kind: string
  group: ItemGroup
  /** Its footprints on the ground (one per piece for a grid or row). */
  foots: Foot[]
  /** A path's or fence's centre line, and its width. */
  line?: Vec2[]
  width?: number
  /** A zone's outline. */
  poly?: Vec2[]
  /** Height in metres. */
  h: number
  /** Facts in mono for the outliner and the inspector head: "26×15", "24 stalls", "118 m", "7,000". */
  facts: string
  people?: number
  /** A crowd zone's free area (m²) and density (people/m²). */
  area?: number
  density?: number
  /** A generator's pieces placed and wanted ("placed 18 of 20"). */
  placed?: number
  wanted?: number
}

export type IssueLevel = 'error' | 'warn' | 'info'

/** An engine issue (CONTRACT-c6 shape; `fix_patch` per owner O6). */
export interface SetIssue {
  check: string
  id: string
  level: IssueLevel
  msg: string
  fix?: string
  ids?: string[]
  field?: string
  count?: number
  fix_patch?: Proposal
  /** Words for the Fix button ("Move \"bar\" 1.2 m north"). */
  fix_words?: string
}

export type { QuantityLine }

export interface Built {
  items: Map<string, BuiltItem>
  issues: SetIssue[]
  /** What the plan needs, counted from the plan (set-engine plan/quantities.ts); absent from a build that did not count. */
  quantities?: QuantityLine[]
  /** The same counting for these items alone (set/needs/check.ts: whether a line of the set's list is met). */
  measure?(ids: readonly string[]): QuantityLine[]
  people: number
  ms: number
}

/** The plan in the engine's form (model.toPlan). */
export interface PlanIn {
  name: string
  site: SetSite
  items: (SetItem & { id: string })[]
  cameras: (Record<string, unknown> & { id: string; name: string })[]
  /** The set's own phases (the document's map); absent: the defaults. */
  phases?: Record<string, { rank: string; name: string; start?: string; end?: string; note?: string }>
  /** The set's camera moves, keyed by id (features/set-phases-more.clan): camera_path_collides sweeps them. */
  camera_paths?: Record<string, { rank?: string; camera?: string; keys: { t: number; pos: [number, number, number]; look?: [number, number, number]; fov?: number }[]; [field: string]: unknown }>
}

/** The view modes this room offers (Fly and Walk are set-views'; decision recorded in features/set-node.clan). */
export type ViewMode = 'plan' | 'orbit'

/** What the view draws over the set this frame (the room's state; nothing here is saved). */
export interface ViewState {
  mode: ViewMode
  selected: readonly string[]
  hover: string | null
  hidden: ReadonlySet<string>
  /** A drag in progress: where the dragged items would be (not written yet). */
  ghost: Map<string, Partial<SetItem>> | null
  /** An issue being shown (Show): its items and place are marked. */
  issue: SetIssue | null
  /** The site's lane rule, for the live measurements (4 m outdoor, 1.2 m stand). */
  lane: number
  dark: boolean
  /** "Show finished" off in Layout: boxes only (ui-spec §1.2). */
  boxes: boolean
  /** The drawing under the plan (features/set-underlay.clan), loaded and shown: the Plan view draws it over the ground
   *  and under the items. Room state only: a snapshot and the 3D views never draw it. */
  underlay?: { image: CanvasImageSource; u: SetUnderlay } | null
  /** Roofs off (issue #558): a 3D view draws tents without their roofs, so what stands inside is seen. Never saved. */
  roofOff?: boolean
}

export interface ViewStats { fps: number; calls: number; tris: number; mb: number }

/** One view of one set on one canvas element. */
export interface SetView {
  /** Draw the plan as built, with the room's state over it. Rendering is on demand: call when something changed. */
  draw(plan: PlanIn, built: Built, state: ViewState): void
  /** The item under a point of the canvas (CSS pixels), or null. */
  pick(px: number, py: number): string | null
  /** The ground point under a point of the canvas, or null (above the horizon). */
  ground(px: number, py: number): Vec2 | null
  /** A ground point (and height) on the canvas, in CSS pixels, or null when behind the camera. */
  screen(x: number, z: number, y?: number): { x: number; y: number } | null
  /** Frame these items, or the whole site. `cut`: no fly-to (reduced motion). */
  frame(ids: readonly string[] | null, site: SetSite, built: Built): void
  /** Navigation: orbit (Orbit only), pan, zoom to a point. Distances in CSS pixels. */
  orbit(dx: number, dy: number): void
  pan(dx: number, dy: number): void
  zoom(factor: number, px: number, py: number): void
  /** Walk: seconds of moving to the right and forward (up, in the plan), at a speed that suits the zoom. */
  walk(right: number, forward: number): void
  resize(w: number, h: number): void
  /** The camera moved or the view resized (labels and measurements follow): a store for useSyncExternalStore. */
  subscribe(fn: () => void): () => void
  version(): number
  /** What the room may offer: Orbit needs the 3D engine. */
  readonly modes: readonly ViewMode[]
  stats(): ViewStats
  /** A 3D view's frame cost changes after each frame: subscribe to read stats() again (a store). */
  subscribeStats?(fn: () => void): () => void
  /** Why the view cannot draw any more, or null (a 3D view): read it again when `subscribe` calls. */
  problem?(): string | null
  /** Look from a camera of the set's (a 3D view). */
  look?(c: { pos: [number, number, number]; look: [number, number, number]; fov: number }): void
  /** The view as a picture (the card's preview), or null when it cannot. */
  snapshot(w: number, h: number): Promise<Blob | null>
  /** The camera the view shows, in the set's camera terms (world metres, fov in degrees), when it is a 3D one. */
  camera?(): { pos: [number, number, number]; look: [number, number, number]; fov: number } | null
  dispose(): void
}

export interface SetEngine {
  /** Which engine answers ('set-engine'). */
  readonly name: string
  /** Every tile of the Kit, in the kit's order, with its catalog (ui-spec §3.2). `key` is what `defaults` takes: the
   *  kind, or an entry of the production kit (a kind with the fields that make it that piece). */
  kinds(): readonly { kind: string; catalog: string; label: string; key: string }[]
  /** A kind's whole field table (plan/schema.ts SCHEMAS[kind]), for the generated inspector. */
  schemaOf(kind: string): Record<string, Field> | null
  /** A new item of a kind (or of a Kit tile's key), with its defaults, at a place. */
  defaults(kind: string, at: Vec2): NewItem
  /** One item's footprints alone, fast, for a drag's ghost and its live measurements (no checks). */
  outline(item: SetItem & { id: string }): BuiltItem
  /** Compile and check (off the main thread's long tasks: it yields). */
  compile(plan: PlanIn): Promise<Built>
  /** Which of a patch's changes pass (pins, look-only, too big): the changes the room may write. */
  accept(plan: PlanIn, patch: Proposal): Promise<{ accepted: Proposal; refused: { id: string; why: string }[] }>
  /** A view on a canvas element: the plan (2D, the default) or Orbit (3D, WebGL; a page that cannot draw in 3D gets
   *  the plan, and its modes say so). One canvas is one mode: a 2D canvas never becomes a WebGL one. */
  view(canvas: HTMLCanvasElement, mode?: ViewMode): SetView
}

let loading: Promise<SetEngine> | null = null

/** The engine, loaded once by dynamic import (its own chunk). */
export function loadSetEngine(): Promise<SetEngine> {
  loading ??= import('./engineSet').then((m) => m.setEngine)
  return loading
}
