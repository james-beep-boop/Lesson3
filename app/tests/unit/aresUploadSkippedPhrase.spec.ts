/**
 * The import report's "Skipped …" line names every kind of file it skips. A full Grade 10 package
 * once read "Skipped … 1,295 other files": its 771 layout files and 524 extra copies of shared
 * pictures, which the reader could not tell apart from unknown files.
 */
import { expect, it } from 'vitest'

import { skippedPhrase } from '../../src/ingest/aresUpload/reviewGroups'
import type { UploadRow } from '../../src/ingest/aresUpload/types'

const row = (fields: Partial<UploadRow>): UploadRow => ({
  id: String(Math.random()),
  file: 'pkg.zip/x',
  sentence: '',
  status: 'info',
  ...fields,
})

it('names layout files and extra copies of shared pictures', () => {
  const rows = [
    row({ kind: 'presentation-ids', idFile: 'used' }),
    row({ kind: 'presentation-ids', idFile: 'unused' }),
    row({ kind: 'presentation-layout' }),
    row({ kind: 'presentation-layout' }),
    row({ kind: 'deck-art' }),
    row({ kind: 'lesson-plan' }),
  ]
  expect(skippedPhrase(rows, 3)).toBe(
    'Skipped 1 unused ID file, 1 ID file, 2 layout files, 1 extra copy of a shared picture, 1 other file and 3 hidden Mac system files.',
  )
})
