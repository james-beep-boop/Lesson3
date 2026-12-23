/** Issue 1177: Classroom Manager fetches a plan's files again only when their tag changes. */
import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { classroomPlanTags } from '../../src/lib/classroomContent'

it('changes the tag of a version when it is given its document IDs, and no other', async () => {
  const documents = new Map<number, object>()
  const find = vi.fn(async ({ showHiddenFields }: { showHiddenFields?: boolean }) => ({
    docs: [2, 3].map((id) => ({
      id,
      meta: showHiddenFields ? { documents: documents.get(id) ?? { LessonSequence: null } } : {},
    })),
  }))
  const req = { payload: { find } } as unknown as PayloadRequest
  const before = await classroomPlanTags(req, [2, 3])
  expect(before.get(2)).toMatch(/^"lp-[0-9a-f]{64}"$/)
  expect(before.get(2)).not.toBe(before.get(3))

  documents.set(2, { LessonSequence: 'ARES-D-00001177' })
  const after = await classroomPlanTags(req, [2, 3])
  expect(after.get(2)).not.toBe(before.get(2))
  expect(after.get(3)).toBe(before.get(3))
  expect(await classroomPlanTags(req, [])).toEqual(new Map())
})
