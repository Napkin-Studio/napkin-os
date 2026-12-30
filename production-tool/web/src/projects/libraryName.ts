// The name the OS library gives a film (features/campaign-name-exports.clan). No imports: the shell's cross-tool test
// (app/tests/campaignName.test.ts) reads it as it ships.

/**
 * The library's name for a film when it is one to take (features/campaign-name-exports.clan): the OS renamed the document (its
 * manifest.title) and this browser's list still says another. Never an untitled one, the tool's own name, or the name it already has.
 */
export function libraryName(title: string | null | undefined, listed: string | undefined): string | null {
  const t = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!t || /^untitled\b/i.test(t) || /^(napkin studio )?production$/i.test(t)) return null
  return t === (listed ?? '').trim() ? null : t
}
