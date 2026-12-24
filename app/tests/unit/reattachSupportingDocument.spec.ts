/**
 * Issue 1215: a supporting document that lost its lesson goes back only where the next upload would
 * put it. `tests/http/derivedLessonDocuments.http.spec.ts` covers who may do it, on a real server.
 */
import type { PayloadRequest } from 'payload'
import { beforeEach, expect, it, vi } from 'vitest'

import { manageRemovedDocumentEndpoint } from '../../src/endpoints/manageRemovedDocument'
import { updateDerivedAttachments } from '../../src/lib/derivedDocumentSave'
import { takeAdvisoryLock } from '../../src/lib/txDb'

const order = vi.hoisted(() => [] as string[])
vi.mock('../../src/endpoints/respond', async (original) => ({
  ...(await original<object>()),
  refreshCaller: async (req: PayloadRequest) => req.user,
  readJsonBody: async (req: { body: unknown }) => req.body,
}))
vi.mock('../../src/hooks/derivedDocumentAttachment', () => ({
  officialAttachmentLayout: async () => ({
    lessons: [
      { number: 1, title: 'Cells', lessonId: 'ARES-L-TEST0001' },
      { number: 2, title: 'Tissues', lessonId: 'ARES-L-TEST0002' },
    ],
  }),
}))
vi.mock('../../src/lib/derivedDocumentSave', () => ({ updateDerivedAttachments: vi.fn() }))
vi.mock('../../src/lib/txDb', async (original) => ({
  ...(await original<object>()),
  lockRows: vi.fn(async () => void order.push('lesson plan')),
  takeAdvisoryLock: vi.fn(async (_req: unknown, lock: string) => void order.push(lock)),
}))

const PDF = 'application/pdf'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const [ID, OTHER] = ['ARES-D-TEST0001', 'ARES-D-TEST0002']
/** Parked: its lesson was retired. */
const parked = (id: number, fields: object = {}) => ({
  id,
  title: 'renamed.pdf',
  kind: 'quick-check',
  mimeType: PDF,
  documentId: ID as string | null,
  lessonPlan: 1,
  lessonNumber: null as number | null,
  lessonKey: 'ares:ARES-L-TEST0009',
  ...fields,
})
const inLesson = (number: number) => ({
  lessonNumber: number,
  lessonKey: `ares:ARES-L-TEST000${number}`,
})
const ARES_NAME = 'Biology_Cells_L1_QuickCheck.pdf'

type Where = Record<string, { equals: unknown }>

/** Reattaches file 7 to Lesson 1 beside these other files. Returns the IDs that moved. */
async function reattach(file: object, others: object[]) {
  const files = [parked(7, file), ...others] as Record<string, unknown>[]
  const rollback = vi.fn()
  const req = {
    user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
    query: { plan: '1' },
    routeParams: { id: '7' },
    body: { lessonNumber: 1 },
    context: {},
    payload: {
      findByID: async () => ({ id: 1, subjectGrade: 1 }),
      find: async ({ where }: { where: Where }) => ({
        docs: files.filter((doc) =>
          Object.entries(where).every(([key, { equals }]) => doc[key] === equals),
        ),
      }),
      db: {
        beginTransaction: async () => 'tx',
        commitTransaction: async () => {},
        rollbackTransaction: rollback,
      },
    },
  } as unknown as PayloadRequest
  await manageRemovedDocumentEndpoint('supporting-files', 'post').handler(req)
  expect(rollback).not.toHaveBeenCalled()
  const [[, updates]] = vi.mocked(updateDerivedAttachments).mock.calls
  for (const update of updates)
    expect(update).toMatchObject({ collection: 'supporting-files', ...inLesson(1) })
  return updates.map(({ id }) => id)
}

beforeEach(() => {
  vi.clearAllMocks()
  order.length = 0
})

it('moves every format of a document together, under the lock uploads hold', async () => {
  const word = parked(8, { mimeType: DOCX })
  const others = [word, parked(9, { documentId: OTHER }), parked(10, { kind: 'answer-key' })]
  expect(await reattach({}, others)).toEqual([7, 8])
  expect(takeAdvisoryLock).toHaveBeenCalledWith(expect.anything(), 'aresPlanIdentity')
  expect(order).toEqual(['aresPlanIdentity', 'lesson plan'])
})

it('joins its other format, which is already in that lesson', async () => {
  expect(await reattach({}, [parked(8, { mimeType: DOCX, ...inLesson(1) })])).toEqual([7])
})

it.each([
  ['its other format is in another lesson', {}, { mimeType: DOCX, ...inLesson(2) }, /Lesson 2/],
  ['another ARES document is there', {}, { documentId: OTHER, ...inLesson(1) }, /already has/],
  [
    'another ARES document is there in the other format',
    {},
    { documentId: OTHER, mimeType: DOCX, ...inLesson(1) },
    /already has/,
  ],
  [
    'an ARES copy without an ID is there',
    {},
    { documentId: null, title: ARES_NAME, ...inLesson(1) },
    /already has/,
  ],
  [
    'the lesson has a copy with an ID, and this one has none',
    { documentId: null, title: ARES_NAME },
    { documentId: OTHER, ...inLesson(1) },
    /already has/,
  ],
])('refuses when %s', async (_name, file, other, message) => {
  await expect(reattach(file, [parked(8, other)])).rejects.toMatchObject({
    status: 409,
    message: expect.stringMatching(message),
  })
  expect(updateDerivedAttachments).not.toHaveBeenCalled()
})

it('refuses when only its other format meets a copy there', async () => {
  const others = [
    parked(8, { mimeType: DOCX }),
    parked(9, {
      documentId: null,
      mimeType: DOCX,
      title: ARES_NAME.replace('pdf', 'docx'),
      ...inLesson(1),
    }),
  ]
  await expect(reattach({}, others)).rejects.toMatchObject({ status: 409 })
  expect(updateDerivedAttachments).not.toHaveBeenCalled()
})

it.each([
  ['a file that a person added', {}, { documentId: null, title: 'My quiz.pdf', ...inLesson(1) }],
  ['another ARES document in another lesson', {}, { documentId: OTHER, ...inLesson(2) }],
  ['another kind of document', {}, { documentId: OTHER, kind: 'answer-key', ...inLesson(1) }],
  [
    'an ARES document, when a person added this one',
    { documentId: null, title: 'My quiz.pdf' },
    { documentId: OTHER, ...inLesson(1) },
  ],
  [
    'another ARES copy, when neither has an ID',
    { documentId: null, title: ARES_NAME },
    { documentId: null, title: ARES_NAME, ...inLesson(1) },
  ],
])('goes beside %s', async (_name, file, other) => {
  expect(await reattach(file, [parked(8, other)])).toEqual([7])
})
