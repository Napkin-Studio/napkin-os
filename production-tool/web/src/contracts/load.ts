// The contract files, bundled in at build time. Capability sheets are read-only
// here (the harness lane writes them); configs are the examples until the relay
// serves GET /config. The tables contract 3 keeps in common.schema.json (the
// role lines, the link rule, each op's quota class) are read from it, never
// copied, so the UI, the prompt and the checks cannot differ.
import elevenlabs from '../../../contracts/capabilities/elevenlabs.json'
import mock from '../../../contracts/capabilities/mock.json'
import runway from '../../../contracts/capabilities/runway.json'
import testing from '../../../contracts/examples/config.testing.json'
import live from '../../../contracts/examples/config.live.json'
import common from '../../../contracts/common.schema.json'
import configSchema from '../../../contracts/config.schema.json'
import spendPolicy from '../../../contracts/spend-policy.json'
import subprocessors from '../../../contracts/subprocessors.json'
import type { Allow, CameraWords, CapabilitySheet, Config, ConfigFile, Flags, LinkRule, Op, OpReads, Provider, QuotaClass, RefRole, RefRoleLine } from './types'
import { OPS } from './types'

/** elevenlabs makes sound only: its sheet has no picture or video op (features/audio-elevenlabs.clan). */
export const SHEETS: Record<Provider, CapabilitySheet> = {
  mock: mock as CapabilitySheet,
  runway: runway as CapabilitySheet,
  elevenlabs: elevenlabs as CapabilitySheet,
}

// config.json names only what differs from the schema's defaults (features/config-defaults.clan); the relay
// reads the same ones (relay/runtime.py with_defaults), so the two cannot differ.
const DEFAULT_ROUTING = configSchema.properties.routing.default as Partial<Record<Op, Provider[]>>
const DEFAULT_FLAGS = Object.fromEntries(
  Object.entries(configSchema.properties.flags.properties).map(([k, v]) => [k, v.default]),
) as unknown as Flags

/** The config as the app reads it: every op routed (the file's entry, else the default's, else runway) and
 *  every flag set (the file's, else its default). Idempotent, so a relay that filled them already is fine. */
export function withDefaults(file: ConfigFile | Config): Config {
  const routing: Config['routing'] = {}
  for (const op of OPS) routing[op] = [...(file.routing?.[op] ?? DEFAULT_ROUTING[op] ?? ['runway'])]
  return { ...file, routing, flags: { ...DEFAULT_FLAGS, ...file.flags } }
}

export const CONFIGS = {
  testing: withDefaults(testing as ConfigFile),
  live: withDefaults(live as ConfigFile),
}

/** What Dex takes from each role: the picker's line and the prompt's, one table (common refRoleTable). */
export const REF_ROLE_TABLE = common.$defs.refRoleTable.const as Record<RefRole, RefRoleLine>
/** How each camera value is said: the chip label and the words that mean it (common cameraWords,
 *  features/frame-change-edit.clan). director.v7's camera lines and the passthrough read the same table. */
export const CAMERA_WORDS = common.$defs.cameraWords.const as CameraWords
/** Every link that may exist (common linkRule). */
export const LINK_RULE = common.$defs.linkRule.const as LinkRule
/** What each step's agent reads of the brief and the context, in what order, and which steps paint (common opReads,
 *  features/pt-context-budgets.clan). The relay cuts by the same table (relay/brief.py, relay/job_context.py), so the send
 *  tray lists what the relay keeps. */
export const OP_READS = common.$defs.opReads.const as OpReads
/** Which exact shot counts fit a length (common shotFit, features/pt-step-controls.clan): each shot 1 to 10 s on average,
 *  a count 2 to 24. The relay refuses by the same rule before Dex (relay/shotfit.py). */
export const SHOT_FIT = common.$defs.shotFit.const as { minShotS: number; maxShotS: number; minCount: number; maxCount: number }
const OP_QUOTA = common.$defs.opQuotaClass.const as Record<Op, QuotaClass>

export function quotaClassOf(op: Op): QuotaClass {
  return OP_QUOTA[op]
}

/** Every agency's defaults until its tenant item says otherwise (features/tenant-limits.clan). */
export const SPEND_POLICY = spendPolicy as { capUsdMonthly: number | null; dailyQuotas: boolean; allow: Allow; alwaysAllowed: string[] }

/** One company that receives an agency's material (contracts/subprocessors.json). */
export interface Subprocessor {
  id: string
  name: string
  does: string
  receives: string
  via?: string
  region: { where: string; source: string } | null
  control: 'always' | 'claude' | 'maker'
}

/** The notice the Data sharing sheet shows (contracts/subprocessors.json; subprocessors.md is generated from it). */
export const SUBPROCESSORS = subprocessors.entries as Subprocessor[]
