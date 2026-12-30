// The storyboard's shape menu (UAT 2026-12-11, #14): it offered 16:9, 9:16 and 1:1 only, not 4:5, the feed's ratio, which
// the contract lists (common.schema.json ratio) and the relay makes by the nearest size and a crop (relay/aspect.py).
import { describe, expect, it } from 'vitest'
import { RATIOS as CONTRACT_RATIOS } from '../contracts/types'
import { STORYBOARD_RATIOS as RATIOS } from './ratios'

describe('the storyboard\'s shapes', () => {
  it('are every ratio the contract has, 4:5 included', () => {
    expect(RATIOS).toContain('4:5')
    expect([...RATIOS].sort()).toEqual([...CONTRACT_RATIOS].sort())
  })
})
