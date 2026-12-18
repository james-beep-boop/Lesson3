import { expect, it } from 'vitest'
import { Decks } from '../../src/collections/Decks'
import { LessonPlans } from '../../src/collections/LessonPlans'
import { uploadAresFilesEndpoint } from '../../src/endpoints/uploadAresFiles'

it('registers the ARES upload and removes the per-collection upload routes', () => {
  expect(uploadAresFilesEndpoint).toMatchObject({ path: '/ares-upload', method: 'post' })
  for (const collection of [LessonPlans, Decks]) {
    expect(collection.endpoints).not.toContainEqual(
      expect.objectContaining({ path: '/upload', method: 'post' }),
    )
  }
})
