import type { Payload } from 'payload'
import { expect, it, vi } from 'vitest'

import { previewLessonRetirements, retirementMessage } from '../../src/ingest/lessonRetirements'
import {
  confirmationRequired,
  previewToken,
  type OfficialPreview,
} from '../../src/ingest/releaseDecision'

it.each([true, false])(
  'parks retired attachments even when the release changes Official = %s',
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
      `This release retires Lesson 2, Second (${second.lessonId}). Its presentation and 1 supporting file will be hidden.`,
      `This release retires Lesson 4, Fourth (${fourth.lessonId}). Its 1 supporting file will be hidden.`,
    ])
    expect(retirement.updates).toEqual([
      { collection: 'decks', id: 1, lessonNumber: null, lessonKey: `ares:${second.lessonId}` },
      ...(movesOfficial
        ? [{ collection: 'decks', id: 2, lessonNumber: 2, lessonKey: `ares:${third.lessonId}` }]
        : []),
      {
        collection: 'supporting-files',
        id: 3,
        lessonNumber: null,
        lessonKey: `ares:${second.lessonId}`,
      },
      {
        collection: 'supporting-files',
        id: 4,
        lessonNumber: null,
        lessonKey: `ares:${fourth.lessonId}`,
      },
    ])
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
