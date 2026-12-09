import type { Payload } from 'payload'
import { expect, it, vi } from 'vitest'

import { applyOfficialLessonRetirements } from '../../src/hooks/lessonPlan'
import { previewLessonRetirements, retirementMessage } from '../../src/ingest/lessonRetirements'
import {
  confirmationRequired,
  previewToken,
  type OfficialPreview,
} from '../../src/ingest/releaseDecision'
import { updateDerivedAttachments } from '../../src/lib/derivedDocumentSave'

vi.mock('../../src/lib/derivedDocumentSave', () => ({ updateDerivedAttachments: vi.fn() }))

it.each([true, false])(
  'parks retired attachments only if the release becomes Official (%s)',
  async (movesOfficial) => {
    const original = {
      meta: { substrand_id: '3.2' },
      lessons: [
        { number: 1, title: 'First', lessonId: 'ARES-L-00000001' },
        { number: 2, title: 'Second', lessonId: 'ARES-L-00000002' },
        { number: 3, title: 'Third', lessonId: 'ARES-L-00000003' },
        { number: 4, title: 'Fourth', lessonId: 'ARES-L-00000004' },
      ],
    }
    const [, second, third, fourth] = original.lessons
    const when = movesOfficial ? '' : ' when a version without this lesson becomes Official'
    const find = vi.fn(async ({ collection }) => ({
      docs:
        collection === 'decks'
          ? [
              { id: 1, lessonNumber: 2, lessonKey: `ares:${second.lessonId}`, substrandId: '3.2' },
              { id: 2, lessonNumber: 3, lessonKey: `ares:${third.lessonId}`, substrandId: '3.2' },
            ]
          : [
              { id: 3, lessonNumber: 2, lessonKey: null },
              { id: 4, lessonNumber: 4, lessonKey: 'legacy:[4,"Fourth"]' },
            ],
    }))
    const retirement = await previewLessonRetirements(
      { payload: { find } as unknown as Payload },
      7,
      [second.lessonId, fourth.lessonId],
      [original],
      original,
      [original.lessons[0], { ...third, number: 2 }],
      movesOfficial,
    )
    expect(retirement.retirements.map(retirementMessage)).toEqual([
      `This release retires Lesson 2, Second (${second.lessonId}). Its presentation and 1 supporting file will be hidden${when}.`,
      `This release retires Lesson 4, Fourth (${fourth.lessonId}). Its 1 supporting file will be hidden${when}.`,
    ])
    const untrackedFile = {
      collection: 'supporting-files',
      id: 3,
      lessonNumber: 2,
      lessonKey: `ares:${second.lessonId}`,
    }
    expect(retirement.updates).toEqual(
      movesOfficial
        ? [
            {
              collection: 'decks',
              id: 1,
              lessonNumber: null,
              lessonKey: `ares:${second.lessonId}`,
            },
            { collection: 'decks', id: 2, lessonNumber: 2, lessonKey: `ares:${third.lessonId}` },
            { ...untrackedFile, lessonNumber: null },
            {
              collection: 'supporting-files',
              id: 4,
              lessonNumber: null,
              lessonKey: `ares:${fourth.lessonId}`,
            },
          ]
        : [untrackedFile],
    )
    expect(retirement.previousNumbers).toEqual(movesOfficial ? { 1: 1, 2: 3 } : {})

    const preview: OfficialPreview[] = [
      {
        file: 'release.json',
        plan: 7,
        title: 'Pressure',
        currentOfficial: 1,
        incomingSemver: '2.0.0',
        previousSemver: '1.0.0',
        release: null,
        fingerprint: 'release',
        decision: 'new',
        willMove: movesOfficial,
        reason: '',
        olderContent: null,
        retirement,
      },
    ]
    expect(confirmationRequired(preview)).toBe(true)
    expect(confirmationRequired(preview, previewToken(preview))).toBe(false)
  },
)

it('applies only the retirements that the next Official actually omits', async () => {
  const unitId = 'ARES-U-00000001'
  const first = 'ARES-L-00000001'
  const second = 'ARES-L-00000002'
  const third = 'ARES-L-00000003'
  const meta = { unitId, substrand_id: '3.2' }
  const source = {
    id: 1,
    meta,
    lessons: [first, second, third].map((lessonId, i) => ({ lessonId, number: i + 1 })),
  }
  const previousDoc = {
    id: 7,
    aresUnitId: unitId,
    aresLessons: [
      { lessonId: second, retired: true },
      { lessonId: third, retired: true },
    ],
    officialVersion: source.id,
  }
  const findByID = vi
    .fn()
    .mockResolvedValueOnce(source)
    .mockResolvedValueOnce({
      meta,
      lessons: source.lessons.slice(0, 2),
    })
  const find = vi.fn(async ({ collection }) => ({
    docs:
      collection === 'lesson-bundle-versions'
        ? [source]
        : collection === 'supporting-files'
          ? [
              { id: 10, lessonNumber: 2, lessonKey: `ares:${second}` },
              { id: 11, lessonNumber: 3, lessonKey: `ares:${third}` },
            ]
          : [],
  }))
  const req = { payload: { find, findByID } }
  // The update response can omit officialVersion via Payload's select.
  const args = { req, previousDoc, doc: { id: 7 }, operation: 'update' } as unknown as Parameters<
    typeof applyOfficialLessonRetirements
  >[0]
  const promote = (officialVersion: number) =>
    applyOfficialLessonRetirements({ ...args, data: { officialVersion } })
  await promote(2)
  expect(updateDerivedAttachments).not.toHaveBeenCalled()
  await promote(3)
  expect(updateDerivedAttachments).toHaveBeenCalledExactlyOnceWith(req, [
    { collection: 'supporting-files', id: 11, lessonNumber: null, lessonKey: `ares:${third}` },
  ])
})
