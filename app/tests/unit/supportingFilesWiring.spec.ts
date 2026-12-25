import { expect, it } from 'vitest'

import { SupportingFiles } from '../../src/collections/SupportingFiles'

it('does not register a standalone bulk import for supporting documents', () => {
  expect(SupportingFiles.endpoints).not.toContainEqual(
    expect.objectContaining({ method: 'post', path: '/import' }),
  )
})
