/**
 * Issue 1215: a supporting document comes back from Recently deleted only while its document ID and
 * its place are free. `tests/int/documentIdFiles.int.spec.ts` restores with the real database.
 */
import type { PayloadRequest } from 'payload'
import { beforeEach, expect, it, vi } from 'vitest'

import { restoreDeletedItem } from '../../src/lib/restoreDeletedItem'

const library = vi.hoisted(() => ({
  held: {} as Record<string, unknown>,
  stored: [] as Record<string, unknown>[],
  /** The parts of a Payload query that the restore uses, so a file it doesn't ask for isn't found. */
  matches(doc: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, test]) => {
      if (key === 'or') return (test as object[]).some((part) => library.matches(doc, { ...part }))
      const rule = test as { equals?: unknown; exists?: boolean }
      const [name] = Object.keys(rule)
      if (name === 'equals') return doc[key] === rule.equals
      if (name === 'exists') return (doc[key] != null) === rule.exists
      throw new Error(`This mock can't answer ${key} ${name}`)
    })
  },
}))

vi.mock('../../src/endpoints/respond', () => ({ refreshCaller: async () => ({ id: 1 }) }))
vi.mock('../../src/hooks/derivedDocumentAttachment', () => ({ officialAttachmentLayout: vi.fn() }))
vi.mock('../../src/decks/versionIdentity', () => ({
  documentIdHolders: async () => [],
  otherHolder: () => undefined,
}))
vi.mock('../../src/lib/deletedItems', async (original) => ({
  ...(await original<object>()),
  canUseRecentlyDeleted: () => true,
  canRestoreDeleted: () => true,
  checkHeldBytes: async () => {},
  storedDocs: async (_req: unknown, collection: string, where: Record<string, unknown>) =>
    collection === 'lesson-plans'
      ? [{ id: 1, officialVersion: 5 }]
      : library.stored.filter((doc) => library.matches(doc, where)),
}))
vi.mock('../../src/lib/txDb', async (original) => ({
  ...(await original<object>()),
  lockRows: async () => {},
  takeAdvisoryLock: async () => {},
  txDb: async () => ({
    execute: async () => ({
      rows: [
        {
          id: 'item',
          kind: 'supporting-files',
          subject_grade: 1,
          author: null,
          snapshot: {
            'supporting-files': [library.held],
            attachment: { officialVersion: 5, lessonKey: library.held.lessonKey },
          },
        },
      ],
    }),
  }),
}))

const PDF = 'application/pdf'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const file = (fields: Record<string, unknown> = {}) => ({
  id: 7,
  title: 'Biology_Cells_L3_QuickCheck.pdf',
  kind: 'quick-check',
  mimeType: PDF,
  lessonPlan: 1,
  lessonNumber: 3,
  lessonKey: 'ares:ARES-L-TEST0003',
  documentId: null,
  ...fields,
})
const identified = { documentId: 'ARES-D-TEST0001', title: 'renamed.pdf' }

/** Whether the held file comes back while the other one is stored. */
async function restores(held: object, stored: object) {
  library.held = file({ ...held })
  library.stored = [file({ id: 8, ...stored })]
  const create = vi.fn(async (_doc: unknown) => {})
  const req = {
    payload: { db: { findOne: async () => ({ id: 1 }), create } },
  } as unknown as PayloadRequest
  try {
    await restoreDeletedItem(req, 'item')
  } catch (error) {
    expect(error).toMatchObject({
      status: 409,
      message: 'A newer copy of this document is already here, so this one cannot be restored.',
    })
    expect(create).not.toHaveBeenCalled()
    return false
  }
  expect(create).toHaveBeenCalledOnce()
  return true
}

beforeEach(() => {
  library.stored = []
})

it.each([
  ['the same document', identified, identified],
  ['another ARES document', identified, { ...identified, documentId: 'ARES-D-TEST0002' }],
  ['a newer ARES copy without an ID', identified, {}],
  ['a newer copy with an ID, over one without', {}, identified],
])('refuses while %s is in its place', async (_name, held, stored) => {
  expect(await restores(held, stored)).toBe(false)
})

it.each([
  ['the other format of the same document', identified, { ...identified, mimeType: DOCX }],
  ['the other format of an ARES copy without an ID', identified, { mimeType: DOCX }],
  ['a file that a person added', identified, { title: 'My own quiz.pdf' }],
  ['a copy for another lesson', identified, { lessonNumber: 4, lessonKey: 'ares:ARES-L-TEST0004' }],
  // Two ARES copies without IDs could be here together before.
  ['another ARES copy, and neither has an ID', {}, {}],
])('restores beside %s', async (_name, held, stored) => {
  expect(await restores(held, stored)).toBe(true)
})
