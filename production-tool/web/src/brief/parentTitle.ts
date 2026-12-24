// A spun-off node's title is its parent document's (features/pt-upstream-node-open.clan). What the page holds of the parent is
// its data (data.upstream.<id>) and the project's own title, which the OS writes as '<parent> · Production'
// (app/src/shell/docTitle.ts spinoffTitle): a node titled with that read "Linea · Production" on a Brief card. The parent's own
// name comes first, as each tool keeps it: an Ideation board's or Territories document's `title`, a brief's `project_name`, a
// research's campaign name. Then the project's title without the word the OS added; then the tool's name.

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): string => {
  if (isRec(v) && 'value' in v) return text(v.value)
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
}

/** The parent's own title, at most 200 characters. */
export function parentTitle(data: unknown, projectTitle: string, fallback: string): string {
  const d = isRec(data) ? data : {}
  const own = text(d.title) || text(d.project_name) || (isRec(d.campaign) ? text(d.campaign.name) : '')
  const project = projectTitle.replace(/\s+/g, ' ').trim().replace(/\s+·\s+Production$/, '').trim()
  return (own || project || fallback).slice(0, 200)
}
