// Issue 908 review finding R3: an import refuses choices that leave a question open. Changed files
// need an answer, and a selected plan or presentation that takes over an Official needs Replace or
// Add, whether one answer or its own tick selects it.
import { describe, expect, it } from 'vitest'

import { changedUnanswered, versionUnanswered } from '../../src/ingest/aresUpload/selection'
import type { UploadChoices, UploadRow } from '../../src/ingest/aresUpload/types'

const details = { replace: 'Replace.', 'add-version': 'Add.' }
const planUpdate = { nextVersion: '2.0.0', details }
const row = (id: string, extra: Partial<UploadRow>): UploadRow => ({
  id,
  file: `${id}.json`,
  status: 'replace',
  sentence: '',
  ...extra,
})
const none: UploadChoices = { destinations: {}, replace: [] }

describe('versionUnanswered', () => {
  it.each([
    ['a changed presentation under one answer', [row('d', { planUpdate })], { replaceAll: true }],
    [
      'a ticked lesson retirement',
      [row('r', { planUpdate, individual: true, retirement: true })],
      { replace: ['r'] },
    ],
    [
      'a ticked presentation while the others are kept',
      [row('d', { planUpdate }), row('t', { planUpdate, individual: true })],
      { replaceAll: false, replace: ['t'] },
    ],
  ])('refuses %s with no Replace or Add', (_name, rows, picked) => {
    const choices = { ...none, ...picked }
    expect(versionUnanswered(rows, choices)).toBe(true)
    for (const mode of ['replace', 'add-version'] as const)
      expect(versionUnanswered(rows, { ...choices, planUpdate: mode })).toBe(false)
  })

  it.each([
    ['nothing is selected', [row('d', { planUpdate })], { replaceAll: false }],
    [
      'the ticked row is not selected',
      [row('r', { planUpdate, individual: true, retirement: true })],
      { replaceAll: true },
    ],
    [
      'the selected rows take over nothing',
      [row('p', { kind: 'deck-art' }), row('n', { status: 'new' })],
      { replaceAll: true },
    ],
    [
      'its presentation is kept, so the picture that needs it is not selected',
      [row('d', { planUpdate }), row('p', { planUpdate, requires: ['d'] })],
      { replaceAll: false },
    ],
  ])('asks nothing when %s', (_name, rows, picked) => {
    expect(versionUnanswered(rows, { ...none, ...picked })).toBe(false)
  })
})

describe('changedUnanswered', () => {
  it('asks for an answer only when files change together', () => {
    const together = [row('d', { planUpdate }), row('p', { kind: 'deck-art' })]
    expect(changedUnanswered(together, none)).toBe(true)
    expect(changedUnanswered(together, { ...none, replaceAll: false })).toBe(false)
    expect(changedUnanswered(together, { ...none, replaceAll: true })).toBe(false)
    expect(changedUnanswered([row('t', { individual: true })], none)).toBe(false)
  })
})
