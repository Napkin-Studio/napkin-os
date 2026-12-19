// flags.set (features/set-node.clan; config.schema.json, default false): off, no Set node, row or room anywhere.

import type { Config } from '../contracts/types'

export const setOn = (config: Pick<Config, 'flags'> | null | undefined): boolean =>
  (config?.flags as { set?: boolean } | undefined)?.set === true
