// What stopped working in the Set, sent to the relay's log (features/set-node.clan; #562): the room, or one view in it.

import type { LogEntry } from '../contracts/types'

export type Report = (entry: LogEntry) => Promise<unknown>

/** Log a failure: what failed, the error, and where in the page. Never throws: it runs while the page is failing. */
export function reportFailure(report: Report, what: string, e: unknown, components?: string | null) {
  const error = e instanceof Error ? e : new Error(String(e))
  console.error(what, error, components ?? '')
  const stack = `${error.stack ?? ''}${components ? `\n--- components ---${components}` : ''}`.slice(0, 4000)
  void (async () => report({
    level: 'error', message: `${what}: ${error.message}`.slice(0, 2000), stack,
    browser: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 300) : undefined,
  }))().catch(() => undefined)
}
