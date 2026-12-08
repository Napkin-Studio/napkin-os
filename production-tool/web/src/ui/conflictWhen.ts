// When the newer version of a project was saved, as the conflict box says it (SaveConflict.tsx; baseline C5).

/** " at 10:42" (today) or " on 3 Dec, 10:42"; nothing when the time is unknown. */
export function whenOf(at: string | undefined, now = new Date()): string {
  const t = at ? new Date(at) : null
  if (!t || Number.isNaN(t.getTime())) return ''
  const time = t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return t.toDateString() === now.toDateString() ? ` at ${time}` : ` on ${t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`
}
