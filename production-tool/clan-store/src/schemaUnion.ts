// Documents touched by another build (UAT 2026-12-06: a project saved by the video-posters branch carried `poster` and
// `poster_of`, which this build's schema does not know). Two rules keep such a document working here instead of
// refusing every write:
// - when it opens, it moves to the app's schema with exactly the unknown field names allowed where the app's schema is
//   closed (`allowing`), so this build's new fields and the other build's fields live side by side;
// - a write is refused only for problems it brings; problems the document already carried are not its (`newProblems`).

/** The field names a schema refusal says were unexpected ("Additional properties are not allowed ('poster' was unexpected)"). */
export function unexpectedNames(error: unknown): string[] {
  const text = error instanceof Error ? error.message : String(error)
  const out = new Set<string>()
  for (const m of text.matchAll(/'([^']{1,80})' was unexpected/g)) out.add(m[1]!)
  for (const m of text.matchAll(/must NOT have additional properties \(([^)]{1,80})\)/g)) out.add(m[1]!)
  return [...out]
}

/** `schema` with each of `names` allowed (any value) on every closed object (additionalProperties: false) that lacks it. */
export function allowing<T>(schema: T, names: readonly string[]): T {
  const copy = structuredClone(schema)
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    const o = node as Record<string, unknown>
    if (o.additionalProperties === false) {
      const props = (o.properties && typeof o.properties === 'object' ? o.properties : (o.properties = {})) as Record<string, unknown>
      for (const n of names) if (!(n in props)) props[n] = {}
    }
    for (const v of Object.values(o)) walk(v)
  }
  walk(copy)
  return copy
}

/** The problems in `after` that `before` did not already have (one line each, as validate.problems words them). */
export function newProblems(after: readonly string[], before: readonly string[]): string[] {
  const had = new Set(before)
  return after.filter((p) => !had.has(p))
}
