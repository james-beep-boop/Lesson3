import type { PayloadRequest } from 'payload'
import { expect, it } from 'vitest'

import { requireCompleteDelete } from '../../src/hooks/deletedItems'
import { holdDeletedItem } from '../../src/lib/deletedItems'

it('keeps public pre-hold refusals per item and rejects a failure after a hold starts', async () => {
  const req = { payload: { db: {} } } as PayloadRequest
  const args = {
    collection: { slug: 'lesson-bundle-versions' },
    operation: 'delete',
    req,
    result: {
      docs: [{ id: 1 }],
      errors: [
        { id: 2, isPublic: true, message: 'This version is Official.' },
        { id: 3, isPublic: true, message: 'This version is locked.' },
      ],
    },
  } as Parameters<typeof requireCompleteDelete>[0]
  expect(requireCompleteDelete(args)).toEqual(args.result)

  await expect(holdDeletedItem(req, 'lesson-bundle-versions', 3)).rejects.toThrow(/transaction/)
  expect(() => requireCompleteDelete(args)).toThrow('This version is locked.')
})
