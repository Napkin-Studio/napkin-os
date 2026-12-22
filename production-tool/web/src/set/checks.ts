// The checks' groups and counts (ui-spec §10.1), for the dock, the band's chip and the card.

import type { SetIssue } from './engine'

export const CHECK_GROUPS: readonly { id: string; label: string; checks: readonly string[] }[] = [
  { id: 'input', label: 'Plan input', checks: ['invalid_size', 'invalid_number', 'invalid_field', 'invalid_site', 'unknown_kind', 'dup_id', 'unknown_ref', 'relation_conflict', 'relation_cycle', 'too_many', 'build_failed'] },
  { id: 'safety', label: 'Safety', checks: ['fire_lane', 'blocked_path', 'entrance_blocked', 'opening_blocked', 'keep_out', 'path_narrowed', 'overlap', 'out_of_site', 'crowd_density', 'motion_envelope', 'low_clearance', 'rule_unsatisfiable'] },
  { id: 'cameras', label: 'Cameras', checks: ['invalid_camera', 'camera_inside', 'camera_occluded', 'near_clip', 'camera_path_collides', 'crowd_hidden'] },
  { id: 'art', label: 'Art', checks: ['artwork_cut', 'artwork_soft', 'artwork_lowres', 'artwork_distorted', 'artwork_empty', 'artwork_unreadable', 'artwork_small', 'text_overflow', 'text_hyphenated', 'font_missing', 'font_fallback', 'sign_empty', 'slot_skipped'] },
  { id: 'budget', label: 'Budget', checks: ['budget_calls', 'budget_tris', 'budget_texture'] },
  { id: 'claude', label: 'Producer', checks: ['proposal_refused', 'pinned_moved', 'stale_proposal'] },
]
export const groupOfCheck = (check: string) => CHECK_GROUPS.find((g) => g.checks.includes(check)) ?? { id: 'other', label: 'Other', checks: [] }

/** Errors and warnings (info hidden unless asked), for the band's chip. */
export function checkCounts(issues: readonly SetIssue[]): { errors: number; warnings: number } {
  return { errors: issues.filter((i) => i.level === 'error').length, warnings: issues.filter((i) => i.level === 'warn').length }
}

/** What the closed line says: the counts that need a look, else all clear. */
export function checksLine(issues: readonly SetIssue[]): { words: string; level: 'error' | 'warn' | 'clear' } {
  const e = issues.filter((i) => i.level === 'error').length, w = issues.filter((i) => i.level === 'warn').length
  if (!e && !w) return { words: 'all clear', level: 'clear' }
  const parts = [e && `${e} ${e === 1 ? 'error' : 'errors'}`, w && `${w} ${w === 1 ? 'warning' : 'warnings'}`].filter(Boolean)
  return { words: parts.join(' · '), level: e ? 'error' : 'warn' }
}
