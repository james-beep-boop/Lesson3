import { describe, expect, it } from 'vitest'

import { uploadStep, type UploadState } from '@/app/(frontend)/ares-upload/uploadStep'

describe('uploadStep: which of Upload, Review and Import is current (#983)', () => {
  it.each<[string, UploadState, ReturnType<typeof uploadStep>]>([
    ['nothing picked yet', {}, 'upload'],
    ['files being sent', { sending: true, checking: true }, 'upload'],
    ['a ZIP upload paused on the way', { sending: true }, 'upload'],
    ['an upload that failed before any report', {}, 'upload'],
    ['files sent and being checked', { checking: true }, 'review'],
    ['the check report shown', { report: 'check' }, 'review'],
    ['an import running', { report: 'check', importing: true }, 'import'],
    ['a background import followed after the page reopens', { importing: true }, 'import'],
    ['an import that failed, its report kept', { report: 'check', failedAt: 'import' }, 'import'],
    ['an import refused as out of date, its report gone', { failedAt: 'import' }, 'upload'],
    ['a check that failed after the files were sent', { failedAt: 'review' }, 'review'],
    [
      'a check that failed, its earlier report kept',
      { report: 'check', failedAt: 'review' },
      'review',
    ],
    ['the import report shown', { report: 'import' }, 'done'],
    ['new files picked under the import report', { report: 'import', filesPicked: true }, 'upload'],
    [
      'new files under the import report being sent',
      { report: 'import', filesPicked: true, sending: true },
      'upload',
    ],
  ])('%s', (_name, state, step) => {
    expect(uploadStep(state)).toBe(step)
  })
})
