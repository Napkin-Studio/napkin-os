// Attached documents reach Claude (features/claude-layer.clan item 5): a text file is read here and lands read; a PDF makes
// one `read` job that lands its excerpt and pages; a Word file and a file over the limits are refused in words; and once
// linked, the excerpt goes to Dex as background.

import { describe, expect, it, vi } from 'vitest'
import type { Job, JobInput, Link } from '../contracts/types'
import { loadJson, makeAjv, SCHEMA } from '../test/schemas'
import { snapshotDoc } from '../test/jobFixtures'
import { landRead } from '../jobs/handlers'
import { withContext } from '../jobs/context'
import { purposeNode, purposeOf } from '../model/purpose'
import { addDocument, docFileKind, docRefusal, excerptOf, PDF_MAX_BYTES, readFailed, readLine, titleOf } from './documents'

const file = (name: string, body: string, type: string) => new File([body], name, { type })

function deps() {
  const doc = snapshotDoc()
  const submit = vi.fn(async (_op: string, _input: JobInput) => 'job_01K7A0000000000000000000RD')
  const upload = vi.fn(async (b: Blob, mime: string) => ({ sha256: `sha256:${'b'.repeat(64)}`, url: 'https://cdn.test/b', mime, exists: false, bytes: b.size }))
  return { doc, submit, upload, deps: { doc, relay: { upload } as never, runner: { submit } as never } }
}

describe('what a file is', () => {
  it('a PDF, a text file (.txt, .md, .fountain) and a Word file are told apart; a picture is none', () => {
    expect(docFileKind(file('Brand book.pdf', '', 'application/pdf'))).toBe('pdf')
    expect(docFileKind(file('notes.md', '', ''))).toBe('text')
    expect(docFileKind(file('scene.fountain', '', ''))).toBe('text')
    expect(docFileKind(file('brief.docx', '', ''))).toBe('docx')
    expect(docFileKind(file('cat.png', '', 'image/png'))).toBeNull()
    expect(docRefusal(file('brief.docx', 'x', ''))).toMatch(/Save it as a PDF/)
    expect(docRefusal({ name: 'big.pdf', type: 'application/pdf', size: PDF_MAX_BYTES + 1 })).toMatch(/over 32 MB/)
    expect(docRefusal(file('ok.pdf', 'x', 'application/pdf'))).toBeUndefined()
    expect(titleOf('Brand_book v2.pdf')).toBe('Brand book v2')
  })

  it('an excerpt is cut at a sentence, never past 2,000 characters', () => {
    const long = 'The product is a kettle. '.repeat(120)
    const cut = excerptOf(long)
    expect(cut.length).toBeLessThanOrEqual(2000)
    expect(cut.endsWith('kettle.')).toBe(true)
    expect(excerptOf('  short  ')).toBe('short')
  })
})

describe('adding a document', () => {
  it('a text file lands read, with its excerpt and one page, and no job', async () => {
    const { doc, submit, deps: dd } = deps()
    const { id, jobId } = await addDocument(dd, file('Client notes.txt', 'Keep it calm. No running.', 'text/plain'))
    expect(jobId).toBeUndefined()
    expect(submit).not.toHaveBeenCalled()
    expect(doc.get().documents[id]).toMatchObject({ title: 'Client notes', file_name: 'Client notes.txt', pages: 1, excerpt: 'Keep it calm. No running.', read: { state: 'read', pages_read: 1 } })
    expect(readLine(doc.get(), id)).toBe('Read · 1 page')
    const ajv = makeAjv()
    const ok = ajv.validate(`${SCHEMA('document')}#/$defs/document`, doc.get().documents[id])
    expect(ok ? true : ajv.errors).toBe(true)
  })

  it('a PDF is uploaded and read by one job on the Document node; it says Nell is reading until it lands', async () => {
    const { doc, submit, upload, deps: dd } = deps()
    const { id, jobId } = await addDocument(dd, file('Brand book.pdf', '%PDF-1.7', 'application/pdf'))
    expect(jobId).toBe('job_01K7A0000000000000000000RD')
    expect(upload).toHaveBeenCalledWith(expect.any(Blob), 'application/pdf')
    const [op, input, , purpose] = submit.mock.calls[0] as unknown as [string, JobInput, unknown, { for: string; documentId: string }]
    expect(op).toBe('read')
    expect(input.document).toEqual({ asset: { sha256: `sha256:${'b'.repeat(64)}`, url: 'https://cdn.test/b', mime: 'application/pdf' }, fileName: 'Brand book.pdf', title: 'Brand book' })
    expect(purpose).toEqual({ for: 'read', documentId: id })
    expect(purposeNode(doc.get(), purpose as never, 'job_x')).toEqual({ kind: 'document', id })
    expect(purposeOf({ purpose: 'read', node: { kind: 'document', id } } as never)).toEqual({ for: 'read', documentId: id })
    expect(readLine(doc.get(), id)).toBe('Nell is reading…')

    // It lands: the excerpt and the pages, read.
    await landRead(doc, { jobId: jobId!, op: 'read', excerpt: { text: 'Product: a kettle. Audience: new parents.', pages: 12 } } as unknown as Job, { for: 'read', documentId: id })
    expect(doc.get().documents[id]).toMatchObject({ excerpt: 'Product: a kettle. Audience: new parents.', pages: 12, read: { state: 'read', pages_read: 12 } })
    expect(readLine(doc.get(), id)).toBe('Read · 12 pages')
  })

  it('a read that fails says so on the card', async () => {
    const { doc, deps: dd } = deps()
    const { id } = await addDocument(dd, file('Huge.pdf', '%PDF', 'application/pdf'))
    await readFailed(doc, id)
    expect(doc.get().documents[id].read.state).toBe('failed')
    expect(readLine(doc.get(), id)).toMatch(/^Not read: /)
  })

  it('a Word file is refused before anything is kept or sent', async () => {
    const { doc, submit, deps: dd } = deps()
    await expect(addDocument(dd, file('brief.docx', 'x', ''))).rejects.toThrow(/Save it as a PDF/)
    expect(Object.keys(doc.get().documents ?? {})).toHaveLength(0)
    expect(submit).not.toHaveBeenCalled()
  })
})

describe('once linked, the excerpt goes to Dex as background', () => {
  it('a read document linked into the Script reaches a shot list\'s context', async () => {
    const ex = loadJson<import('../contracts/types').ProductionDocument>('examples/document.ad.json')
    const d = structuredClone(ex)
    d.documents.doc_01K7A00000000000000000000R = { id: 'doc_01K7A00000000000000000000R', v: 1, field_v: {}, title: 'Brand book', file_name: 'Brand book.pdf', asset: `sha256:${'c'.repeat(64)}` as never, pages: 12, excerpt: 'Product: a kettle.', read: { state: 'read', pages_read: 12 } }
    const l: Link = { id: 'link_01K7A00000000000000000000R', v: 1, field_v: {}, from: { kind: 'document', id: 'doc_01K7A00000000000000000000R' }, to: { kind: 'script', id: 'script_01K7A00000000000000000000Z' }, role: 'context' }
    d.links[l.id] = l
    const out = withContext(d, 'shot_list', { kind: 'script', id: 'script_01K7A00000000000000000000Z' }, {})
    expect(out.input.context).toContainEqual({ kind: 'document', title: 'Brand book', text: 'Product: a kettle.' })
  })
})
