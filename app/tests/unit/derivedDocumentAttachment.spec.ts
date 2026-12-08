import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { attachmentAtUpload } from '../../src/hooks/derivedDocumentAttachment'

const { lockRows } = vi.hoisted(() => ({ lockRows: vi.fn() }))
vi.mock('../../src/lib/txDb', () => ({ lockRows }))

it('reads and locks each upload layout once per plan and transaction', async () => {
  let title = 'Cells'
  const findByID = vi.fn(async ({ collection, id }: { collection: string; id: number }) =>
    collection === 'lesson-plans'
      ? { officialVersion: id + 10 }
      : {
          lessons: [
            { number: 1, title },
            { number: 2, title: 'Tissues', lessonId: 'ARES-L-TISSUES' },
          ],
        },
  )
  const find = vi.fn(async () => ({ docs: [{ id: 3 }] }))
  const req = { payload: { findByID, find }, transactionID: 'first' } as unknown as PayloadRequest

  const [first, second] = await Promise.all([
    attachmentAtUpload(req, 1, 1),
    attachmentAtUpload(req, 1, 2),
  ])
  expect(first?.key).toBe('legacy:[1,"Cells"]')
  expect(second?.key).toBe('ares:ARES-L-TISSUES')
  expect(await attachmentAtUpload(req, 1, 3)).toBeNull()
  expect(lockRows).toHaveBeenCalledTimes(1)
  expect(findByID).toHaveBeenCalledTimes(2)
  expect(find).toHaveBeenCalledTimes(1)

  await attachmentAtUpload(req, 2, 1)
  expect(findByID).toHaveBeenCalledTimes(4)
  expect(lockRows).toHaveBeenLastCalledWith(req, 'lesson_plans', [2])

  title = 'Living cells'
  req.transactionID = 'second'
  expect((await attachmentAtUpload(req, 1, 1))?.key).toBe('legacy:[1,"Living cells"]')
  expect(findByID).toHaveBeenCalledTimes(6)
  expect(find).toHaveBeenCalledTimes(3)
})
