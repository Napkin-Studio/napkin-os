// A project's name as a file name (features/media-download.clan, features/campaign-name-exports.clan). No imports: the shell's
// cross-tool test (app/tests/campaignName.test.ts) reads it as it ships.

const UNSAFE = /[/\\:*?"<>|.]/g
const MAX_PROJECT = 40

/** A project's name as the start of a file name: no / \ : * ? " < > | . or control characters (dots: the owner, 2026-10-09), spaces as one hyphen, at most 40 characters.
 *  A film spun off another document is first named "<source> · Production" by the shell: the kind is not part of its name in a file
 *  (features/campaign-name-exports.clan). */
export function fileSafe(project: string | undefined): string {
  const printable = [...(project ?? '').replace(/\s+·\s+Production\s*$/, '')].map((ch) => (ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f ? ch : ' ')).join('')
  const s = printable.replace(UNSAFE, '').trim().replace(/\s+/g, '-').replace(/-{2,}/g, '-')
  return s.slice(0, MAX_PROJECT).replace(/^[-.\s]+|[-.\s]+$/g, '') || 'napkin'
}

/** The zip's name: `<project>-media.zip`. */
export function zipName(project: string | undefined): string {
  return `${fileSafe(project)}-media.zip`
}
